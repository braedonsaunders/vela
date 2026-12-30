// App settings: the viewer's Settings choices that Ether keeps on the server (GET/PUT
// /vela/v0/app-settings), so they follow the viewer to every device and the owner can change them
// from the console. The server's copy wins; the device keeps the last copy for offline use. The first
// time a viewer signs in to a server that has none yet, the device uploads what it already had. A
// server without app settings (an older Ether, Plex, Jellyfin) answers null, and the choices stay on
// this device as before. Streaming quality is not among them: a phone and a TV need different
// values, so it stays on each device, and a server that still sends one is ignored.
import { storedPlayerSettings, type SkipMode, type StoredPlayerSettings } from './store/player-settings';

/** The server's document, field for field. */
export interface AppSettings {
  autoplayNext: boolean;
  /** Ask "Are you still watching?" after this many episodes in a row; 0 never asks. */
  stillWatching: 0 | 3 | 5;
  skipIntro: SkipMode;
  skipCredits: SkipMode;
  skipRecap: SkipMode;
  hideSpoilers: { stills: boolean; summaries: boolean; names: boolean };
}

/** GET and PUT answer the settings and whether anyone saved them yet. */
export interface ServerAppSettings {
  settings: AppSettings;
  stored: boolean;
}

/** The player choices app settings cover. */
export type AppPlayerSettings = Pick<StoredPlayerSettings, 'autoplayNext' | 'stillWatchingAfter' | 'skipIntro' | 'skipCredits' | 'skipRecap' | 'episodeSpoilers'>;

/** This device's choices as the server's document. */
export function appSettingsFrom(player: AppPlayerSettings): AppSettings {
  return {
    autoplayNext: player.autoplayNext,
    stillWatching: player.stillWatchingAfter === 0 || player.stillWatchingAfter === 5 ? player.stillWatchingAfter : 3,
    skipIntro: player.skipIntro,
    skipCredits: player.skipCredits,
    skipRecap: player.skipRecap,
    hideSpoilers: {
      stills: player.episodeSpoilers.hideEpisodeStills,
      summaries: player.episodeSpoilers.hideEpisodeSummaries,
      names: player.episodeSpoilers.hideEpisodeNames,
    },
  };
}

/** The server's document as this device's choices, read defensively: anything unknown is the default. */
export function appSettingsParts(value: unknown): AppPlayerSettings {
  const doc = record(value);
  const spoilers = record(doc.hideSpoilers);
  const player = storedPlayerSettings({
    autoplayNext: doc.autoplayNext,
    stillWatchingAfter: doc.stillWatching,
    skipIntro: doc.skipIntro,
    skipCredits: doc.skipCredits,
    skipRecap: doc.skipRecap,
    episodeSpoilers: { hideEpisodeStills: spoilers.stills, hideEpisodeSummaries: spoilers.summaries, hideEpisodeNames: spoilers.names },
  });
  return {
    autoplayNext: player.autoplayNext, stillWatchingAfter: player.stillWatchingAfter,
    skipIntro: player.skipIntro, skipCredits: player.skipCredits, skipRecap: player.skipRecap, episodeSpoilers: player.episodeSpoilers,
  };
}

/** A server reply, or null when it is not one. */
export function serverAppSettings(value: unknown): ServerAppSettings | null {
  const reply = record(value);
  if (!reply.settings || typeof reply.settings !== 'object') return null;
  return { settings: appSettingsFrom(appSettingsParts(reply.settings)), stored: reply.stored === true };
}

export const sameAppSettings = (a: AppSettings, b: AppSettings) => JSON.stringify(a) === JSON.stringify(b);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** A change to app settings: only the fields it names (and, inside hideSpoilers, only its own). */
export type AppSettingsPatch = Partial<Omit<AppSettings, 'hideSpoilers'>> & {
  hideSpoilers?: Partial<AppSettings['hideSpoilers']>;
};

const isGroup = (key: string): key is 'hideSpoilers' => key === 'hideSpoilers';

/** What `now` changed from `before`, field by field. */
export function appSettingsChanges(before: AppSettings, now: AppSettings): AppSettingsPatch {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(now) as (keyof AppSettings)[]) {
    if (isGroup(key)) {
      const was = before[key] as unknown as Record<string, unknown>;
      const is = now[key] as unknown as Record<string, unknown>;
      const changed = Object.fromEntries(Object.entries(is).filter(([field, value]) => was[field] !== value));
      if (Object.keys(changed).length) out[key] = changed;
    } else if (before[key] !== now[key]) {
      out[key] = now[key];
    }
  }
  return out as AppSettingsPatch;
}

/** `patch` laid over `base`, the later change winning field by field. Works for two patches as well. */
export function mergeAppSettings<T extends AppSettings | AppSettingsPatch>(base: T, patch: AppSettingsPatch): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isGroup(key) ? { ...(base as unknown as Record<string, object | undefined>)[key], ...(value as object) } : value;
  }
  return out as T;
}

const emptyPatch = (patch: AppSettingsPatch | undefined) => !patch || Object.keys(patch).length === 0;

/** `patch` without the fields `sent` carried with the same value: what is still to be sent. */
export function remainingAppSettings(patch: AppSettingsPatch, sent: AppSettingsPatch): AppSettingsPatch {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    const gone = (sent as Record<string, unknown>)[key];
    if (isGroup(key)) {
      const left = Object.fromEntries(Object.entries(value as object).filter(([field, v]) => (gone as Record<string, unknown> | undefined)?.[field] !== v));
      if (Object.keys(left).length) out[key] = left;
    } else if (gone !== value) {
      out[key] = value;
    }
  }
  return out as AppSettingsPatch;
}

/** The viewer whose choices the device shows, as a key; '' when nobody is signed in. Offline is still the
 * same viewer: what they change then waits for the server. */
export function appSettingsScope(auth: { phase: string; serverId: string; viewerId: string }): string {
  const known = auth.phase === 'signed-in' || auth.phase === 'offline';
  return known && auth.serverId && auth.viewerId ? JSON.stringify([auth.serverId, auth.viewerId]) : '';
}

/** What the sync keeps on the device for one viewer of one server. */
export interface AppSettingsSyncState {
  /** This device already sent its own choices once (or took the server's). */
  uploaded: boolean;
  /** Changes made here that the server has not confirmed yet (made offline, or their save failed),
   * fixed when they were made, so they go to this viewer whatever the device shows later. */
  pending?: AppSettingsPatch;
}

export interface AppSettingsSyncHost {
  /** The server's copy; null when the server keeps none. Throws when the server cannot be reached, or
   * when the device now has another viewer signed in. */
  fetch(): Promise<ServerAppSettings | null>;
  /** Saves a change for this viewer; null when the server keeps none. Throws when it cannot be
   * reached, or when the device now has another viewer signed in. A first upload is taken only while
   * the server keeps nothing yet; otherwise it answers what it has. */
  save(change: AppSettingsPatch, firstUpload: boolean): Promise<ServerAppSettings | null>;
  /** The device's current choices. */
  local(): AppSettings;
  /** Puts the server's choices on the device (its offline copy included). */
  apply(settings: AppSettings): void;
  readState(): AppSettingsSyncState;
  writeState(state: AppSettingsSyncState): void;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
}

/**
 * Where the viewer's choices live: `starting` until the server answers, `server` while it keeps
 * them, `device` when it keeps none (they stay on this device), `offline` when it could not be
 * reached (it is asked again, and changes made meanwhile are sent once it answers).
 */
export type AppSettingsSyncMode = 'starting' | 'server' | 'device' | 'offline';

/** Waits this long after the last change before saving, so several quick changes send one request. */
export const APP_SETTINGS_SAVE_DELAY_MS = 1000;
/** After a failed request it tries again after these waits, the last repeating. */
export const APP_SETTINGS_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;

/**
 * One viewer of one server. The server wins, the device uploads once, and older servers keep the
 * device's choices. A change sends only the fields it changed, so a device that has been open for a
 * while never sends its older values for fields another device changed since.
 */
export class AppSettingsSync {
  mode: AppSettingsSyncMode = 'starting';
  private timer: unknown;
  private retry: unknown;
  private failures = 0;
  private applying = false;
  private stopped = false;
  private sending = false;
  /** Counts the saves the server answered: a read that was out meanwhile may be older than them. */
  private saved = 0;
  /** The start under way: only one asks the server at a time. */
  private startUnderWay: Promise<void> | undefined;
  /** The device's choices as last accounted for: what a new change is measured against. */
  private shown: AppSettings;

  constructor(private readonly host: AppSettingsSyncHost) {
    this.shown = host.local();
  }

  /** Reads the server's copy and settles where the choices live. A second call joins the one under way. */
  start(): Promise<void> {
    this.startUnderWay ??= this.ask().finally(() => { this.startUnderWay = undefined; });
    return this.startUnderWay;
  }

  /** Vela came back to the foreground: another device may have changed something since. A change still
   * waiting here goes first, and its answer brings the server's copy along. */
  resume(): void {
    if (this.stopped || this.sending) return;
    this.clear('timer');
    this.clear('retry');
    if (this.mode === 'server' && !emptyPatch(this.host.readState().pending)) void this.send();
    else void this.start();
  }

  private async ask(): Promise<void> {
    const saved = this.saved;
    let reply: ServerAppSettings | null;
    try {
      reply = await this.host.fetch();
    } catch {
      if (this.stopped) return;
      this.mode = 'offline';
      this.later(() => void this.start());
      return;
    }
    if (this.stopped) return;
    if (!reply) {
      this.failures = 0;
      this.mode = 'device';
      return;
    }
    this.mode = 'server';
    // A save was answered, or is out, since this read began: its answer is the newer one.
    if (this.sending || saved !== this.saved) return;
    const state = this.host.readState();
    if (!reply.stored && !state.uploaded) {
      // This device's first sign-in to a server that keeps none yet: all its choices go up once.
      await this.send(true);
      return;
    }
    // The server's copy, with this device's unsent changes still on top until the server has them.
    // What it already has is not sent again: the answer to an earlier save may have been lost.
    const pending = remainingAppSettings(state.pending ?? {}, reply.settings);
    this.put(mergeAppSettings(reply.settings, pending));
    this.host.writeState({ uploaded: true, ...(emptyPatch(pending) ? {} : { pending }) });
    if (emptyPatch(pending)) this.failures = 0;
    else await this.send();
  }

  /** The viewer changed something on this device. */
  changed(): void {
    if (this.applying || this.stopped) return;
    const now = this.host.local();
    const change = appSettingsChanges(this.shown, now);
    this.shown = now;
    if (emptyPatch(change) || this.mode === 'device') return;
    const state = this.host.readState();
    this.host.writeState({ ...state, pending: mergeAppSettings(state.pending ?? {}, change) });
    if (this.mode === 'starting') return; // Sent once the server answers.
    this.clear('timer');
    this.timer = this.set(() => {
      this.timer = undefined;
      if (this.mode === 'offline') {
        // Someone is here: ask again now rather than at the next wait.
        this.clear('retry');
        void this.start();
      } else {
        void this.send();
      }
    }, APP_SETTINGS_SAVE_DELAY_MS);
  }

  /** The viewer or server changed. A waiting change is tried now; the host refuses it if another
   * viewer is already signed in, and it stays with this viewer for their next start. */
  stop(): void {
    const pending = this.timer !== undefined;
    this.clear('timer');
    this.clear('retry');
    if (pending && this.mode === 'server') void this.send();
    this.stopped = true;
  }

  private async send(firstUpload = false): Promise<void> {
    if (this.sending) return;
    const { pending } = this.host.readState();
    const sent = firstUpload ? mergeAppSettings(this.host.local(), pending ?? {}) : pending;
    if (emptyPatch(sent)) return;
    this.sending = true;
    let reply: ServerAppSettings | null;
    try {
      reply = await this.host.save(sent!, firstUpload);
    } catch {
      // Kept with this viewer; tried again after a wait, and at the next start in any case. The save
      // may have arrived and only its answer got lost, so the server is asked first.
      if (this.stopped) return;
      this.mode = 'offline';
      this.later(() => void this.start());
      return;
    } finally {
      this.sending = false;
    }
    this.failures = 0;
    this.saved += 1;
    if (!reply) {
      if (!this.stopped) this.mode = 'device';
      return;
    }
    // A change made while this one was on its way is still to be sent. A first upload may have been
    // answered with settings someone saved just before: those stand, except for what was changed here.
    const left = remainingAppSettings(this.host.readState().pending ?? {}, firstUpload ? reply.settings : sent!);
    this.host.writeState({ uploaded: true, ...(emptyPatch(left) ? {} : { pending: left }) });
    if (this.stopped) return;
    // The server's answer holds other devices' changes. Fields still waiting here keep this
    // device's value, so a choice is never replaced under the viewer's fingers.
    const next = mergeAppSettings(reply.settings, left);
    if (!sameAppSettings(next, this.host.local())) this.put(next);
    if (!emptyPatch(left)) {
      this.clear('timer');
      this.timer = this.set(() => { this.timer = undefined; void this.send(); }, APP_SETTINGS_SAVE_DELAY_MS);
    }
  }

  private put(settings: AppSettings): void {
    this.applying = true;
    try {
      this.host.apply(settings);
    } finally {
      this.applying = false;
    }
    this.shown = this.host.local();
  }

  private later(run: () => void): void {
    this.clear('retry');
    const wait = APP_SETTINGS_RETRY_MS[Math.min(this.failures, APP_SETTINGS_RETRY_MS.length - 1)]!;
    this.failures += 1;
    this.retry = this.set(() => { this.retry = undefined; run(); }, wait);
  }

  private set(run: () => void, ms: number): unknown {
    return (this.host.setTimer ?? ((r, t) => setTimeout(r, t)))(run, ms);
  }

  private clear(which: 'timer' | 'retry'): void {
    const timer = this[which];
    if (timer === undefined) return;
    (this.host.clearTimer ?? (t => clearTimeout(t as ReturnType<typeof setTimeout>)))(timer);
    this[which] = undefined;
  }
}
