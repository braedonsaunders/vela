import type { TvHostFacts } from '@vela/skin/src/tv-focus';

/** Facts supplied before the shared bundle starts in an installed web app. */
export interface WebAppHost {
  name: string;
  /** Opt out of the canvas guide on a host with an incompatible compositor. */
  guideCanvas?: boolean;
  pointer: boolean;
  tv: TvHostFacts;
  externalAuthPopup: boolean;
  nativeVideoCodecs: readonly string[];
  /** Channels the system player takes and mixes for its own output, when the page's AudioContext does not describe it. */
  mediaAudioChannels?: number;
  exit(): void;
}

export function webAppHost(): WebAppHost | undefined {
  return (globalThis as { __VELA_WEB_APP_HOST__?: WebAppHost }).__VELA_WEB_APP_HOST__;
}
