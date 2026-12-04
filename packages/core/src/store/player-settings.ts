// The player's settings follow the active viewer. The network in use is reported by the host,
// and the cap for that network is declared with every playback start.
import { DEFAULT_STREAMING, streamingLimit, streamingSettings, type StreamingSettings } from '../streaming';
import type { Session } from './session';
import type { StateBox } from './state';
import type { VelaState } from './index';

/** Fit shows the whole picture (bars where the shapes differ); fill covers the screen, cropping. */
export type PictureFit = 'fit' | 'fill';

export interface PlayerSettingsState {
  streaming: StreamingSettings;
  /** On a metered network (mobile data, a personal hotspot, Low Data Mode), as the device says. */
  metered: boolean;
  picture: PictureFit;
  autoplayNext: boolean;
  trailerPreviews: boolean;
  stillWatchingAfter: number;
}

export const initialPlayerSettings: PlayerSettingsState = { streaming: DEFAULT_STREAMING, metered: false, picture: 'fit', autoplayNext: true, trailerPreviews: false, stillWatchingAfter: 3 };

/** Playback choices saved for the active viewer. */
export type StoredPlayerSettings = Pick<PlayerSettingsState, 'streaming' | 'picture' | 'autoplayNext' | 'trailerPreviews' | 'stillWatchingAfter'>;

/** Stored settings, read defensively: anything unknown is the default. */
export function storedPlayerSettings(value: unknown): StoredPlayerSettings {
  const stored = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    streaming: streamingSettings(stored.streaming),
    picture: stored.picture === 'fill' ? 'fill' : 'fit',
    autoplayNext: stored.autoplayNext !== false,
    trailerPreviews: stored.trailerPreviews === true,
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
    this.box.update('playerSettings', settings => ({ ...settings, trailerPreviews }));
  }

  setStillWatchingAfter(stillWatchingAfter: 0 | 3 | 5): void {
    this.patch({ stillWatchingAfter });
  }

  private patch(change: Partial<PlayerSettingsState>): void {
    this.box.update('playerSettings', settings => ({ ...settings, ...change }));
    const { streaming, metered } = this.state;
    this.session.setStreamingLimit(streamingLimit(streaming, metered));
  }
}
