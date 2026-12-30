// The player's settings follow the active viewer. The network in use is reported by the host,
// and the cap for that network is declared with every playback start.
import { DEFAULT_STREAMING, streamingLimit, streamingSettings, type StreamingSettings } from '../streaming';
import type { ServerAdapter } from '../adapter/index';
import { serverAppSettings, type AppSettingsPatch, type ServerAppSettings } from '../app-settings';
import type { Session } from './session';
import type { StateBox } from './state';
import type { VelaState } from './index';

/** The viewer's app settings kept by the server (Ether's /app-settings); null when this server keeps none.
 * Both throw when the device's login is not that viewer's. */
export interface AppSettingsStore {
  /** The server's raw reply; null when it keeps no app settings. */
  appSettings(viewerId: string): Promise<unknown>;
  /** Saves a change: only the fields it names. */
  saveAppSettings(viewerId: string, change: AppSettingsPatch, firstUpload: boolean): Promise<unknown>;
}
/** Whose app settings a request is for. */
export interface AppSettingsViewer { serverId: string; viewerId: string }
export function hasAppSettings(adapter: ServerAdapter): adapter is ServerAdapter & AppSettingsStore {
  return 'appSettings' in adapter && typeof (adapter as unknown as AppSettingsStore).appSettings === 'function';
}

/** Fit shows the whole picture (bars where the shapes differ); fill covers the screen, cropping. */
export type PictureFit = 'fit' | 'fill';

export const SKIP_MODES = ['button', 'automatic', 'off'] as const;
export const SEEK_STEP_SECONDS = [5, 10, 15, 30] as const;
export const UP_NEXT_SECONDS = [5, 10, 20, 30] as const;

export type SkipMode = typeof SKIP_MODES[number];
export type SeekStepSeconds = typeof SEEK_STEP_SECONDS[number];
export type UpNextSeconds = typeof UP_NEXT_SECONDS[number];

export interface PlaybackChoices {
  skipIntro: SkipMode;
  skipCredits: SkipMode;
  skipRecap: SkipMode;
  skipPreview: SkipMode;
  seekBack: SeekStepSeconds;
  seekForward: SeekStepSeconds;
  upNextSeconds: UpNextSeconds;
  showCastWhenPaused: boolean;
}

export const defaultPlaybackChoices: PlaybackChoices = {
  skipIntro: 'button', skipCredits: 'button', skipRecap: 'button', skipPreview: 'button', seekBack: 10, seekForward: 10, upNextSeconds: 10, showCastWhenPaused: true,
};

function choice<T>(options: readonly T[], value: unknown, fallback: T): T {
  return options.find(option => option === value) ?? fallback;
}

export interface EpisodeSpoilerSettings {
  hideEpisodeStills: boolean;
  hideEpisodeSummaries: boolean;
  hideEpisodeNames: boolean;
}

const defaultEpisodeSpoilers: EpisodeSpoilerSettings = {
  hideEpisodeStills: false, hideEpisodeSummaries: false, hideEpisodeNames: false,
};

export interface PlayerSettingsState extends PlaybackChoices {
  streaming: StreamingSettings;
  /** On a metered network (mobile data, a personal hotspot, Low Data Mode), as the device says. */
  metered: boolean;
  episodeSpoilers: EpisodeSpoilerSettings;
  picture: PictureFit;
  autoplayNext: boolean;
  trailerPreviews: boolean;
  /** The viewer set `trailerPreviews`. Before it was on by default, every saved setting stored its old
   * default beside it, so a stored `false` alone is no choice. */
  trailerPreviewsChosen: boolean;
  stillWatchingAfter: number;
}

export const initialPlayerSettings: PlayerSettingsState = { ...defaultPlaybackChoices, episodeSpoilers: defaultEpisodeSpoilers, streaming: DEFAULT_STREAMING, metered: false, picture: 'fit', autoplayNext: true, trailerPreviews: true, trailerPreviewsChosen: false, stillWatchingAfter: 3 };

/** Playback choices saved for the active viewer. */
export type StoredPlayerSettings = PlaybackChoices & Pick<PlayerSettingsState, 'streaming' | 'picture' | 'autoplayNext' | 'trailerPreviews' | 'trailerPreviewsChosen' | 'stillWatchingAfter' | 'episodeSpoilers'>;

/** Stored settings, read defensively: anything unknown is the default. */
export function storedPlayerSettings(value: unknown): StoredPlayerSettings {
  const stored = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const spoilers = stored.episodeSpoilers && typeof stored.episodeSpoilers === 'object'
    ? stored.episodeSpoilers as Record<string, unknown> : {};
  return {
    episodeSpoilers: {
      hideEpisodeStills: spoilers.hideEpisodeStills === true,
      hideEpisodeSummaries: spoilers.hideEpisodeSummaries === true,
      hideEpisodeNames: spoilers.hideEpisodeNames === true,
    },
    skipIntro: choice(SKIP_MODES, stored.skipIntro, defaultPlaybackChoices.skipIntro),
    skipCredits: choice(SKIP_MODES, stored.skipCredits, defaultPlaybackChoices.skipCredits),
    skipRecap: choice(SKIP_MODES, stored.skipRecap, defaultPlaybackChoices.skipRecap),
    skipPreview: choice(SKIP_MODES, stored.skipPreview, defaultPlaybackChoices.skipPreview),
    seekBack: choice(SEEK_STEP_SECONDS, stored.seekBack, defaultPlaybackChoices.seekBack),
    seekForward: choice(SEEK_STEP_SECONDS, stored.seekForward, defaultPlaybackChoices.seekForward),
    upNextSeconds: choice(UP_NEXT_SECONDS, stored.upNextSeconds, defaultPlaybackChoices.upNextSeconds),
    showCastWhenPaused: stored.showCastWhenPaused !== false,
    streaming: streamingSettings(stored.streaming),
    picture: stored.picture === 'fill' ? 'fill' : 'fit',
    autoplayNext: stored.autoplayNext !== false,
    trailerPreviews: stored.trailerPreviewsChosen !== true || stored.trailerPreviews !== false,
    trailerPreviewsChosen: stored.trailerPreviewsChosen === true,
    stillWatchingAfter: stored.stillWatchingAfter === 0 || stored.stillWatchingAfter === 5
      ? stored.stillWatchingAfter : 3,
  };
}

export class PlayerSettings {
  constructor(private readonly box: StateBox<VelaState>, private readonly session: Session) {}

  private get state(): PlayerSettingsState { return this.box.get().playerSettings; }

  /** Load the active viewer's stored choices. */
  load(stored: unknown): void {
    this.patch(storedPlayerSettings(stored));
  }

  setStreaming(next: Partial<StreamingSettings>): void {
    this.patch({ streaming: streamingSettings({ ...this.state.streaming, ...next }) });
  }

  /** The device moved between networks: the next start declares the cap for this one. */
  setMetered(metered: boolean): void {
    if (metered !== this.state.metered) this.patch({ metered });
  }

  setPicture(picture: PictureFit): void {
    if (picture !== this.state.picture) this.patch({ picture });
  }

  setAutoplayNext(autoplayNext: boolean): void {
    this.patch({ autoplayNext });
  }

  setTrailerPreviews(trailerPreviews: boolean): void {
    this.box.update('playerSettings', settings => ({ ...settings, trailerPreviews, trailerPreviewsChosen: true }));
  }

  setStillWatchingAfter(stillWatchingAfter: 0 | 3 | 5): void {
    this.patch({ stillWatchingAfter });
  }

  setPlaybackChoice<K extends keyof PlaybackChoices>(key: K, value: PlaybackChoices[K]): void {
    this.box.update('playerSettings', settings => ({ ...settings, [key]: value }));
  }

  setEpisodeSpoiler(key: keyof EpisodeSpoilerSettings, value: boolean): void {
    this.box.update('playerSettings', settings => ({
      ...settings, episodeSpoilers: { ...settings.episodeSpoilers, [key]: value },
    }));
  }

  /** The viewer's app settings on the server; null when it keeps none (an older Ether, Plex, Jellyfin). */
  async serverAppSettings(viewer: AppSettingsViewer): Promise<ServerAppSettings | null> {
    const adapter = await this.adapterOf(viewer);
    if (!hasAppSettings(adapter)) return null;
    const reply = await adapter.appSettings(viewer.viewerId);
    return reply === null ? null : serverAppSettings(reply);
  }

  /** Saves a change to the viewer's app settings on the server; null when it keeps none. */
  async saveServerAppSettings(viewer: AppSettingsViewer, change: AppSettingsPatch, firstUpload: boolean): Promise<ServerAppSettings | null> {
    const adapter = await this.adapterOf(viewer);
    if (!hasAppSettings(adapter)) return null;
    const reply = await adapter.saveAppSettings(viewer.viewerId, change, firstUpload);
    return reply === null ? null : serverAppSettings(reply);
  }

  /** The adapter of the viewer's server, while it is the selected one. */
  private async adapterOf(viewer: AppSettingsViewer): Promise<ServerAdapter> {
    const connection = await this.session.ready();
    if (connection.record.id !== viewer.serverId) throw new Error('Another server is selected.');
    return connection.adapter;
  }

  private patch(change: Partial<PlayerSettingsState>): void {
    this.box.update('playerSettings', settings => ({ ...settings, ...change }));
    const { streaming, metered } = this.state;
    this.session.setStreamingLimit(streamingLimit(streaming, metered));
  }
}
