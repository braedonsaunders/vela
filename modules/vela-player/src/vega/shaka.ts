import type { VideoPlayer } from '@amazon-devices/react-native-w3cmedia';
import { originalLostResponse } from '../../web/engine/original-lost';
import { askWithinBitrateLimit, type MediaCapabilitiesHost } from './decoding-query';
import { mediaRequest } from './media-access';
import type { Variant } from './timeline';

export interface AdaptivePlayer {
  attach(video: VideoPlayer): Promise<void>;
  load(url: string, startTime: number | null, mime: string): Promise<void>;
  destroy(): Promise<void>;
  configure(settings: object): boolean;
  getVariantTracks(): Variant[];
  selectVariantTrack(track: Variant, clearBuffer: boolean, safeMargin: number): void;
  seekRange(): { start: number; end: number };
  isLive?(): boolean;
  getStats(): { estimatedBandwidth: number };
  addEventListener(event: string, listener: (event: { detail?: ShakaError }) => void): void;
}

export interface ShakaError {
  code?: number;
  category?: number;
  severity?: number;
  data?: unknown[];
}

export interface AdaptiveLiveOptions {
  lowDelay?: boolean;
  targetLatencySeconds?: number;
}

type SchemeRequest = { method: string; headers: Record<string, string> };
// Shaka passes the filtered request object to the scheme plugin, including on retries.
const requestOwners = new WeakMap<SchemeRequest, { lost: boolean; refresh: () => void }>();

export function originalLostRequestFilter(refresh: () => void) {
  const owner = { lost: false, refresh };
  return (_type: number, request: SchemeRequest) => { requestOwners.set(request, owner); };
}

export function installMediaSchemes(shaka: any) {
  const { Error: MediaError, AbortableOperation } = shaka.util;
  const { NetworkingEngine } = shaka.net;
  const request = (uri: string, options: SchemeRequest, type: number,
    progress: (elapsed: number, bytes: number, remaining: number) => void) => {
    const abort = new AbortController();
    const began = Date.now();
    const owner = requestOwners.get(options);
    const aborted = () => new MediaError(MediaError.Severity.CRITICAL, MediaError.Category.NETWORK,
      MediaError.Code.OPERATION_ABORTED);
    const promise = (async () => {
      try {
        if (owner?.lost) throw aborted();
        const response = await mediaRequest(uri, { method: options.method, headers: options.headers, signal: abort.signal });
        if (abort.signal.aborted || owner?.lost) throw aborted();
        if (originalLostResponse(response) && owner) {
          owner.lost = true;
          owner.refresh();
          throw aborted();
        }
        if (!response.ok) {
          throw new MediaError(MediaError.Severity.RECOVERABLE, MediaError.Category.NETWORK,
            MediaError.Code.BAD_HTTP_STATUS, '', response.status);
        }
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => { headers[key] = value; });
        const data = await response.arrayBuffer();
        if (abort.signal.aborted || owner?.lost) throw aborted();
        if (type === NetworkingEngine.RequestType.SEGMENT && data.byteLength) {
          progress(Math.max(1, Date.now() - began), data.byteLength, 0);
        }
        return { uri, originalUri: uri, data, headers, status: response.status };
      } catch (error) {
        if (error instanceof MediaError) throw error;
        throw new MediaError(MediaError.Severity.RECOVERABLE, MediaError.Category.NETWORK,
          abort.signal.aborted ? MediaError.Code.OPERATION_ABORTED : MediaError.Code.HTTP_ERROR);
      }
    })();
    // RN's fetch does not expose a streaming body. Report transfer after each
    // complete media response so the ABR estimator still gets segment samples.
    return new AbortableOperation(promise, () => { abort.abort(); return Promise.resolve(); });
  };
  NetworkingEngine.unregisterScheme('http');
  NetworkingEngine.unregisterScheme('https');
  NetworkingEngine.registerScheme('http', request, NetworkingEngine.PluginPriority.APPLICATION, true);
  NetworkingEngine.registerScheme('https', request, NetworkingEngine.PluginPriority.APPLICATION, true);
}

let runtime: any;

function shakaRuntime() {
  if (runtime) return runtime;
  // Metro resolves this to the Amazon-patched build in the Vega host only.
  const shaka = require('@vela/vega-shaka').default;
  installMediaSchemes(shaka);
  const { mediaCapabilities } = (globalThis as { navigator?: { mediaCapabilities?: MediaCapabilitiesHost } }).navigator ?? {};
  if (mediaCapabilities) askWithinBitrateLimit(mediaCapabilities);
  shaka.media.ClosedCaptionParser.unregisterParser('video/mp4');
  shaka.media.ClosedCaptionParser.unregisterParser('video/mp2t');
  runtime = shaka;
  return shaka;
}

export function adaptivePlayer(
  video: VideoPlayer,
  onOriginalLost: () => void,
  audio?: { language: string; name: string },
  live?: AdaptiveLiveOptions,
): AdaptivePlayer {
  // The SDK sample's document shim supplies a video for Shaka's type probes.
  (globalThis as typeof globalThis & { gmedia?: VideoPlayer }).gmedia = video;
  const shaka = shakaRuntime();
  const player = new shaka.Player();
  player.getNetworkingEngine().registerRequestFilter(originalLostRequestFilter(onOriginalLost));
  const retryParameters = { maxAttempts: 3, baseDelay: 350, timeout: 15_000 };
  const liveDelay = live?.targetLatencySeconds ?? (live?.lowDelay ? 4 : undefined);
  player.configure({
    preferredAudioLanguage: audio?.language ?? '',
    preferredAudioLabel: audio?.name ?? '',
    abr: { enabled: true, restrictions: { maxWidth: 1920, maxHeight: 1080 } },
    restrictions: { maxWidth: 1920, maxHeight: 1080 },
    streaming: {
      bufferingGoal: live?.lowDelay ? 12 : 24,
      rebufferingGoal: live?.lowDelay ? 2 : 4,
      bufferBehind: 20,
      lowLatencyMode: Boolean(live?.lowDelay),
      retryParameters,
    },
    manifest: {
      retryParameters,
      ...(liveDelay !== undefined ? { defaultPresentationDelay: liveDelay } : {}),
      hls: { disableClosedCaptionsDetection: true, useSafariBehaviorForLive: false },
    },
  });
  return player;
}

export function releaseProbeVideo(video: VideoPlayer) {
  const host = globalThis as typeof globalThis & { gmedia?: VideoPlayer };
  if (host.gmedia === video) delete host.gmedia;
}
