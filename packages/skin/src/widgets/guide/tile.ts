import type { GuideWatchOrigin } from './phone-activation';
// The preview tile: one ambient channel session shared by the guide's header and a live
// home's monitor. It tunes to the viewer's remembered channel or the first that plays in server
// order, keeps that channel selected if it cannot play, and
// owns the current session. Full watch shares that session without a server retune.
import type { Command, Snapshot } from '@vela/player-api';
import { audioClockProgress, type AudioClock, finalRefusal, serverRefused, startRefusal, startRetry, VelaError, type StartRefusal } from '@vela/core';
import type { LivePreviewMode, PlaybackPlan } from '@vela/protocol/types';
import type { LiveSource } from './source';
import { forcedMute } from '../../quiet-playback';
import { previewFailure, previewTiming } from './diagnostics';

export type TileState = 'off' | 'tune-in' | 'connecting' | 'playing' | 'unavailable' | 'stuck';
export type TileSurface = 'preview' | 'watch';

export function previewFailureMessage(state: TileState) {
  if (state === 'stuck') return 'live.previewStuck';
  if (state === 'unavailable') return 'live.previewUnavailable';
  return null;
}

export interface TileView {
  state: TileState;
  presented?: boolean;
  picturePresented?: boolean;
  channelId: string;
  muted: boolean;
  /** The viewer's mute choice, if they used the preview's mute control. */
  viewerMuted?: boolean;
  fullscreen: boolean;
  /** The session to draw, while connecting or playing. */
  plan: PlaybackPlan | null;
  /** The latest mute command for the player view. */
  command: Command | null;
  /** Why the channel could not play (the server's refusal or the engine's failure), once given up. */
  failure: StartRefusal | null;
  /** The server allowed asking again: when the tile does, and why the last attempt was refused. */
  retrying: { seconds: number; message: string } | null;
}

/** Carry a viewer choice even when Select opens a channel whose tune is still pending. */
export function initialWatchMute(tile: TileView | null): boolean | undefined {
  return tile?.fullscreen ? tile.viewerMuted : undefined;
}

/** What the tile is allowed to want right now, decided by the controller. */
export interface TileInputs {
  /** A surface that can show the tile is visible and the channel lineup is known. */
  open: boolean;
  /** Not open only because nobody has touched the app for a while: the place keeps an offer to tune in. */
  resting?: boolean;
  /** Channel ids in the server's order. */
  order: readonly string[];
  remembered: string;
  /** Reduced motion or Save-Data: wait for the viewer to tune in. */
  quiet: boolean;
  /** The app can draw a picture (a player view exists). */
  canPreview: boolean;
}

/**
 * Ether supersedes a client's live session when the same device tunes again, and a quick zap can
 * overlap two tunes: the one it cancels may be the channel the viewer landed on. That refusal
 * says nothing about the channel, so it is asked once more before anything is shown.
 */
function cancelledTune(error: unknown): boolean {
  return error instanceof VelaError && error.detail.code === 'cancelled';
}

/** Waits before re-sending a stop the server did not confirm; after these the tile says so. */
const STOP_RETRIES = [1000, 3000, 8000];
/** After those: a server that was away learns of the stop when it is back, and the next channel can start. */
const STOP_REST_MS = 15_000;
const STOP_RESTS = 240;
/** A preview whose server stopped answering asks again this often. */
const RETURN_MS = 10_000;
/** A picture that keeps breaking off is not brought back for ever. */
const PICTURE_RETURNS = 3;
/** A stop the server never answers counts as unconfirmed after this, so the tile cannot wait forever. */
const STOP_ANSWER_MS = 10_000;
/** Give the retained guide time to reclaim its preview after the watch route loses focus. */
const GUIDE_PICTURE_RETURN_MS = 1500;
const GUIDE_PICTURE_GROW_MS = 32;

interface Stopping {
  plan: PlaybackPlan;
  tries: number;
  failed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** The attempt in flight; a late answer to an earlier attempt only counts when it confirms the stop. */
  attempt?: number;
  deadline?: ReturnType<typeof setTimeout>;
}

export interface PreviewAudio {
  defaultMuted: boolean;
  /** Undefined until the local preference has loaded. */
  choice?: boolean | null;
  save?(muted: boolean): void;
  pauseListening?(): void;
  canAutoplaySound?(): boolean;
}

export function readPreviewMute(value: string | null): boolean | null {
  return value === 'muted' ? true : value === 'audible' ? false : null;
}

export class Tile {
  private inputs: TileInputs = { open: false, order: [], remembered: '', quiet: false, canPreview: false };
  private chosen = '';
  private automatic?: { order: TileInputs['order']; remembered: string; target: string };
  private manual = false;
  private givenUp = false;
  private generation = 0;
  private requesting = -1;
  private pendingTune: AbortController | undefined;
  private awaitingGuideFocus = false;
  private cancelSelection: (() => void) | undefined;
  private held: PlaybackPlan | null = null;
  private playing = false;
  private presentedSession: string | null = null;
  private pictureSession: string | null = null;
  private audioClock?: AudioClock;
  private viewerMuted?: boolean;
  private previewChoice: boolean | null | undefined;
  private previewMuted = true;
  private listening = false;
  private listeningSuppressed = false;
  private commandId = 0;
  private command: Command | null = null;
  private fullscreen = false;
  private continuousPicture = false;
  private returningPicture?: ReturnType<typeof setTimeout>;
  private openingWatch?: ReturnType<typeof setTimeout>;
  private mode: LivePreviewMode = 'auto';
  private resumes = false;
  /** The last played channel would not come back: the place stays empty until the viewer picks one. */
  private resumeFailed = false;
  private readonly stopping = new Map<string, Stopping>();
  private failure: StartRefusal | null = null;
  private retries = 0;
  private retryingIn = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private askedAgain = false;
  private returnTimer: ReturnType<typeof setTimeout> | undefined;
  private pictureReturns = 0;
  private disposed = false;

  constructor(
    private readonly source: LiveSource,
    private readonly changed: () => void,
    private readonly openWatch: (channelId: string, promote?: boolean, origin?: GuideWatchOrigin) => void,
    private readonly previewAudio: PreviewAudio = { defaultMuted: true, choice: null },
  ) {
    this.previewChoice = previewAudio.choice;
    this.previewMuted = this.muteForPreview();
  }

  restorePreviewMute(choice: boolean | null): void {
    // The viewer may have used the control while the first local read was in flight.
    if (this.previewChoice !== undefined) return;
    this.previewChoice = choice;
    if (!this.held && !this.fullscreen) this.previewMuted = this.muteForPreview();
  }

  setListening(playing: boolean): void {
    if (this.listening === playing) return;
    this.listening = playing;
    if (!playing || this.fullscreen) return;
    this.listeningSuppressed = true;
    if (!this.previewMuted) {
      this.previewMuted = true;
      this.changed();
    }
  }

  private muteForPreview(): boolean {
    return forcedMute() || this.listening || this.listeningSuppressed || this.previewChoice === undefined ||
      (this.previewChoice ?? this.previewAudio.defaultMuted) || this.previewAudio.canAutoplaySound?.() === false;
  }

  /** The channel on the tile: the viewer's choice, else the current automatic candidate. */
  get target(): string {
    if (this.chosen) return this.chosen;
    const { order, remembered } = this.inputs;
    if (this.automatic?.order !== order || this.automatic.remembered !== remembered) {
      this.automatic = { order, remembered, target: remembered && order.includes(remembered) ? remembered : order[0] ?? '' };
    }
    return this.automatic.target;
  }

  get previewEnabled(): boolean { return this.mode !== 'off'; }

  /** Only Select tunes the preview: a channel the viewer tuned stays while the highlight moves on. */
  private get pinned(): boolean { return this.mode === 'on-click' && (this.manual || this.resuming); }

  /** A guide tuned by Select opens with the channel played last, where the server lets a preview start by itself. */
  private get resuming(): boolean {
    const { order, remembered, quiet } = this.inputs;
    return this.mode === 'on-click' && this.resumes && !this.manual && !this.resumeFailed && !quiet &&
      remembered !== '' && this.target === remembered && order.includes(remembered);
  }

  private get allowed(): boolean {
    if (this.fullscreen) return true;
    if (this.mode === 'off') return false;
    return this.mode === 'auto' ? !this.inputs.quiet || this.manual : this.manual || this.resuming;
  }

  private get open(): boolean {
    return this.inputs.open || this.fullscreen || this.returningPicture !== undefined;
  }

  private get wanted(): boolean {
    const { canPreview } = this.inputs;
    return this.open && canPreview && this.allowed && this.target !== '' && !this.givenUp;
  }

  view(): TileView {
    return {
      state: this.state(),
      presented: !!this.held && this.presentedSession === this.held.sessionId,
      picturePresented: !!this.held && this.pictureSession === this.held.sessionId,
      channelId: this.target,
      muted: this.fullscreen ? this.viewerMuted ?? true : forcedMute() || this.previewMuted,
      viewerMuted: this.viewerMuted,
      fullscreen: this.fullscreen,
      plan: this.wanted ? this.held : null,
      command: this.command,
      failure: this.givenUp ? this.failure ?? { message: '', code: '', errorClass: '' } : null,
      retrying: this.retryingIn > 0 ? { seconds: this.retryingIn, message: this.failure?.message ?? '' } : null,
    };
  }

  private state(): TileState {
    if (this.target === '' || !this.inputs.canPreview || (this.mode === 'off' && !this.fullscreen)) return 'off';
    if (!this.open) return this.inputs.resting ? 'tune-in' : 'off';
    if (!this.allowed) return 'tune-in';
    if (!this.held && [...this.stopping.values()].some(s => s.failed && s.tries > STOP_RETRIES.length)) return 'stuck';
    if (this.givenUp) return 'unavailable';
    return this.held && this.playing ? 'playing' : 'connecting';
  }

  setMode(mode: LivePreviewMode, resumes = false): void {
    if (this.mode === mode && this.resumes === resumes) return;
    this.mode = mode;
    this.resumes = resumes;
    // Choosing tune-on-select keeps the channel already on show; the highlight just stops moving it.
    if (mode !== 'auto') this.manual = mode === 'on-click' && this.held !== null;
    this.settle();
    this.changed();
  }

  /** Re-decide after the controller's inputs changed: tune when wanted, release when not. */
  update(inputs: TileInputs): void {
    const previousTarget = this.target;
    if (inputs.open && this.held && !this.chosen && previousTarget &&
        inputs.order !== this.inputs.order && !inputs.order.includes(previousTarget)) this.chosen = previousTarget;
    this.inputs = inputs;
    if (inputs.open && !this.fullscreen) this.clearReturningPicture();
    // The automatic channel can change as the lineup or remembered selection arrives.
    // Invalidate the whole attempt so a late reply or retry cannot strand the next tune.
    if (this.open && previousTarget && previousTarget !== this.target) {
      this.drop();
      this.givenUp = false;
      this.failure = null;
    }
    this.settleVisibility();
  }

  private settleVisibility(): void {
    if (!this.open) {
      if (this.awaitingGuideFocus || this.cancelSelection) this.drop();
      if (this.givenUp || this.chosen || this.manual || this.resumeFailed) this.forget(this.inputs.resting);
      this.resetMute();
    }
    this.settle();
  }

  private settle(): void {
    // An obsolete tune can still return a session we own. Retire it (or the
    // held preview) before the next start competes for the same broker/tuner.
    if (this.wanted && !this.held && !this.pendingTune && !this.cancelSelection && this.stopping.size === 0
        && this.requesting !== this.generation) this.request();
    if (!this.wanted && (this.held || this.requesting === this.generation)) this.release();
  }

  private request(): void {
    const generation = this.generation;
    const channelId = this.target;
    this.requesting = generation;
    if (!this.fullscreen) {
      this.listeningSuppressed = this.listening;
      this.previewMuted = this.muteForPreview();
    }
    const request = new AbortController();
    this.pendingTune = request;
    if (!this.fullscreen) previewTiming('requested', channelId);
    this.source.tune(channelId, request.signal).then(
      plan => {
        this.pendingTune = undefined;
        if (generation !== this.generation || !this.wanted || channelId !== this.target) {
          this.stop(plan);
          return;
        }
        if (!this.fullscreen) previewTiming('plan', channelId);
        this.held = plan;
        this.playing = false;
        this.retries = 0;
        this.retryingIn = 0;
        this.askedAgain = false;
        this.failure = null;
        this.changed();
      },
      error => {
        this.pendingTune = undefined;
        if (generation !== this.generation) { this.settle(); return; }
        previewFailure('tune', error);
        if (cancelledTune(error) && !this.askedAgain && this.wanted && channelId === this.target) {
          this.askedAgain = true;
          this.request();
          return;
        }
        // A refusal the server allows retrying is asked again on its terms; anything else is final.
        const seconds = startRetry(error, this.retries);
        if (seconds <= 0) {
          this.fail(error);
          if (!serverRefused(error) && !finalRefusal(error) && !cancelledTune(error)) this.returnLater();
          return;
        }
        this.retries += 1;
        this.retryingIn = seconds;
        this.failure = startRefusal(error);
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined;
          this.retryingIn = 0;
          if (generation !== this.generation) return;
          if (this.wanted && channelId === this.target) this.request();
          else this.requesting = -1;
          this.changed();
        }, seconds * 1000);
        this.changed();
      },
    );
  }

  /** A failed channel stays selected until the viewer retries or explicitly changes it. */
  fail(reason?: unknown): void {
    if (!this.fullscreen && this.resuming && this.presentedSession === null) {
      this.drop();
      this.resumeFailed = true;
      this.settle();
      this.changed();
      return;
    }
    this.drop();
    this.givenUp = true;
    this.failure = reason === undefined ? null : startRefusal(reason);
    this.settle();
    this.changed();
  }

  /** The held session's player gave up. One that had shown its picture is brought back. */
  pictureFailed(reason?: unknown): void {
    const shown = !!this.held && this.presentedSession === this.held.sessionId;
    this.fail(reason);
    if (shown && this.pictureReturns++ < PICTURE_RETURNS) this.returnLater();
  }

  /** The preview says it is unavailable and asks once more later, unless the viewer moves on first. */
  private returnLater(): void {
    if (this.fullscreen || !this.open) return;
    this.returnTimer = setTimeout(() => {
      this.returnTimer = undefined;
      if (!this.givenUp || this.fullscreen) return;
      this.givenUp = false;
      this.settle();
      this.changed();
    }, RETURN_MS);
  }

  /** Try the channel again from the start (the viewer's Try again), whatever state it is in. */
  restart(channelId: string): void {
    this.drop();
    this.manual = true;
    this.chosen = channelId;
    this.pictureReturns = 0;
    this.givenUp = false;
    this.failure = null;
    this.settle();
    this.changed();
  }

  /** The player view's report for the held session. */
  snapshot(snapshot: Snapshot, surface: TileSurface, reportSound = true): boolean {
    if (!this.ownsSurface(surface, snapshot.sessionId)) return false;
    if (snapshot.state === 'failed') {
      this.pictureFailed(snapshot.failure ? new Error(snapshot.failure.message) : undefined);
      return false;
    }
    const audio = this.held?.media === 'audio' || snapshot.audioOnlyOutput;
    const running = snapshot.state === 'playing' && !snapshot.waiting;
    const { clock, advanced } = audioClockProgress(this.audioClock, audio && running ? snapshot : {});
    this.audioClock = clock;
    const presented = (snapshot.videoPresented === true || advanced) && snapshot.sessionId !== this.presentedSession;
    if (presented) {
      // From its first picture on, a channel that came back by itself is the viewer's own.
      if (this.resuming) this.manual = true;
      this.presentedSession = snapshot.sessionId;
      if (surface === 'preview') previewTiming('presented', this.target);
    }
    const picture = !audio && snapshot.videoPresented === true && snapshot.sessionId !== this.pictureSession;
    if (picture) this.pictureSession = snapshot.sessionId;
    // A host can present video before (or without) updating its frame statistics.
    const videoReady = snapshot.videoPresented ?? (snapshot.totalFrames !== 0);
    const playing = running && (audio ? this.presentedSession === snapshot.sessionId : videoReady);
    if (reportSound && surface === 'preview' && presented && snapshot.muted && this.previewAudio.canAutoplaySound) this.previewMuted = true;
    if (playing === this.playing) {
      if (presented || picture) this.changed();
      return false;
    }
    this.playing = playing;
    if (playing && surface === 'preview') previewTiming('playing', this.target);
    this.changed();
    return playing;
  }

  ownsSurface(surface: TileSurface, sessionId: string | null): boolean {
    return !!this.held && this.held.sessionId === sessionId && this.fullscreen === (surface === 'watch');
  }

  /** The grid committed a focus move. Retire the old preview while navigation settles. */
  focusSelection(channelId: string, schedule: (ready: () => void) => () => void): void {
    if (!this.inputs.open || this.fullscreen || this.pinned || channelId === this.target) return;
    this.selectPreview(channelId);
    this.awaitingGuideFocus = true;
    this.scheduleSelection(schedule);
    this.changed();
  }

  /** A page opening or returning replaces focus from the previous page. */
  followSelection(channelId: string, schedule?: (ready: () => void) => () => void, replaceFocus = false): void {
    if (!this.inputs.open || this.fullscreen) return;
    if (this.awaitingGuideFocus) {
      if (channelId !== this.target && !replaceFocus) return;
      this.awaitingGuideFocus = false;
    }
    if (this.pinned || channelId === this.target) return;
    this.selectPreview(channelId);
    if (schedule) this.scheduleSelection(schedule);
    this.settle();
    this.changed();
  }

  private scheduleSelection(schedule: (ready: () => void) => () => void): void {
    previewTiming('focused', this.target);
    this.cancelSelection = schedule(() => {
      this.cancelSelection = undefined;
      this.settle();
    });
  }

  private selectPreview(channelId: string): void {
    this.drop();
    this.chosen = channelId;
    this.pictureReturns = 0;
    this.givenUp = false;
    this.failure = null;
  }

  /** An explicit tune from Select, favourites or channel controls. */
  retune(channelId: string, manual = true): void {
    const enabling = manual && !this.manual;
    if (manual) {
      this.manual = true;
      this.awaitingGuideFocus = false;
      this.cancelSelection?.();
      this.cancelSelection = undefined;
    }
    if (channelId === this.target && !this.givenUp) {
      // Focusing the automatic candidate is still an explicit choice. A later playback
      // failure must not silently switch the preview to another channel.
      this.chosen = channelId;
      if (enabling) this.tuneIn();
      else this.settle();
      return;
    }
    this.drop();
    this.chosen = channelId;
    this.pictureReturns = 0;
    this.givenUp = false;
    this.failure = null;
    this.settle();
    this.changed();
  }

  tuneIn(): void {
    this.manual = true;
    this.awaitingGuideFocus = false;
    this.cancelSelection?.();
    this.cancelSelection = undefined;
    this.settle();
    this.changed();
  }

  toggleMute(): void {
    if (this.fullscreen || forcedMute()) return;
    const muted = !this.previewMuted;
    // Like starting audible playback, a deliberate unmute takes over from listening.
    if (!muted && this.listening) this.previewAudio.pauseListening?.();
    this.listeningSuppressed = !muted && this.listening;
    this.previewChoice = muted;
    this.viewerMuted = muted;
    this.previewMuted = muted || this.listeningSuppressed;
    this.previewAudio.save?.(muted);
    this.commandId += 1;
    this.command = { id: this.commandId, type: 'mute', muted: this.previewMuted };
    this.changed();
  }

  /** The same owned session is displayed full screen, without stopping or starting it again. */
  watch(channelId: string, promote?: boolean, origin?: GuideWatchOrigin): void {
    this.continuousPicture = !!promote && !!this.held && channelId === this.target;
    this.enterWatch(channelId);
    const open = () => {
      this.openingWatch = undefined;
      if (origin) this.openWatch(channelId, promote, origin);
      else this.openWatch(channelId, promote);
    };
    clearTimeout(this.openingWatch);
    // The running picture fills the screen first. Building the watch page takes a weak TV box seconds,
    // and in one step with it the picture would stay small until the page is done.
    if (this.continuousPicture) this.openingWatch = setTimeout(open, GUIDE_PICTURE_GROW_MS);
    else open();
  }

  enterWatch(channelId: string): void {
    this.clearReturningPicture();
    if (!this.fullscreen && !this.continuousPicture) {
      this.playing = false;
      this.audioClock = undefined;
    }
    this.fullscreen = true;
    this.retune(channelId);
    this.settle();
    this.changed();
  }

  leaveWatch(returnToPreview = true): void {
    if (!this.fullscreen) return;
    if (!returnToPreview) this.release();
    else if (this.continuousPicture && this.held) {
      this.returningPicture = setTimeout(() => {
        this.returningPicture = undefined;
        this.settleVisibility();
        this.changed();
      }, GUIDE_PICTURE_RETURN_MS);
    } else {
      this.playing = false;
      this.audioClock = undefined;
    }
    this.continuousPicture = false;
    this.fullscreen = false;
    if (this.listening) {
      this.listeningSuppressed = true;
      this.previewMuted = true;
    }
    this.changed();
  }

  updatePlan(plan: PlaybackPlan): void {
    if (this.held?.sessionId === plan.sessionId || (this.fullscreen && plan.channelId === this.target)) {
      if (this.held?.sessionId !== plan.sessionId) {
        this.audioClock = undefined;
        this.playing = false;
      }
      this.held = plan;
      this.givenUp = false;
      this.failure = null;
      this.changed();
    }
  }

  /** The tile says its stop did not take; the viewer asks again. */
  retryStop(): void {
    for (const entry of this.stopping.values()) {
      if (!entry.failed || entry.tries <= STOP_RETRIES.length) continue;
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.failed = false;
      this.send(entry);
    }
    this.changed();
  }

  /** Leaving: stop everything, forget the run. A pending stop still completes in the background. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.openingWatch);
    this.inputs = { ...this.inputs, open: false };
    this.fullscreen = false;
    this.drop();
  }

  /** A guide that only rests is still on its channel, so the monitor goes on offering that one. */
  private forget(keepsChannel = false): void {
    this.givenUp = false;
    this.failure = null;
    if (!keepsChannel) this.chosen = '';
    this.manual = false;
    this.resumeFailed = false;
  }

  private release(): void {
    this.drop();
    this.resetMute();
  }

  private resetMute(): void {
    this.viewerMuted = undefined;
    this.command = null;
  }

  /** Stop the held session, if any, and stop waiting for the one being requested. */
  private clearReturningPicture(): void {
    clearTimeout(this.returningPicture);
    this.returningPicture = undefined;
  }

  private drop(): void {
    this.clearReturningPicture();
    if (this.held) this.stop(this.held);
    this.held = null;
    this.audioClock = undefined;
    this.presentedSession = null;
    this.pictureSession = null;
    this.playing = false;
    this.generation += 1;
    this.pendingTune?.abort();
    this.awaitingGuideFocus = false;
    this.cancelSelection?.();
    this.cancelSelection = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    clearTimeout(this.returnTimer);
    this.returnTimer = undefined;
    this.retries = 0;
    this.retryingIn = 0;
    this.askedAgain = false;
  }

  private stop(plan: PlaybackPlan): void {
    if (this.stopping.has(plan.sessionId)) return;
    if (plan.channelId) previewTiming('retiring', plan.channelId);
    const entry: Stopping = { plan, tries: 0, failed: false };
    this.stopping.set(plan.sessionId, entry);
    this.send(entry);
  }

  private send(entry: Stopping): void {
    const attempt = (entry.attempt ?? 0) + 1;
    entry.attempt = attempt;
    const failed = (error: unknown) => {
      if (entry.attempt !== attempt || this.stopping.get(entry.plan.sessionId) !== entry) return;
      clearTimeout(entry.deadline);
      entry.deadline = undefined;
      entry.attempt = undefined;
      previewFailure('stop', error);
      this.stopFailed(entry);
    };
    entry.deadline = setTimeout(() => failed(new Error('Stop unanswered')), STOP_ANSWER_MS);
    this.source.stop(entry.plan).then(
      () => { if (this.stopping.get(entry.plan.sessionId) === entry) this.stopped(entry); },
      failed,
    );
  }

  private stopped(entry: Stopping): void {
    clearTimeout(entry.timer);
    clearTimeout(entry.deadline);
    this.stopping.delete(entry.plan.sessionId);
    if (entry.plan.channelId) previewTiming('retired', entry.plan.channelId);
    this.settle();
    this.changed();
  }

  private stopFailed(entry: Stopping): void {
    entry.failed = true;
    const quick = STOP_RETRIES[entry.tries];
    entry.tries += 1;
    if (quick === undefined && (this.disposed || entry.tries > STOP_RETRIES.length + STOP_RESTS)) { this.changed(); return; }
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      // Past the quick tries the tile goes on saying that the stop has not taken.
      entry.failed = quick === undefined;
      this.send(entry);
      this.changed();
    }, quick ?? STOP_REST_MS);
    this.changed();
  }
}

export type TilePart = 'action' | 'speaker';

/** Which of the tile's two controls has the remote. */
export interface TileFocus { current(): TilePart | null; set(part: TilePart, focused: boolean): void; observe(changed: () => void): () => void }

export function createTileFocus(): TileFocus {
  let part: TilePart | null = null;
  const changed = new Set<() => void>();
  return {
    current: () => part,
    set: (next, focused) => {
      const value = focused ? next : part === next ? null : part;
      if (value === part) return;
      part = value;
      changed.forEach(call => call());
    },
    observe: call => { changed.add(call); return () => { changed.delete(call); }; },
  };
}
