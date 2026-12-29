// Live TV multiview: up to four live channels on one screen. One controller per signed-in server
// remembers the chosen channels; the multiview screen opens it while on screen. Opening creates a
// server group (POST /multiview), each tile starts a live playback in that group with its tile index
// and the height it is drawn at, and leaving deletes the group, which ends every tile. Audio follows
// focus: only the focused tile is unmuted. A tile that grows (full screen, the big tile) asks for its
// larger height with a new session in its place, shown once it plays; one that shrinks does so later. A tile the server refuses (a provider connection cap) shows why on
// that tile; the others keep playing. Another channel on a playing tile is a handover (spec B): the
// old channel plays on until the new one is ready, and stays when the new one is refused.
import type { Command, Snapshot } from '@vela/player-api';
import { FrozenLivePicture, hasLivePictureRecovery, livePictureDiagnostic, LIVE_PICTURE_REPORT_GRACE_MS, LIVE_PICTURE_TRIAL_MS, LiveReconnect, sourceSilent, msg, VelaError, type LivePictureAction } from '@vela/core';
import type { LiveEventRef, MultiviewTile as MultiviewTileRequest } from '@vela/protocol/live-events';
import type { PlaybackPlan } from '@vela/protocol/types';
import { ladderHeight, layoutsFor, MAX_TILES, settleLayout, type MultiviewLayout } from './layout';
import { capTitle, connectionCap, tileRefusal, type TileRefusal } from './refusal';

export type { LiveEventRef, MultiviewTile as MultiviewTileRequest } from '@vela/protocol/live-events';

/** The server operations multiview needs; the app builds one from its adapter. */
export interface MultiviewSource {
  open(): Promise<{ groupId: string; maxTiles: number }>;
  /** Ends every tile of the group. */
  close(groupId: string): Promise<void>;
  tune(channelId: string, multiview: MultiviewTileRequest): Promise<PlaybackPlan>;
  stop(plan: PlaybackPlan): Promise<void>;
  /** Replans a tile's session at a new height, keeping the session (spec B). Without it a new
   * session is asked for and handed over. */
  replan?(plan: PlaybackPlan, maxHeight: number): Promise<PlaybackPlan>;
  /** Follows a tile's session until `signal` aborts: its newer plans and the live event on air. */
  follow?(sessionId: string, on: { plan(plan: PlaybackPlan): void; liveEvent(liveEvent: LiveEventRef | null): void }, signal: AbortSignal): Promise<void>;
}

/** How long a tile's new height must hold before it is asked for: growing soon, shrinking later, so a
 * look at full screen and back does not replace the stream twice. */
const GROW_AFTER_MS = 500;
const SHRINK_AFTER_MS = 6000;
/** A tile's session stream that drops is followed again after this. */
const FOLLOW_RETRY_MS = 5000;
/** How long a refused channel change says so on the tile that kept its channel. */
const NOTICE_MS = 6000;
/** A player reports `failed` on its way into its own recovery (the web engine falls back to another
 * decoder route); only a failure that stands this long, or its error, ends the tile. */
const FAILED_GRACE_MS = 4000;
/** A tile whose player gives up before its first picture is tuned again by itself this many times,
 * this long apart: a live stream that is still starting answers its first requests with 503, which
 * the Apple player does not wait out. */
const START_RETRIES = 2;
const START_RETRY_MS = 2000;
/** A tile has started once it has played this long: the Apple player says playing before its first
 * segment arrives, and reports no frames to tell. */
const START_SETTLE_MS = 5000;

export type TileState = 'waiting' | 'tuning' | 'playing' | 'failed';

export interface MultiviewTile {
  /** The tile's index in the server group (0..3): its identity while it exists. */
  slot: number;
  channelId: string;
  state: TileState;
  plan: PlaybackPlan | null;
  /** A session at the tile's new height, playing hidden until it shows its first picture. */
  next: PlaybackPlan | null;
  refusal: TileRefusal | null;
  /** Playing, but waiting for media: the picture stays (its last frame) and the tile says it is loading. */
  buffering: boolean;
  reconnecting?: boolean;
  muted: boolean;
  /** The latest command for the tile's player view. */
  command: Command | null;
  liveEvent: LiveEventRef | null;
  /** Why the last channel change on this tile was refused; the tile kept its channel. */
  notice: string | null;
}

export interface MultiviewView {
  /** closed: off screen; opening: asking for a group; open: tiles play; failed: no group. */
  phase: 'closed' | 'opening' | 'open' | 'failed';
  failure: string | null;
  /** In display order. */
  tiles: MultiviewTile[];
  layout: MultiviewLayout;
  layouts: MultiviewLayout[];
  maxTiles: number;
  /** The focused tile's slot (it has the audio), or -1. */
  focused: number;
  /** The slot shown full screen, or -1. */
  fullscreen: number;
}

interface TileRecord {
  slot: number;
  channelId: string;
  generation: number;
  plan: PlaybackPlan | null;
  next: PlaybackPlan | null;
  /** The height the tile is drawn at (device pixels on the ladder), and the one its plan was asked at. */
  height: number | undefined;
  askedHeight: number | undefined;
  heightTimer: ReturnType<typeof setTimeout> | undefined;
  following: AbortController | null;
  /** The session has shown a picture; `buffering` while it waits for more. */
  playing: boolean;
  buffering: boolean;
  refusal: TileRefusal | null;
  muted: boolean;
  commandId: number;
  command: Command | null;
  liveEvent: LiveEventRef | null;
  askedAgain: boolean;
  /** A new-height session is being asked for. */
  regrading: boolean;
  /** The current session ended while the new-height one was being asked for (Ether ends a tile's
   * old session when it starts the new one): the tile waits for that answer instead of failing. */
  handover: boolean;
  /** The channel playing while another is being tuned on the tile (a channel change). */
  previousChannelId: string | null;
  notice: string | null;
  noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** A `failed` report waiting out FAILED_GRACE_MS, by session. */
  failing: Map<string, ReturnType<typeof setTimeout>>;
  /** Tunes asked again by the tile itself since it last showed a picture (START_RETRIES). */
  startRetries: number;
  startRetryTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the tile last began playing (Date.now()), or 0. */
  playingSince: number;
  livePicture?: FrozenLivePicture;
  reconnect?: LiveReconnect;
  stoppingForPicture?: boolean;
  livePictureTimer?: ReturnType<typeof setTimeout>;
}

/** Ether supersedes overlapping tunes from one device; that refusal says nothing about the channel. */
const cancelled = (error: unknown) => error instanceof VelaError && error.detail.code === 'cancelled';

export interface MultiviewOptions {
  source: MultiviewSource;
  /** The channel's name, for a refusal's words. */
  channelName?(channelId: string): string;
  /** Diagnostics for a failed server call; never shown. */
  report?(operation: string, error: unknown): void;
  /** Start with every tile muted, the focused one too, until the viewer moves the focus (a lab or
   * development build opening multiview on launch). */
  startSilent?: boolean;
  livePictureLog?(message: string): void;
  /** How long a player's `failed` report must stand before it ends the tile (FAILED_GRACE_MS). */
  failedGraceMs?: number;
  /** The wait before a tile's own first re-tune (START_RETRY_MS; the second waits twice as long). */
  startRetryMs?: number;
  /** How long a tile plays before a failure is no longer a start that may be asked again (START_SETTLE_MS). */
  startSettleMs?: number;
}

export class MultiviewController {
  private readonly listeners = new Set<() => void>();
  private tiles: TileRecord[] = [];
  private chosenLayout: MultiviewLayout | null = null;
  private focusedSlot = -1;
  /** Mute the initial focus for a quiet start or a handoff from a muted watch. */
  private silent: boolean;
  private fullscreenSlot = -1;
  private phase: MultiviewView['phase'] = 'closed';
  private failure: string | null = null;
  private groupId = '';
  private maxTiles = MAX_TILES;
  private openGeneration = 0;
  private current: MultiviewView;
  private disposed = false;
  private viewerVisible = true;

  constructor(private readonly options: MultiviewOptions) {
    this.silent = options.startSilent === true;
    this.current = this.compose();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  view = (): MultiviewView => this.current;

  /** The channels on the tiles, in display order. */
  get channels(): string[] {
    return this.tiles.map(tile => tile.channelId);
  }

  // Channels

  /** Adds a channel (from the guide, a channel's actions, the player or a game's watch target). With
   * every tile taken, it replaces the focused tile's channel. A muted watch hands off its audio intent. */
  add(channelId: string, muted = false): number {
    if (muted) {
      this.silent = true;
      this.applyAudio();
    }
    const existing = this.tiles.find(tile => tile.channelId === channelId);
    if (existing) {
      if (muted) {
        this.focusedSlot = existing.slot;
        this.emit();
      } else {
        this.focus(existing.slot);
      }
      return existing.slot;
    }
    if (this.tiles.length >= Math.min(this.maxTiles, MAX_TILES)) {
      const target = this.focusedSlot >= 0 ? this.focusedSlot : this.tiles[this.tiles.length - 1]!.slot;
      this.swap(target, channelId);
      return target;
    }
    const used = new Set(this.tiles.map(tile => tile.slot));
    const slot = [0, 1, 2, 3].find(candidate => !used.has(candidate))!;
    const tile: TileRecord = { slot, channelId, generation: 0, plan: null, next: null, height: undefined, askedHeight: undefined, heightTimer: undefined, following: null, playing: false, buffering: false, refusal: null, muted: true, commandId: 0, command: null, liveEvent: null, askedAgain: false, regrading: false, handover: false, previousChannelId: null, notice: null, noticeTimer: undefined, failing: new Map(), startRetries: 0, startRetryTimer: undefined, playingSince: 0 };
    this.tiles.push(tile);
    if (this.focusedSlot < 0 || muted) this.focusedSlot = slot;
    this.applyAudio();
    if (this.phase === 'open') this.tune(tile);
    this.emit();
    return slot;
  }

  /** Puts another channel on a tile (the tile's channel picker). */
  swap(slot: number, channelId: string): void {
    const tile = this.tile(slot);
    if (!tile) return;
    // A failed tile's own channel picked again (on a TV the picker is what Select opens on a failed
    // tile) is the way to try it again.
    if (tile.channelId === channelId) { if (tile.refusal || tile.reconnect) this.retry(slot); return; }
    const other = this.tiles.find(candidate => candidate.channelId === channelId);
    if (other) {
      // The channel is already on another tile: the two trade places instead of playing twice.
      const a = this.tiles.indexOf(tile), b = this.tiles.indexOf(other);
      [this.tiles[a], this.tiles[b]] = [other, tile];
      this.focus(other.slot);
      this.emit();
      return;
    }
    this.clearNotice(tile);
    tile.startRetries = 0;
    if (this.phase === 'open' && this.groupId && tile.plan && !tile.refusal && !tile.reconnect) {
      this.handOver(tile, channelId);
      return;
    }
    this.drop(tile);
    tile.channelId = channelId;
    tile.refusal = null;
    if (this.phase === 'open') this.tune(tile);
    this.emit();
  }

  remove(slot: number): void {
    const tile = this.tile(slot);
    if (!tile) return;
    const index = this.tiles.indexOf(tile);
    this.drop(tile);
    this.clearNotice(tile);
    this.tiles.splice(index, 1);
    if (this.fullscreenSlot === slot) this.fullscreenSlot = -1;
    if (this.focusedSlot === slot) this.focusedSlot = this.tiles[Math.min(index, this.tiles.length - 1)]?.slot ?? -1;
    this.applyAudio();
    this.emit();
  }

  /** Moves a tile to the first place (the large tile of the feature layout). */
  promote(slot: number): void {
    const index = this.tiles.findIndex(tile => tile.slot === slot);
    if (index <= 0) return;
    const [tile] = this.tiles.splice(index, 1);
    this.tiles.unshift(tile!);
    this.emit();
  }

  // Presentation

  /** Focus moves the audio: only the focused tile is unmuted. */
  focus(slot: number): void {
    if (slot === this.focusedSlot || !this.tile(slot)) return;
    this.focusedSlot = slot;
    // The viewer moving the focus is the choice to hear it.
    if (this.phase === 'open') this.silent = false;
    this.applyAudio();
    this.emit();
  }

  setLayout(layout: MultiviewLayout): void {
    if (!layoutsFor(this.tiles.length).includes(layout) || layout === this.chosenLayout) return;
    this.chosenLayout = layout;
    this.emit();
  }

  /** The height a tile is drawn at now, in device pixels (the screen reports it on every layout). */
  setHeight(slot: number, pixels: number): void {
    const tile = this.tile(slot);
    const height = ladderHeight(pixels);
    if (!tile || tile.height === height) return;
    tile.height = height;
    clearTimeout(tile.heightTimer);
    tile.heightTimer = undefined;
    // A channel being changed asks for the drawn height with its own tune.
    if (!tile.plan || this.phase !== 'open' || tile.askedHeight === height || tile.previousChannelId !== null) return;
    const grow = tile.askedHeight === undefined || height > tile.askedHeight;
    tile.heightTimer = setTimeout(() => { tile.heightTimer = undefined; this.regrade(tile); }, grow ? GROW_AFTER_MS : SHRINK_AFTER_MS);
  }

  /** Full screen and back (long-press). Full screen also takes the focus, and so the audio. */
  toggleFullscreen(slot: number): void {
    const tile = this.tile(slot);
    if (!tile) return;
    const entering = this.fullscreenSlot !== slot;
    this.fullscreenSlot = entering ? slot : -1;
    if (entering) { this.focusedSlot = slot; this.applyAudio(); }
    this.emit();
  }

  exitFullscreen(): boolean {
    if (this.fullscreenSlot < 0) return false;
    this.toggleFullscreen(this.fullscreenSlot);
    return true;
  }

  // Lifecycle

  /** The screen is on screen: ask for a group, then tune every tile. Returns the close. */
  open(): () => void {
    if (this.disposed) return () => {};
    const generation = ++this.openGeneration;
    this.phase = 'opening';
    this.failure = null;
    this.emit();
    this.options.source.open().then(
      group => {
        if (generation !== this.openGeneration || this.disposed) {
          void this.options.source.close(group.groupId).catch(error => this.options.report?.('close', error));
          return;
        }
        this.groupId = group.groupId;
        this.maxTiles = Math.max(1, Math.min(MAX_TILES, group.maxTiles || MAX_TILES));
        this.phase = 'open';
        for (const tile of this.tiles.slice(this.maxTiles)) this.remove(tile.slot);
        for (const tile of this.tiles) this.tune(tile);
        this.emit();
      },
      error => {
        if (generation !== this.openGeneration) return;
        this.options.report?.('open', error);
        this.phase = 'failed';
        this.failure = error instanceof Error && error.message ? error.message : 'Multiview is unavailable';
        this.emit();
      },
    );
    return () => this.close(generation);
  }

  private close(generation: number): void {
    if (generation !== this.openGeneration) return;
    this.openGeneration += 1;
    const groupId = this.groupId;
    const plans = this.tiles.map(tile => tile.plan).filter((plan): plan is PlaybackPlan => !!plan);
    for (const tile of this.tiles) this.reset(tile);
    this.groupId = '';
    this.phase = 'closed';
    this.silent = this.options.startSilent === true;
    this.applyAudio();
    this.fullscreenSlot = -1;
    if (groupId) {
      // Deleting the group ends every tile; when that fails, each tile is stopped on its own.
      this.options.source.close(groupId).catch(error => {
        this.options.report?.('close', error);
        for (const plan of plans) void this.options.source.stop(plan).catch(stopError => this.options.report?.('stop', stopError));
      });
    }
    this.emit();
  }

  dispose(): void {
    this.close(this.openGeneration);
    this.disposed = true;
    this.listeners.clear();
  }

  setViewerVisible(visible: boolean): void {
    this.viewerVisible = visible;
    for (const tile of this.tiles) {
      tile.reconnect?.setVisible(visible);
      if (!visible) {
        clearTimeout(tile.livePictureTimer);
        tile.livePictureTimer = undefined;
        tile.livePicture?.suspend();
      } else if (tile.plan && tile.livePicture?.replacing) {
        this.watchLivePictureRepair(tile, tile.plan.sessionId, tile.livePicture);
      }
    }
  }

  // Player reports

  snapshot(slot: number, snapshot: Snapshot): void {
    const tile = this.tile(slot);
    if (tile?.next && snapshot.sessionId === tile.next.sessionId) {
      if (snapshot.state === 'failed') {
        const next = tile.next;
        this.failLater(tile, next.sessionId, () => { if (tile.next === next) { this.dropNext(tile); this.emit(); } });
        return;
      }
      this.recovered(tile, snapshot.sessionId);
      if (snapshot.state === 'playing' && !snapshot.waiting && snapshot.totalFrames !== 0) this.takeNext(tile);
      return;
    }
    if (!tile?.plan || snapshot.sessionId !== tile.plan.sessionId) return;
    if (this.checkLivePicture(tile, tile.plan, snapshot)) return;
    if (snapshot.state === 'failed') {
      const plan = tile.plan, message = snapshot.failure?.message || '';
      this.failLater(tile, plan.sessionId, () => { if (tile.plan === plan) this.oldEnded(tile, new Error(message)); });
      return;
    }
    this.recovered(tile, snapshot.sessionId);
    const playing = snapshot.state === 'playing' && !snapshot.waiting && snapshot.totalFrames !== 0;
    // Once a picture showed, waiting for media keeps it on screen: the tile only says it is loading.
    if (tile.playing) {
      const buffering = !playing && snapshot.state !== 'paused';
      if (buffering === tile.buffering) return;
      tile.buffering = buffering;
      this.emit();
      return;
    }
    if (!playing) return;
    tile.playing = true;
    tile.playingSince = Date.now();
    tile.buffering = false;
    this.emit();
  }

  failed(slot: number, sessionId: string, message: string): void {
    const tile = this.tile(slot);
    if (tile?.next?.sessionId === sessionId) { this.dropNext(tile); this.emit(); return; }
    // During a channel change Ether ends the old session itself; oldEnded tells that from a failure.
    if (tile?.plan?.sessionId === sessionId && tile.livePictureTimer === undefined) this.oldEnded(tile, new Error(message));
  }

  /** The tile's session has a newer plan (a recovery or a height change). */
  updatePlan(slot: number, plan: PlaybackPlan): void {
    const tile = this.tile(slot);
    if (tile?.next?.sessionId === plan.sessionId) { tile.next = plan; this.emit(); return; }
    if (!tile?.plan || tile.plan.sessionId !== plan.sessionId || plan.revision < tile.plan.revision) return;
    if (plan.state === 'ended') {
      if (tile.reconnect && sourceSilent(plan.cause)) {
        this.clearPlan(tile);
        tile.reconnect.retry();
      } else this.oldEnded(tile, new Error(''), true);
      return;
    }
    tile.plan = plan;
    this.emit();
  }

  /** The programme on a tile's channel matched a live event, or stopped matching (session SSE). */
  setLiveEvent(sessionId: string, liveEvent: LiveEventRef | null): void {
    const tile = this.tiles.find(candidate => candidate.plan?.sessionId === sessionId);
    if (!tile || sameEvent(tile.liveEvent, liveEvent)) return;
    tile.liveEvent = liveEvent;
    this.emit();
  }

  /** Try a failed tile again. */
  retry(slot: number): void {
    const tile = this.tile(slot);
    if (!tile || this.phase !== 'open') return;
    if (tile.reconnect) {
      tile.livePicture?.suspend();
      tile.reconnect.retry(true);
      return;
    }
    this.drop(tile);
    tile.refusal = null;
    tile.startRetries = 0;
    this.tune(tile);
    this.emit();
  }

  // Internals

  private checkLivePicture(tile: TileRecord, plan: PlaybackPlan, snapshot: Snapshot): boolean {
    if (!hasLivePictureRecovery(plan) ||
        plan.sourceGeneration !== snapshot.sourceGeneration || plan.seekGeneration !== snapshot.seekGeneration) return false;
    const picture = tile.livePicture ??= new FrozenLivePicture();
    const action = picture.report(plan, snapshot, Date.now(), {
      blocked: !this.viewerVisible || tile.stoppingForPicture || tile.regrading || !!tile.next || tile.previousChannelId !== null,
    });
    if (tile.reconnect && !picture.replacing && !picture.retrying && action?.step !== 'lost') {
      tile.reconnect.cancel();
      tile.reconnect = undefined;
      this.emit();
    }
    const handled = action ? this.applyLivePicture(tile, picture, action) : false;
    if (!handled) this.watchLivePictureRepair(tile, plan.sessionId, picture);
    return handled || (picture.repairing && picture.owned && snapshot.state === 'failed');
  }

  private watchLivePictureRepair(tile: TileRecord, sessionId: string, picture: FrozenLivePicture): void {
    clearTimeout(tile.livePictureTimer);
    tile.livePictureTimer = undefined;
    const deadline = picture.repairDeadline();
    if (deadline === undefined && !picture.replacing) return;
    tile.livePictureTimer = setTimeout(() => {
      tile.livePictureTimer = undefined;
      if (tile.plan?.sessionId !== sessionId || tile.livePicture !== picture || !this.viewerVisible ||
          tile.stoppingForPicture || tile.regrading || tile.next || tile.plan.live?.interruption || tile.plan.state === 'paused') return;
      const action = picture.expireRepair(Date.now());
      if (action && !this.applyLivePicture(tile, picture, action)) this.watchLivePictureRepair(tile, sessionId, picture);
      else if (picture.replacing && tile.reconnect) this.continuePicture(tile, picture);
    }, deadline === undefined ? LIVE_PICTURE_TRIAL_MS : Math.max(LIVE_PICTURE_REPORT_GRACE_MS, deadline - Date.now()));
  }

  private applyLivePicture(tile: TileRecord, picture: FrozenLivePicture, action: LivePictureAction): boolean {
    this.options.livePictureLog?.(livePictureDiagnostic(action));
    switch (action.step) {
      case 'seek':
        if (action.target === undefined) return false;
        tile.command = { id: ++tile.commandId, type: 'seek', seconds: action.target, local: true, liveRecovery: true };
        break;
      case 'reopen':
        tile.command = { id: ++tile.commandId, type: 'retry', position: action.position };
        break;
      case 'replace':
        this.reconnectPicture(tile, picture);
        return true;
      case 'lost':
        this.continuePicture(tile, picture);
        return true;
    }
    this.emit();
    return false;
  }

  private reconnectPicture(tile: TileRecord, picture: FrozenLivePicture): void {
    const reconnect = tile.reconnect = new LiveReconnect();
    reconnect.setVisible(this.viewerVisible);
    reconnect.start(async attempt => {
      const old = tile.plan;
      if (!attempt.canSend()) return;
      if (tile.next || tile.regrading || old?.state === 'paused' || old?.live?.interruption ||
          picture.recoveringPresentation(Date.now())) {
        attempt.defer(LIVE_PICTURE_REPORT_GRACE_MS);
        return;
      }
      if (old) {
        tile.stoppingForPicture = true;
        this.unfollow(tile);
        try { await this.options.source.stop(old); }
        catch (error) {
          this.options.report?.('stop', error);
          if (attempt.active()) {
            this.follow(tile, old);
            this.watchLivePictureRepair(tile, old.sessionId, picture);
          }
          return;
        } finally { tile.stoppingForPicture = false; }
        if (!attempt.active()) return;
        this.clearPlan(tile);
      }
      if (!attempt.canSend()) return;
      const request: MultiviewTileRequest = { groupId: this.groupId, tile: tile.slot, maxHeight: tile.height };
      const plan = await this.options.source.tune(tile.channelId, request);
      if (!attempt.active()) {
        if (plan.state !== 'ended') this.stopPlan(plan);
        return;
      }
      if (plan.state === 'ended') {
        if (!sourceSilent(plan.cause)) attempt.finish();
        return;
      }
      tile.plan = plan;
      tile.askedHeight = tile.height;
      picture.tryReplacement();
      attempt.waitForPicture();
      this.follow(tile, plan);
      if (this.viewerVisible) this.watchLivePictureRepair(tile, plan.sessionId, picture);
      this.emit();
    }, error => this.fail(tile, error ?? new Error('')), { bounded: true });
    this.emit();
  }

  private continuePicture(tile: TileRecord, picture: FrozenLivePicture): void {
    if (!this.viewerVisible || !tile.reconnect) return;
    picture.waitForRecovery();
    tile.reconnect.retry();
    this.emit();
  }

  private clearPlan(tile: TileRecord): void {
    this.unfollow(tile);
    this.clearFailing(tile);
    clearTimeout(tile.livePictureTimer);
    tile.livePictureTimer = undefined;
    tile.plan = null;
    tile.playing = false;
    tile.buffering = false;
    tile.liveEvent = null;
    tile.command = { id: ++tile.commandId, type: 'mute', muted: tile.muted };
    this.emit();
  }

  private failLater(tile: TileRecord, sessionId: string, fail: () => void): void {
    if (tile.failing.has(sessionId)) return;
    tile.failing.set(sessionId, setTimeout(() => { tile.failing.delete(sessionId); fail(); }, this.options.failedGraceMs ?? FAILED_GRACE_MS));
  }

  /** The session reported something other than `failed`: its player is recovering or playing. */
  private recovered(tile: TileRecord, sessionId: string): void {
    const timer = tile.failing.get(sessionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    tile.failing.delete(sessionId);
  }

  private clearFailing(tile: TileRecord): void {
    for (const timer of tile.failing.values()) clearTimeout(timer);
    tile.failing.clear();
  }

  private tile(slot: number): TileRecord | undefined {
    return this.tiles.find(tile => tile.slot === slot);
  }

  private tune(tile: TileRecord): void {
    const generation = ++tile.generation;
    const channelId = tile.channelId;
    const request: MultiviewTileRequest = { groupId: this.groupId, tile: tile.slot };
    if (tile.height !== undefined) request.maxHeight = tile.height;
    tile.askedHeight = tile.height;
    tile.playing = false;
    tile.buffering = false;
    this.options.source.tune(channelId, request).then(
      plan => {
        if (generation !== tile.generation || !this.tiles.includes(tile) || this.phase !== 'open') {
          void this.options.source.stop(plan).catch(error => this.options.report?.('stop', error));
          return;
        }
        tile.plan = plan;
        tile.askedAgain = false;
        tile.liveEvent = null;
        this.follow(tile, plan);
        this.followHeight(tile, plan);
        this.emit();
      },
      error => {
        if (generation !== tile.generation || !this.tiles.includes(tile)) return;
        this.options.report?.('tune', error);
        if (cancelled(error) && !tile.askedAgain) {
          tile.askedAgain = true;
          this.tune(tile);
          return;
        }
        this.fail(tile, error);
      },
    );
  }

  /** The tile's current session ended or its player gave up. During a height change that is the
   * handover (Ether ends the old session as it starts the new one): the new session takes over, or
   * the tile waits for it. Otherwise the tile has failed. */
  private oldEnded(tile: TileRecord, error: unknown, ended = false): void {
    if (tile.next) { this.takeNext(tile, false, ended); return; }
    if (tile.regrading) {
      if (tile.handover) return;
      tile.handover = true;
      this.unfollow(tile);
      tile.playing = false;
      this.emit();
      return;
    }
    if (tile.reconnect && !ended) {
      if (tile.livePicture?.replacing) this.continuePicture(tile, tile.livePicture);
      return;
    }
    const started = tile.playing && Date.now() - tile.playingSince >= (this.options.startSettleMs ?? START_SETTLE_MS);
    if (!started && !tile.livePicture?.replacing && tile.startRetries < START_RETRIES && this.phase === 'open' && !(error instanceof VelaError)) {
      // The player gave up before a picture: the stream may still be starting. The tile stays
      // tuning and asks again by itself before it says the channel can't play.
      tile.startRetries += 1;
      this.drop(tile);
      const generation = tile.generation;
      tile.startRetryTimer = setTimeout(() => {
        tile.startRetryTimer = undefined;
        if (generation === tile.generation && this.tiles.includes(tile) && this.phase === 'open' && !tile.refusal) this.tune(tile);
      }, (this.options.startRetryMs ?? START_RETRY_MS) * tile.startRetries);
      this.emit();
      return;
    }
    this.fail(tile, error);
  }

  private fail(tile: TileRecord, error: unknown): void {
    const name = this.options.channelName?.(tile.channelId) ?? tile.channelId;
    this.drop(tile);
    tile.refusal = tileRefusal(error, name);
    this.emit();
  }

  /** Stops the tile's session, if any, and stops waiting for the one being requested. */
  private drop(tile: TileRecord): void {
    tile.generation += 1;
    tile.playing = false;
    tile.buffering = false;
    clearTimeout(tile.livePictureTimer);
    tile.livePictureTimer = undefined;
    tile.livePicture = undefined;
    tile.reconnect?.cancel();
    tile.reconnect = undefined;
    if (tile.command?.type === 'seek' || tile.command?.type === 'retry') {
      tile.command = { id: ++tile.commandId, type: 'mute', muted: tile.muted };
    }
    tile.liveEvent = null;
    tile.regrading = false;
    tile.handover = false;
    tile.previousChannelId = null;
    this.clearFailing(tile);
    clearTimeout(tile.startRetryTimer);
    tile.startRetryTimer = undefined;
    this.unfollow(tile);
    this.dropNext(tile);
    const plan = tile.plan;
    tile.plan = null;
    if (plan) this.stopPlan(plan);
  }

  private stopPlan(plan: PlaybackPlan): void {
    void this.options.source.stop(plan).catch(error => this.options.report?.('stop', error));
  }

  private dropNext(tile: TileRecord): void {
    clearTimeout(tile.heightTimer);
    tile.heightTimer = undefined;
    const next = tile.next;
    tile.next = null;
    if (next) this.stopPlan(next);
  }

  /** Asks for a session at the tile's new height; the current one plays until it shows a picture. */
  private regrade(tile: TileRecord): void {
    if (!tile.plan || tile.reconnect || this.phase !== 'open' || tile.height === tile.askedHeight) return;
    const generation = tile.generation;
    const height = tile.height;
    const request: MultiviewTileRequest = { groupId: this.groupId, tile: tile.slot, ...(height !== undefined ? { maxHeight: height } : {}) };
    tile.askedHeight = height;
    const replan = this.options.source.replan;
    if (replan && height !== undefined) {
      // The tile's own session is replanned (spec B): its picture plays on until the new plan is
      // ready, and an unchanged answer means the source cannot go higher.
      const current = tile.plan;
      replan.call(this.options.source, current, height).then(
        plan => {
          if (generation !== tile.generation || !this.tiles.includes(tile) || this.phase !== 'open' || !tile.plan) return;
          if (plan.sessionId !== tile.plan.sessionId) {
            // A server that answered with a new session: hand over as for a new tune.
            if (tile.next) this.stopPlan(tile.next);
            tile.next = plan;
            this.emit();
            return;
          }
          // Unchanged (already as high as the source goes) keeps the plan the player has.
          const newer = plan.revision !== undefined && tile.plan.revision !== undefined ? plan.revision > tile.plan.revision : JSON.stringify(plan) !== JSON.stringify(tile.plan);
          if (newer) { tile.plan = plan; this.emit(); }
        },
        error => {
          this.options.report?.('height', error);
          if (generation === tile.generation) tile.askedHeight = undefined;
        },
      );
      return;
    }
    tile.regrading = true;
    this.options.source.tune(tile.channelId, request).then(
      plan => {
        if (generation !== tile.generation || !tile.plan || !this.tiles.includes(tile) || this.phase !== 'open') { this.stopPlan(plan); return; }
        tile.regrading = false;
        if (tile.next) this.stopPlan(tile.next);
        tile.next = plan;
        // The old session already ended: the new one takes the tile now, picture to follow.
        if (tile.handover) this.takeNext(tile, false);
        else this.emit();
      },
      error => {
        // The tile keeps playing at its old height; the next change asks again.
        this.options.report?.('height', error);
        if (generation !== tile.generation) return;
        tile.regrading = false;
        if (tile.handover) { tile.handover = false; this.fail(tile, error); return; }
        tile.askedHeight = tile.plan ? undefined : tile.askedHeight;
      },
    );
  }

  /** Another channel on a playing tile, in the same tile index: Ether starts it and ends the old
   * session only once the new one is ready (spec B), so the old picture plays until the new one
   * shows. A refused channel leaves the old one playing, and the tile says why for a moment. */
  private handOver(tile: TileRecord, channelId: string): void {
    tile.generation += 1;
    const generation = tile.generation;
    clearTimeout(tile.heightTimer);
    tile.heightTimer = undefined;
    this.dropNext(tile);
    tile.previousChannelId ??= tile.channelId;
    tile.channelId = channelId;
    tile.regrading = true;
    tile.handover = false;
    const request: MultiviewTileRequest = { groupId: this.groupId, tile: tile.slot };
    if (tile.height !== undefined) request.maxHeight = tile.height;
    this.options.source.tune(channelId, request).then(
      plan => {
        if (generation !== tile.generation || !this.tiles.includes(tile) || this.phase !== 'open') { this.stopPlan(plan); return; }
        tile.regrading = false;
        tile.askedHeight = tile.height;
        tile.askedAgain = false;
        tile.next = plan;
        this.followHeight(tile, plan);
        if (tile.handover || !tile.plan) this.takeNext(tile, false);
        else this.emit();
      },
      error => {
        if (generation !== tile.generation || !this.tiles.includes(tile)) return;
        this.options.report?.('swap', error);
        tile.regrading = false;
        if (cancelled(error) && !tile.askedAgain) {
          tile.askedAgain = true;
          const previous = tile.previousChannelId;
          tile.channelId = previous ?? tile.channelId;
          this.handOver(tile, channelId);
          return;
        }
        tile.askedAgain = false;
        if (tile.handover || !tile.plan) {
          // The old session ended meanwhile: nothing is left playing, so the refusal is the tile's.
          tile.previousChannelId = null;
          tile.handover = false;
          this.fail(tile, error);
          return;
        }
        tile.channelId = tile.previousChannelId ?? tile.channelId;
        tile.previousChannelId = null;
        this.showNotice(tile, switchNotice(error, this.options.channelName?.(channelId) ?? ''));
      },
    );
    this.emit();
  }

  /** A plan asked for without a height carries the server's; a tile drawn at another height asks
   * for it in turn (its height may have been measured while the plan was on its way). */
  private followHeight(tile: TileRecord, plan: PlaybackPlan): void {
    if (tile.askedHeight === undefined) {
      const given = (plan as { multiview?: { maxHeight?: number } }).multiview?.maxHeight;
      if (typeof given === 'number' && given > 0) tile.askedHeight = given;
    }
    if (tile.height === undefined || tile.askedHeight === tile.height || tile.heightTimer) return;
    const grow = tile.askedHeight === undefined || tile.height > tile.askedHeight;
    tile.heightTimer = setTimeout(() => { tile.heightTimer = undefined; this.regrade(tile); }, grow ? GROW_AFTER_MS : SHRINK_AFTER_MS);
  }

  private showNotice(tile: TileRecord, notice: string): void {
    this.clearNotice(tile);
    tile.notice = notice;
    tile.noticeTimer = setTimeout(() => { tile.noticeTimer = undefined; tile.notice = null; this.emit(); }, NOTICE_MS);
    this.emit();
  }

  private clearNotice(tile: TileRecord): void {
    clearTimeout(tile.noticeTimer);
    tile.noticeTimer = undefined;
    tile.notice = null;
  }

  /** The new-height session shows its first picture: it takes the tile's place and the old one stops. */
  /** `ended`: the old session already ended (Ether's handover), so there is nothing to stop. */
  private takeNext(tile: TileRecord, playing = true, ended = false): void {
    const next = tile.next;
    if (!next) return;
    const old = tile.plan;
    const channelChanged = tile.previousChannelId !== null || (old && next.channelId !== old.channelId);
    tile.next = null;
    tile.handover = false;
    tile.previousChannelId = null;
    clearTimeout(tile.livePictureTimer);
    tile.livePictureTimer = undefined;
    if (channelChanged) {
      tile.liveEvent = null;
      tile.livePicture = undefined;
    } else if (old?.sessionId !== next.sessionId) {
      tile.livePicture?.suspend();
    }
    tile.plan = next;
    tile.playing = playing;
    tile.playingSince = playing ? Date.now() : 0;
    tile.buffering = false;
    // The new view consumed a muting command with the current id: its own state comes with a new one.
    tile.commandId += 1;
    tile.command = { id: tile.commandId, type: 'mute', muted: tile.muted };
    this.unfollow(tile);
    this.follow(tile, next);
    if (old && !ended) this.stopPlan(old);
    this.emit();
  }

  private follow(tile: TileRecord, plan: PlaybackPlan): void {
    const follow = this.options.source.follow;
    if (!follow) return;
    const abort = new AbortController();
    tile.following = abort;
    const sessionId = plan.sessionId;
    const run = () => {
      follow.call(this.options.source, sessionId, {
        plan: next => { if (!abort.signal.aborted) this.updatePlan(tile.slot, next); },
        liveEvent: ref => { if (!abort.signal.aborted) this.setLiveEvent(sessionId, ref); },
      }, abort.signal).catch(error => { if (!abort.signal.aborted) this.options.report?.('follow', error); })
        .finally(() => { if (!abort.signal.aborted && tile.plan?.sessionId === sessionId) setTimeout(() => { if (!abort.signal.aborted && tile.plan?.sessionId === sessionId) run(); }, FOLLOW_RETRY_MS); });
    };
    run();
  }

  private unfollow(tile: TileRecord): void {
    tile.following?.abort();
    tile.following = null;
  }

  /** Forget the session without stopping it (the group's delete ends it). */
  private reset(tile: TileRecord): void {
    tile.generation += 1;
    this.unfollow(tile);
    clearTimeout(tile.heightTimer);
    tile.heightTimer = undefined;
    tile.next = null;
    tile.askedHeight = undefined;
    tile.plan = null;
    tile.playing = false;
    tile.buffering = false;
    clearTimeout(tile.livePictureTimer);
    tile.livePictureTimer = undefined;
    tile.livePicture = undefined;
    tile.reconnect?.cancel();
    tile.reconnect = undefined;
    if (tile.command?.type === 'seek' || tile.command?.type === 'retry') {
      tile.command = { id: ++tile.commandId, type: 'mute', muted: tile.muted };
    }
    tile.liveEvent = null;
    tile.refusal = null;
    tile.askedAgain = false;
    tile.regrading = false;
    tile.handover = false;
    tile.previousChannelId = null;
    this.clearNotice(tile);
    this.clearFailing(tile);
    clearTimeout(tile.startRetryTimer);
    tile.startRetryTimer = undefined;
    tile.startRetries = 0;
  }

  private applyAudio(): void {
    for (const tile of this.tiles) {
      const muted = tile.slot !== this.focusedSlot || this.silent;
      if (muted === tile.muted && tile.command) continue;
      tile.muted = muted;
      tile.commandId += 1;
      tile.command = { id: tile.commandId, type: 'mute', muted };
    }
  }

  private compose(): MultiviewView {
    return {
      phase: this.phase,
      failure: this.failure,
      tiles: this.tiles.map(tile => ({
        slot: tile.slot,
        channelId: tile.channelId,
        state: tile.refusal ? 'failed' : this.phase !== 'open' ? 'waiting' : !tile.plan ? 'tuning' : tile.playing ? 'playing' : 'tuning',
        plan: tile.plan,
        next: tile.next,
        refusal: tile.refusal,
        buffering: tile.playing && tile.buffering,
        reconnecting: tile.reconnect?.active,
        muted: tile.muted,
        command: tile.command,
        liveEvent: tile.previousChannelId === null ? tile.liveEvent : null,
        notice: tile.notice,
      })),
      layout: settleLayout(this.chosenLayout, this.tiles.length),
      layouts: layoutsFor(this.tiles.length),
      maxTiles: this.maxTiles,
      focused: this.focusedSlot,
      fullscreen: this.fullscreenSlot,
    };
  }

  private emit(): void {
    this.current = this.compose();
    for (const listener of [...this.listeners]) listener();
  }
}

/** The words for a refused channel change: the cap names the channel's provider. */
function switchNotice(error: unknown, channel: string): string {
  const cap = connectionCap(error);
  if (cap) return capTitle(cap, channel);
  return channel ? msg('multiview.switchFailed', { channel }) : msg('multiview.unavailable');
}

function sameEvent(a: LiveEventRef | null, b: LiveEventRef | null): boolean {
  return a === b || (!!a && !!b && a.id === b.id && a.feed === b.feed);
}
