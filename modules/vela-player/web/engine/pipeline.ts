import { AdaptiveWarmGate, adaptiveVod, canChangeRungHeight, encoderPacedResponse, mayAbandonOpeningLoad, openingTranscodeQueueFull, queuedRepairRetainMs, shouldRetreatFromEncoderUpgrade } from '@vela/core';
import { AudioBuffer } from './audio';
import type { AudioRendition } from '@vela/protocol/types';
import { PlaybackFault, mutation, appendBuffer } from './buffer';
export { PlaybackFault } from './buffer';
import { AdaptiveBitrate, BandwidthEstimator, SegmentBodyTransfer } from './abr';
import {
  alignLivePlaylist, defaultHlsVariant, hlsDolbyVision, nextPartCursor, parsePlaylist, partPlaylistURL, playlistChanged, playlistWindowStart,
  shiftPlaylist, hlsCaptions, type HlsCaption, type LivePart, type Playlist,
} from './hls';
import { cancelled, delay } from './session';
import { codecKnown, type LiveSnapshot, type Rendition } from './model';
import { livePlaylistReloadDelayMs } from './core/source/reload';
import { TINY_GAP_SECONDS, finiteTailTarget, gapJump, liveSeekLanding, playableBufferAhead, startupPosition, timeRanges } from './gap-jump';
import { fragmentCaptions, fragmentStart, initFacts, mp4DolbyVision, type InitFacts, type TimedCaptionPairs } from './init-codecs';
import { originalLostResponse } from './original-lost';
import type { MediaFetch } from './media-auth';
import { MediaHttpError, transientMediaHttpStatus } from './read-retry';

/** The rendition id of a source's own media playlist, when its plan offers no quality ladder. */
export const STREAM_RENDITION = 'stream';

interface CaptionInput {
  declare(tracks: HlsCaption[]): void;
  discontinuity(time: number): void;
  samples(samples: TimedCaptionPairs[]): void;
}

type MediaSourceClass = typeof MediaSource;
export function mediaSourceClass(): MediaSourceClass | undefined {
  return (
    (globalThis as typeof globalThis & { ManagedMediaSource?: MediaSourceClass }).ManagedMediaSource ??
    globalThis.MediaSource
  );
}
export function bufferAhead(video: HTMLVideoElement) {
  for (let i = 0; i < video.buffered.length; i++)
    if (video.currentTime >= video.buffered.start(i) - 0.05 && video.currentTime < video.buffered.end(i))
      return video.buffered.end(i) - video.currentTime;
  return 0;
}
/** Single producer serializes append/remove. No append can outlive its source. */
export class SegmentPipeline {
  readonly bandwidth = new BandwidthEstimator();
  private live = false;
  readonly abr = new AdaptiveBitrate();
  private ladder: Rendition[] = [];
  /** The default stream when the plan offers no ladder. Its codecs come from its init. */
  private stream?: Rendition;
  private timescales = new Map<number, number>();
  private captionVideo?: InitFacts['captionVideo'];
  updateRenditions(ladder: Rendition[]) {
    this.ladder = !ladder.length && this.stream ? [this.stream] : [...ladder];
  }
  private playable() {
    const MS = mediaSourceClass();
    return this.ladder.filter((r) => codecKnown(r) && MS?.isTypeSupported(r.mime));
  }
  get qualityIds() {
    return this.playable()
      .filter((r) => r !== this.stream)
      .filter(
        (r) =>
          !this.current || (r.mime === this.current.mime && r.audioGroupId === this.current.audioGroupId),
      )
      .map((r) => r.id);
  }
  private async verified(expected: Rendition, signal: AbortSignal) {
    const started = performance.now(),
      deadline = started + 2000;
    let refreshed = false;
    for (;;) {
      cancelled(signal);
      const rendition = this.ladder.find((r) => r.id === expected.id && r.url === expected.url);
      if (!rendition) throw new PlaybackFault('Prepared rendition identity changed', 'source');
      if (codecKnown(rendition)) {
        if (!mediaSourceClass()?.isTypeSupported(rendition.mime))
          throw new PlaybackFault('Prepared codec is not supported by this browser', 'source');
        return rendition;
      }
      if (performance.now() >= deadline)
        throw new PlaybackFault('Codec verification did not arrive after initialization', 'source');
      if (!refreshed && performance.now() - started >= 500) {
        refreshed = true;
        this.refreshPlan();
      }
      await delay(100, signal);
    }
  }
  current?: Rendition;
  lastAbrChoice?: Rendition;
  lastAppended?: { sequence: number; rendition: string; start: number; timestampOffset: number };
  private streamDolbyVision?: ReturnType<typeof hlsDolbyVision>;
  private initDolbyVision?: ReturnType<typeof mp4DolbyVision>;
  get dolbyVision() { return this.initDolbyVision ?? this.streamDolbyVision; }
  audioRenditions: AudioRendition[] = [];
  initialAudioTrackId: string | null = null;
  private audio?: AudioBuffer;
  get audioTrackId() {
    return this.audio?.trackId ?? null;
  }
  get pendingAudioTrackId() {
    return this.audio?.pendingTrackId ?? null;
  }
  get audioTracks() {
    return this.current?.audioGroupId ? (this.audio?.available(this.current.audioGroupId) ?? []) : [];
  }
  selectAudio(trackId: string) {
    return this.audio ? this.audio.select(trackId) : Promise.reject(new Error('No alternate audio buffer'));
  }
  liveTargetSeconds = 12;
  lowDelay = false;
  partHoldBack: number | null = null;
  startLiveAtEdge = true;
  startupPositionPending = false;
  initialPositionPlaced = false;
  private pendingSeek: { position: number; positioned?: () => void } | null = null;

  seekPublished(position: number, positioned?: () => void): boolean {
    if (this.publishedStart === null || this.publishedEdge === null || !Number.isFinite(position)
      || position < this.publishedStart || position >= this.publishedEdge) return false;
    this.pendingSeek = { position, positioned };
    if (!liveSeekLanding(position, timeRanges(this.video.buffered))) this.request?.abort();
    return true;
  }

  seekLive(position: number): boolean {
    return this.seekPublished(position);
  }
  livePlaybackRate = 1;
  expensiveSwitches = false;
  adaptiveVod = false;
  openingBudget = 0;
  private warmGate = new AdaptiveWarmGate();
  warmRung?: { variant: number; attempt: number };
  resolveWarm(variant: number, attempt: number, admitted: boolean) {
    this.warmGate.resolve(variant, attempt, admitted);
  }
  onWarmRung?: () => void;
  initialRenditionId?: string;
  timelineOriginSeconds = 0;
  liveWindowStart: number | null = null;
  maxLiveDrift = 45;
  publishedEdge: number | null = null;
  publishedStart: number | null = null;
  retrying = false;
  networkRetries = 0;
  nominalSegmentSeconds = 2;
  private publicationPending = false;
  private upstreamGap = false;
  private segmentStarted: number | null = null;
  private segmentDuration = 0;
  get delivery(): LiveSnapshot['delivery'] {
    if (this.upstreamGap) return 'upstream-gap';
    if (
      this.segmentStarted !== null &&
      (this.retrying || performance.now() - this.segmentStarted > Math.max(1000, this.segmentDuration * 1000))
    )
      return 'segment-delayed';
    // Waiting on the playlist is how live plays at the edge; it is news only once playback starves
    // (as the packet runtime reports it: while buffering).
    if (this.publicationPending && this.video.readyState < 3) return 'waiting-for-publication';
    return this.publishedEdge === null ? 'unknown' : 'available';
  }
  private published(list: Playlist, useParts = false) {
    this.nominalSegmentSeconds = list.targetDuration;
    this.publishedStart = list.segments[0]?.start ?? null;
    const last = (useParts ? list.lowLatency?.parts.at(-1) : undefined) ?? list.segments.at(-1);
    this.publishedEdge = last ? last.start + last.duration : null;
  }
  private streamingAllowed = true;
  private request?: AbortController;
  private detachStreaming?: () => void;
  private media?: MediaSource;
  private objectUrl?: string;
  private buffer?: SourceBuffer;
  private dropPrevious = { dropped: 0, total: 0 };
  private dropRatio = 0;
  /** Media bytes this pipeline has received, as they arrive (Snapshot.loadProgress). */
  receivedBytes = 0;
  private nextProbeAt = 0;
  private probeCount = 0;
  private readonly originalLifetime = new AbortController();
  constructor(
    private video: HTMLVideoElement,
    private onRendition: (r: Rendition) => void,
    private refreshPlan: () => void,
    private readonly fetcher: MediaFetch = (...args) => fetch(...args),
    private readonly captions?: CaptionInput,
    private readonly onOriginalLost?: () => void,
  ) {}
  dispose() {
    this.originalLifetime.abort();
    this.audio?.dispose();
    this.audio = undefined;
    this.detachStreaming?.();
    this.detachStreaming = undefined;
    this.request?.abort();
    this.request = undefined;
    if (this.buffer?.updating) {
      try {
        this.buffer.abort();
      } catch {}
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.buffer = undefined;
    this.media = undefined;
    this.objectUrl = undefined;
  }
  private async fetchBytes(
    url: string,
    signal: AbortSignal,
    segmentProgress?: (bytes: number, elapsed: number) => void,
    timeoutMs = 12000,
    segmentHeaders?: (elapsedMs: number, paced: boolean) => void,
    rendition?: string,
    onHeaders?: (headers: Headers) => void,
  ): Promise<ArrayBuffer> {
    signal = AbortSignal.any([signal, this.originalLifetime.signal]);
    cancelled(signal);
    const started = performance.now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await this.fetcher(url, {
      signal: AbortSignal.any([signal, timeout]),
      credentials: 'same-origin',
    });
    const headersMs = performance.now() - started;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (originalLostResponse(response)) {
        cancelled(signal);
        this.originalLifetime.abort();
        this.onOriginalLost?.();
        cancelled(signal);
      }
      if (transientMediaHttpStatus(response.status)) throw MediaHttpError.from(response);
      throw new PlaybackFault(`Media HTTP ${response.status}`, 'network', response.status === 404);
    }
    onHeaders?.(response.headers);
    const chunks: Uint8Array[] = [];
    const body = !this.live && segmentProgress ? new SegmentBodyTransfer() : undefined;
    let size = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          this.receivedBytes += value.byteLength;
          if (size > 64 * 1024 * 1024) throw new PlaybackFault('Segment exceeds 64 MiB budget', 'source');
          chunks.push(value);
          const now = performance.now();
          body?.read(value.byteLength, now);
          segmentProgress?.(size, now - started);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        cancelled(signal);
        timeout.throwIfAborted();
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
    cancelled(signal);
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    if (!this.live && !body) return bytes.buffer;
    // ResourceTiming transferSize=0 is a cache hit only when timing is exposed.
    const timing = performance.getEntriesByName(response.url).at(-1) as PerformanceResourceTiming | undefined;
    const noStore = /(?:^|,)\s*no-store\b/i.test(response.headers.get('Cache-Control') ?? '');
    const sameOrigin = new URL(response.url, document.baseURI).origin === location.origin;
    // Cross-origin zero transferSize can be privacy redaction, especially in Firefox.
    const cached =
      response.headers.get('X-Cache')?.toLowerCase() === 'hit' ||
      (!noStore && sameOrigin && !!(timing && timing.transferSize === 0 && timing.decodedBodySize > 0));
    const elapsedMs = performance.now() - started;
    if (body) {
      const paced = encoderPacedResponse(response.headers.get('X-Ether-Paced'), response.headers.get('Accept-Ranges'),
        response.headers.get('Content-Length'));
      this.bandwidth.sampleSegment(body, elapsedMs, cached, performance.now(), { rendition, paced });
      // Explicit throttling says nothing about encoder speed. Preserve the
      // legacy keepalive timing heuristic only for servers without the marker.
      if (!cached && response.headers.get('X-Ether-Paced') !== '1') segmentHeaders?.(headersMs, paced);
      if (this.adaptiveVod && rendition && paced && !cached && !this.abr.manual &&
        response.headers.get('X-Ether-Paced') === '1' && performance.now() >= this.nextProbeAt &&
        this.ladder.some(r => r.bandwidth > (this.current?.bandwidth ?? Infinity)) &&
        this.bandwidth.vod(performance.now()).usefulBodies < 2) {
        // Bound probe traffic on a long, permanently paced stream. A short
        // burst covers the sustained window, then give normal transfers priority.
        const rest = ++this.probeCount === 3;
        if (rest) this.probeCount = 0;
        this.nextProbeAt = performance.now() + (rest ? adaptiveVod.smoothPlaybackMs : adaptiveVod.upgradeDownloadMs / 2);
        void probeCompletedSegment(this.fetcher, url, signal, this.bandwidth);
      }
    }
    else this.bandwidth.sample(size, elapsedMs, cached);
    return bytes.buffer;
  }
  private async bytes(url: string, signal: AbortSignal, segmentProgress?: (bytes: number, elapsed: number) => void,
    segmentHeaders?: (elapsedMs: number, paced: boolean) => void, rendition?: string,
    onHeaders?: (headers: Headers) => void) {
    const deadline = performance.now() + 12000;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.fetchBytes(url, signal, segmentProgress, undefined, segmentHeaders, rendition, onHeaders);
        } catch (error) {
          cancelled(signal);
          const retryable = error instanceof TypeError ||
            (error instanceof DOMException && error.name === 'TimeoutError') ||
            (error instanceof PlaybackFault && error.retryable);
          if (!retryable || attempt >= 2 || performance.now() >= deadline) throw error;
          this.retrying = true;
          this.networkRetries++;
          await delay(300 * 2 ** attempt, signal);
        }
      }
    } finally {
      this.retrying = false;
    }
  }
  private async playlist(
    rendition: Rendition,
    signal: AbortSignal,
    cursor?: { sequence: number; index: number },
    onHeaders?: (headers: Headers) => void,
  ): Promise<Playlist> {
    const url = new URL(rendition.url, this.video.ownerDocument?.baseURI).href;
    const request = cursor ? partPlaylistURL(url, cursor.sequence, cursor.index) : url;
    const bytes = await this.bytes(request, signal, undefined, undefined, undefined, onHeaders);
    return parsePlaylist(new TextDecoder().decode(bytes), url);
  }
  private append(bytes: ArrayBuffer, signal: AbortSignal) {
    return appendBuffer(this.buffer!, bytes, this.video, signal);
  }
  private readCaptionInit(bytes: ArrayBuffer, known?: InitFacts | null) {
    if (!this.captions) return;
    try {
      this.captionVideo = (known === undefined ? initFacts(bytes) : known)?.captionVideo;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      this.captionVideo = undefined;
    }
  }
  private readCaptionSamples(bytes: ArrayBuffer, start: number, discontinuity: boolean) {
    if (!this.captions || !this.captionVideo) return;
    const offset = this.buffer?.timestampOffset ?? 0;
    const samples = fragmentCaptions(bytes, this.captionVideo, offset);
    if (discontinuity)
      this.captions.discontinuity((fragmentStart(bytes, this.timescales) ?? start - offset) + offset);
    this.captions.samples(samples);
  }
  /** The MIME type of a stream init, which MSE must take; the init's timescales are kept for its fragments. */
  private streamMime(bytes: ArrayBuffer, commit = true) {
    const facts = initFacts(bytes);
    if (!facts) throw new PlaybackFault('Stream initialization codecs are unreadable', 'source');
    if (!mediaSourceClass()?.isTypeSupported(facts.mime))
      throw new PlaybackFault(`Stream codecs are not supported by this browser (${facts.mime})`, 'source');
    if (commit) this.timescales = facts.timescales;
    return facts.mime;
  }
  private updateStreamInit(rendition: Rendition, bytes: ArrayBuffer): Rendition {
    const mime = this.streamMime(bytes);
    if (mime === rendition.mime) return rendition;
    if (typeof this.buffer?.changeType !== 'function')
      throw new PlaybackFault('Stream codecs changed and this browser cannot switch them', 'source');
    this.buffer.changeType(mime);
    const next = { ...rendition, mime };
    this.current = this.stream = next;
    this.ladder = [next];
    this.onRendition(next);
    return next;
  }
  /** `streamUrl`: the source manifest, played as the only rendition when `ladder` is empty. */
  async run(ladder: Rendition[], position: number, live: boolean, signal: AbortSignal, streamUrl?: string, positioned?: () => void) {
    signal = AbortSignal.any([signal, this.originalLifetime.signal]);
    cancelled(signal);
    this.live = live;
    const MS = mediaSourceClass();
    if (!MS) throw new PlaybackFault('MediaSource unavailable', 'source');
    // WebKit can cross a small leading gap by starting playback at zero.
    // Forcing a seek during preroll can stall its media pipeline.
    const browserStartsAtZero = !live && position === 0 && this.startupPositionPending;
    if (!ladder.length && streamUrl) {
      this.stream = { id: STREAM_RENDITION, url: streamUrl, bandwidth: 0, mime: 'video/mp4', codecStatus: 'pending' };
      ladder = [this.stream];
    }
    this.updateRenditions(ladder);
    const candidates = ladder.filter((r) => !codecKnown(r) || MS.isTypeSupported(r.mime));
    if (!candidates.length) throw new PlaybackFault('No supported segmented codec', 'source');
    const media = (this.media = new MS());
    this.streamingAllowed =
      !('streaming' in media) || !!(media as MediaSource & { streaming: boolean }).streaming;
    const start = () => {
      this.streamingAllowed = true;
    };
    const stop = () => {
      this.streamingAllowed = false;
      this.request?.abort(new DOMException('Browser paused managed media loading', 'AbortError'));
    };
    media.addEventListener('startstreaming', start);
    media.addEventListener('endstreaming', stop);
    this.detachStreaming = () => {
      media.removeEventListener('startstreaming', start);
      media.removeEventListener('endstreaming', stop);
    };
    // ManagedMediaSource requires disabling remote playback before attachment.
    this.video.disableRemotePlayback = true;
    this.objectUrl = URL.createObjectURL(media);
    this.video.src = this.objectUrl;
    await new Promise<void>((resolve, reject) => {
      const clean = () => {
        media.removeEventListener('sourceopen', open);
        signal.removeEventListener('abort', abort);
      };
      const open = () => {
        clean();
        resolve();
      };
      const abort = () => {
        clean();
        reject(new DOMException('Aborted', 'AbortError'));
      };
      media.addEventListener('sourceopen', open, { once: true });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    cancelled(signal);
    const vod = this.adaptiveVod && !live && candidates.length > 1;
    if (vod) {
      const reset = () => this.abr.decoder.reset();
      const page = this.video.ownerDocument;
      page.addEventListener('visibilitychange', reset, { signal });
      for (const event of ['seeking', 'seeked', 'pause', 'waiting', 'ratechange', 'resize']) {
        this.video.addEventListener(event, reset, { signal });
      }
      this.video.addEventListener('timeupdate', () => {
        this.abr.decoder.observe(this.video, page.visibilityState === 'visible', performance.now());
      }, { signal });
    }
    let rendition = (vod ? this.abr.openVod(candidates, this.openingBudget, this.initialRenditionId) : undefined) ?? candidates.find((r) => r.id === this.initialRenditionId) ?? candidates[0];
    if (vod) this.lastAbrChoice = rendition;
    this.abr.expensive = this.expensiveSwitches;
    const shifted = !live && this.timelineOriginSeconds > 0;
    let startupBuffered = false;
    let list: Playlist;
    let playlistHeaders: Headers | undefined;
    let listAskedAt = performance.now();
    const onHeaders = live ? (headers: Headers) => { playlistHeaders = headers; } : undefined;
    if (rendition === this.stream) {
      const base = new URL(rendition.url, this.video.ownerDocument?.baseURI).href;
      const bytes = await this.bytes(base, signal, undefined, undefined, undefined, onHeaders);
      const text = new TextDecoder().decode(bytes);
      const variant = defaultHlsVariant(text, base);
      if (variant) {
        const declaration = text.split(/\r?\n/).find(line => line.trimStart().startsWith('#EXT-X-STREAM-INF:'));
        this.streamDolbyVision = declaration ? hlsDolbyVision(declaration) : undefined;
        this.captions?.declare(hlsCaptions(text, base, variant));
        // Stay on the default variant when the server owns quality selection.
        rendition = this.stream = { ...rendition, url: variant };
        this.ladder = [rendition];
        playlistHeaders = undefined;
        list = await this.playlist(rendition, signal, undefined, onHeaders);
      } else {
        list = parsePlaylist(text, base);
      }
    } else {
      if (this.captions && streamUrl && rendition.url !== streamUrl) {
        void this.bytes(streamUrl, signal).then(bytes => {
          if (!signal.aborted) {
            const base = new URL(streamUrl, this.video.ownerDocument?.baseURI).href;
            this.captions?.declare(hlsCaptions(new TextDecoder().decode(bytes), base, rendition.url));
          }
        }).catch(() => {});
      }
      list = await this.playlist(rendition, signal, undefined, onHeaders);
    }
    if (shifted)
      list.segments.forEach((s) => {
        s.start += this.timelineOriginSeconds;
      });
    const useParts = live && this.lowDelay && rendition === this.stream && !!list.lowLatency &&
      list.lowLatency.parts.some(part => part.independent && !part.gap);
    if (live) {
      // The plan may still point at the previous first segment of a sliding window.
      if (playlistHeaders)
        this.liveWindowStart = playlistWindowStart(list, playlistHeaders) ?? this.liveWindowStart;
      shiftPlaylist(list, this.liveWindowStart ?? 0);
    }
    this.published(list, useParts);
    // Lazy encoders do not know their RFC6381 tokens until this exact init exists.
    // Starting one selected init is preparation, never speculative ABR probing.
    let preparedInit: { url: string; bytes: ArrayBuffer } | undefined;
    if (!codecKnown(rendition)) {
      const url = list.segments.find((s) => s.start + s.duration > position)?.init ?? list.segments[0].init;
      preparedInit = { url, bytes: await this.fetchBytes(url, signal, undefined, 50000) };
      if (rendition === this.stream) {
        rendition = this.stream = { ...rendition, mime: this.streamMime(preparedInit.bytes), codecStatus: 'verified' };
        this.ladder = [rendition];
      } else rendition = await this.verified(rendition, signal);
    }
    this.current = rendition;
    this.onRendition(rendition);
    this.buffer = media.addSourceBuffer(rendition.mime);
    if (useParts) {
      await this.runParts(rendition, list, preparedInit, this.startLiveAtEdge ? undefined : position, signal, positioned);
      return;
    }
    if (rendition.audioGroupId) {
      this.audio = new AudioBuffer(
        media,
        this.video,
        this.audioRenditions,
        (url, signal) => this.bytes(url, signal),
        (mime) => MS.isTypeSupported(mime),
        shifted,
      );
      await this.audio.start(rendition.audioGroupId, this.initialAudioTrackId, list, signal);
    }
    if (!live && list.ended) {
      const last = list.segments.at(-1)!;
      media.duration = last.start + last.duration;
      position = finiteTailTarget(position, last.start, media.duration);
    }
    if (live && this.lowDelay && this.startLiveAtEdge) position = 0;
    const liveStart = Math.max(list.segments[0].start, (this.publishedEdge ?? 0) - this.liveTargetSeconds);
    let next = live
      ? (list.segments.find((s) => s.start + s.duration > (position > 0 || !this.startLiveAtEdge ? position : liveStart)) ??
        list.segments.at(-1))
      : list.segments.find((s) => s.start + s.duration > position);
    if (!next) throw new PlaybackFault('Position outside source timeline', 'source');
    let sequence = next.sequence,
      init = '',
      first = true,
      played = false,
      playlistAdvanced = true;
    let seekingTo: number | null = null;
    let seekPositioned: (() => void) | undefined;
    let previousCaptionSequence: number | undefined;
    let replacement: ArrayBuffer | undefined;
    let replaceThrough = 0;
    let openingDeadlineUsed = false;
    let firstPlayingAt: number | undefined;
    let queueLimited = false;
    let observedSegmentMs: number = adaptiveVod.defaultSegmentMs;
    let stalled = false;
    const incompatibleSwitches = new Set<string>();
    this.warmGate = new AdaptiveWarmGate();
    this.warmRung = undefined;
    let encoderUpgradeSegments: number | undefined;
    let previousEncoderUpgradeSlow = false;
    const permitsVodSwitch = (next: Rendition) => next.audioGroupId === rendition.audioGroupId &&
      (next.mime === rendition.mime || (typeof this.buffer?.changeType === 'function' &&
        !!next.codec && next.codec === rendition.codec && next.dynamicRange === rendition.dynamicRange));
    // Live sliding manifests are anchored by overlapping sequence, never reset to zero.
    while (!signal.aborted) {
      if (this.pendingSeek !== null) {
        const { position: desired, positioned } = this.pendingSeek;
        this.pendingSeek = null;
        replacement = undefined;
        replaceThrough = 0;
        seekPositioned = positioned;
        const targetSegment = list.segments.find(segment => segment.start + segment.duration > desired);
        if (targetSegment) {
          const seek = Math.max(targetSegment.start, desired);
          sequence = targetSegment.sequence;
          seekingTo = seek;
          // An already buffered position can move immediately. The same producer then fills
          // the first gap after it, keeping the SourceBuffers and the last presented picture.
          const landing = liveSeekLanding(seek, timeRanges(this.video.buffered));
          if (landing) {
            this.video.currentTime = landing.position;
            seekingTo = null;
            seekPositioned?.();
            seekPositioned = undefined;
            sequence = list.segments.find(segment => segment.start + segment.duration > landing.bufferedEnd + 0.05)?.sequence
              ?? list.segments.at(-1)!.sequence + 1;
          } else {
            await this.audio?.reposition(signal);
          }
        }
      }
      await this.audio?.applySelection(list, signal);
      // Finite playlists can have rounding gaps between fragments. Include the
      // playable media beyond them so a paused playhead cannot fill the SourceBuffer.
      const ahead = live ? bufferAhead(this.video)
        : playableBufferAhead(this.video.currentTime, timeRanges(this.video.buffered));
      const target = live ? this.liveTargetSeconds + this.nominalSegmentSeconds * 2 : 30;
      if (seekingTo === null && ((!vod && ahead >= target) || !this.streamingAllowed)) {
        if (!first) this.jumpPlaybackGap(false, browserStartsAtZero && !played);
        await delay(250, signal);
        continue;
      }
      const quality = !vod && this.video.getVideoPlaybackQuality?.();
      if (quality) {
        const total = quality.totalVideoFrames - this.dropPrevious.total;
        if (total >= 30) {
          this.dropRatio = Math.max(0, quality.droppedVideoFrames - this.dropPrevious.dropped) / total;
          this.dropPrevious = { dropped: quality.droppedVideoFrames, total: quality.totalVideoFrames };
        }
      }
      if (ahead >= 12 && this.video.readyState >= 3 && !this.video.paused) startupBuffered = true;
      const playable = this.playable();
      const compatibleRenditions = playable.filter(r => r.mime === rendition.mime && r.audioGroupId === rendition.audioGroupId);
      // A lazy transcode's exact RFC6381 tokens arrive after its init is requested.
      const switchable = vod ? this.ladder.filter(r => !incompatibleSwitches.has(r.id) &&
        permitsVodSwitch(r) && (!codecKnown(r) || playable.includes(r))) : compatibleRenditions;
      const now = performance.now();
      if (played) firstPlayingAt ??= now;
      const ramping = vod && !this.openingBudget && this.abr.usesEncoder(rendition) &&
        (firstPlayingAt === undefined || now - firstPlayingAt < adaptiveVod.openingRampMs);
      const openingCapReached = ramping && openingTranscodeQueueFull(ahead * 1000, observedSegmentMs, this.video.playbackRate);
      if (vod) {
        const waiting = played && !this.video.paused && this.video.readyState < 3 && bufferAhead(this.video) < 0.1;
        if (waiting && !stalled) {
          this.bandwidth.clearMedia();
          this.abr.holdAfterStall(now, rendition);
        }
        stalled = waiting;
      }
      let choice = rendition;
      if (vod && (sequence >= replaceThrough || this.abr.manual) &&
        (encoderUpgradeSegments === undefined || this.abr.manual || ahead * 1000 < adaptiveVod.unopenedUpgradeBufferMs)) {
        choice = this.abr.chooseVod(switchable, rendition, bufferAhead(this.video), this.bandwidth.vod(now, rendition.id),
          now, ramping);
        this.lastAbrChoice = choice;
      } else if (!vod && (startupBuffered || this.abr.manual)) {
        choice = this.abr.choose(compatibleRenditions, rendition, ahead, this.bandwidth.bps, this.dropRatio, now);
      }
      let encoderForwardLoad = false;
      let warmInitVariant: number | undefined;
      if (vod && this.abr.usesEncoder(choice) && !this.abr.manual && choice.bandwidth > rendition.bandwidth) {
        const variant = choice.adaptiveVariant;
        const speed = variant !== undefined ? choice.encodeSpeed : undefined;
        if (!this.openingBudget && variant !== undefined && speed !== undefined) {
          const hint = this.warmGate.hint(variant, speed, now);
          if (hint) {
            this.warmRung = hint;
            this.onWarmRung?.();
          }
        }
        const segmentMs = list.targetDuration * 1000;
        let at = performance.now();
        let bufferMs = bufferAhead(this.video) * 1000 / this.video.playbackRate;
        let reserveMs = this.warmGate.switchBufferMs(variant, speed, segmentMs, choice.height ?? 0, at);
        let waitMs = this.warmGate.waitForInitMs(variant, at, bufferMs, reserveMs);
        while (waitMs > 0) {
          await delay(Math.min(20, waitMs), signal);
          at = performance.now();
          bufferMs = bufferAhead(this.video) * 1000 / this.video.playbackRate;
          reserveMs = this.warmGate.switchBufferMs(variant, speed, segmentMs, choice.height ?? 0, at);
          waitMs = this.warmGate.waitForInitMs(variant, at, bufferMs, reserveMs);
        }
        if (bufferMs < reserveMs) choice = rendition;
        else {
          encoderForwardLoad = true;
          warmInitVariant = variant;
        }
      }
      const logWarmInit = () => {
        const gap = this.warmGate.hintAgeMs(warmInitVariant, performance.now());
        if (gap !== undefined) console.debug("adaptive vod warm to init", { variant: warmInitVariant, hintToInitMs: Math.round(gap) });
        warmInitVariant = undefined;
      };
      const previousRendition = rendition;
      if (choice.id !== rendition.id) {
        // Failure to prepare an optional upgrade must leave the playing path intact.
        const candidate = await this.playlist(choice, signal).catch(error => {
          cancelled(signal);
          if (!vod || this.abr.manual || choice.bandwidth <= rendition.bandwidth) throw error;
          this.abr.holdAfterStall(performance.now(), choice);
        });
        if (!candidate) continue;
        const anchor = candidate.segments.find(s => list.segments.some(old => old.sequence === s.sequence));
        if (anchor) {
          const offset = list.segments.find(s => s.sequence === anchor.sequence)!.start - anchor.start;
          candidate.segments.forEach(s => { s.start += offset; });
        }
        const rank = [...new Set(switchable.map(r => r.bandwidth))].sort((a, b) => a - b);
        const firstUpgrade = this.abr.firstUpgradePending && choice.bandwidth > rendition.bandwidth;
        const retainMs = queuedRepairRetainMs(this.abr.usesEncoder(choice), firstUpgrade);
        // Never overwrite a queued encoder GOP with copy samples from a different
        // decoder configuration. Cross that boundary at the forward segment.
        const replace = vod && seekingTo === null && !this.abr.usesEncoder(rendition) && !this.abr.manual && retainMs !== undefined &&
          (firstUpgrade ||
          rank.indexOf(choice.bandwidth) - rank.indexOf(rendition.bandwidth) >= adaptiveVod.replaceMinRungs);
        const retained = () => this.video.currentTime + (retainMs ?? 0) / 1000 * this.video.playbackRate;
        const prefetchMs = adaptiveVod.unopenedUpgradeBufferMs;
        const boundary = replace ? list.segments.find(s =>
          s.sequence < sequence && s.start >= retained() + (firstUpgrade ? 0 : prefetchMs / 1000 * this.video.playbackRate) &&
          s.start < this.video.currentTime + bufferAhead(this.video)) : undefined;
        const refill = boundary && candidate.segments.find(s =>
          s.sequence === boundary.sequence && !s.gap && !s.discontinuity && Math.abs(s.start - boundary.start) < 0.001);
        const forward = candidate.segments.find(s => s.sequence === sequence && (!vod || !s.gap));
        const entry = anchor && (refill || forward);
        if (entry) {
          let verified: Rendition | undefined = choice;
          if (!codecKnown(choice) || (vod && (choice.copyRung || choice.bandwidth > rendition.bandwidth))) {
            try {
              logWarmInit();
              const bytes = await this.bytes(entry.init, signal);
              if (!codecKnown(choice)) verified = await this.verified(choice, signal);
              // The plan can advertise the same AVC level for both encoders.
              // Check the actual map before committing the switch or touching MSE.
              if (vod && (verified.copyRung || verified.bandwidth > rendition.bandwidth)) {
                const mime = this.streamMime(bytes, false);
                if (mime.toLowerCase() !== verified.mime.toLowerCase()) verified = { ...verified, mime };
              }
              preparedInit = { url: entry.init, bytes };
            } catch (error) {
              cancelled(signal);
              if (error instanceof PlaybackFault && error.kind === 'source') incompatibleSwitches.add(choice.id);
              else this.abr.holdAfterStall(performance.now(), choice);
              verified = undefined;
            }
          }
          if (verified && vod && !permitsVodSwitch(verified)) incompatibleSwitches.add(choice.id);
          if (verified && (vod ? permitsVodSwitch(verified) : verified.mime === rendition.mime)) {
            if (refill && refill.start >= retained()) {
              // Fetch both pieces before mutating MSE, so a slow encoder cannot drain the safe buffer.
              const prefetch = AbortSignal.any([signal, AbortSignal.timeout(prefetchMs)]);
              const refillInit = preparedInit?.url === refill.init ? preparedInit.bytes
                : await this.fetchBytes(refill.init, prefetch).catch(() => undefined);
              const bytes = refillInit && await this.fetchBytes(refill.url, prefetch).catch(() => undefined);
              cancelled(signal);
              if (bytes && refillInit && refill.start >= retained()) {
                // MSE replaces overlapping coded frames as the new fragments arrive.
                // Leave the existing tail playable until its replacements are appended.
                replaceThrough = sequence;
                preparedInit = { url: refill.init, bytes: refillInit };
                sequence = refill.sequence;
                replacement = bytes;
              }
            }
            if (replacement || forward) {
              if (rendition.mime !== verified.mime) {
                try {
                  this.buffer.changeType(verified.mime);
                } catch (error) {
                  if (!vod || this.abr.manual || !(error instanceof DOMException && error.name === 'NotSupportedError')) throw error;
                  incompatibleSwitches.add(choice.id);
                  preparedInit = undefined;
                  if (replacement) {
                    sequence = replaceThrough;
                    replacement = undefined;
                  }
                  continue;
                }
              }
              encoderUpgradeSegments = vod && !this.abr.manual && this.abr.usesEncoder(verified) &&
                verified.bandwidth > rendition.bandwidth ? 0 : undefined;
              previousEncoderUpgradeSlow = false;
              this.abr.decoder.reset();
              rendition = verified;
              list = candidate;
              if (live) this.published(list);
              this.current = verified;
              this.onRendition(verified);
              init = '';
            }
          }
        }
      }
      if (vod && (openingCapReached || (!ramping && ahead >= target)) &&
        !(encoderForwardLoad && rendition.id !== previousRendition.id) &&
        sequence >= replaceThrough && !replacement && seekingTo === null) {
        queueLimited = true;
        if (!first) this.jumpPlaybackGap(false, browserStartsAtZero && !played);
        await delay(250, signal);
        continue;
      }
      next = list.segments.find((s) => s.sequence === sequence);
      if (!next) {
        if (list.ended) {
          if (media.readyState === 'open') media.endOfStream();
          if (!this.audio) return;
          // Keep the audio producer available for a selection inside the buffered tail.
          await delay(250, signal);
          continue;
        }
        this.publicationPending = true;
        const reloadAt = performance.now() + livePlaylistReloadDelayMs(
          list.targetDuration,
          list.segments.at(-1)?.duration ?? null,
          playlistAdvanced,
          performance.now() - listAskedAt,
        );
        // A hole between two pieces is met while waiting here: cross it then, not once the next piece is in.
        for (let left = reloadAt - performance.now(); left > 0; left = reloadAt - performance.now()) {
          await delay(Math.min(100, left), signal);
          if (this.pendingSeek !== null) break;
          if (!first) this.jumpPlaybackGap(false);
        }
        if (this.pendingSeek !== null) continue;
        listAskedAt = performance.now();
        const fresh = await this.playlist(rendition, signal);
        playlistAdvanced = playlistChanged(list, fresh);
        if (!alignLivePlaylist(list, fresh)) throw new PlaybackFault('Live playlist lost timeline overlap', 'source');
        list = fresh;
        if (live) this.published(list);
        continue;
      }
      this.publicationPending = false;
      if (next.gap) {
        this.upstreamGap = true;
        throw new PlaybackFault('Publisher marked segment unavailable (EXT-X-GAP)', 'source');
      }
      const newInit = next.init !== init;
      if (newInit) {
        logWarmInit();
        const bytes = preparedInit?.url === next.init ? preparedInit.bytes : await this.bytes(next.init, signal);
        // A stream's encoder can change under it, so read the new map's codecs.
        if (this.stream && init) rendition = this.updateStreamInit(rendition, bytes);
        const facts = !this.stream || shifted ? initFacts(bytes) : undefined;
        if (facts !== undefined) this.timescales = facts?.timescales ?? new Map();
        this.readCaptionInit(bytes, facts);
        await this.append(bytes, signal);
        this.initDolbyVision = mp4DolbyVision(new Uint8Array(bytes));
        init = next.init;
        preparedInit = undefined;
      }
      if (this.pendingSeek !== null) continue;
      this.segmentStarted = performance.now();
      this.segmentDuration = next.duration;
      const request = (this.request = new AbortController());
      const abort = () => request.abort();
      signal.addEventListener('abort', abort, { once: true });
      let abandon: Rendition | undefined;
      let bytes: ArrayBuffer;
      const lowerRenditions = switchable.filter(r => r.bandwidth < rendition.bandwidth &&
        (!vod || this.abr.available(r.id, now)) &&
        (!vod || canChangeRungHeight(this.abr.usesEncoder(r), rendition.height, r.height)))
        .sort((a, b) => a.bandwidth - b.bandwidth);
      const lower = vod ? lowerRenditions.at(-1)
        : lowerRenditions.find(r => !this.abr.needsStartup(r)) ?? lowerRenditions[0];
      const opening = vod && first && lower && !openingDeadlineUsed &&
        mayAbandonOpeningLoad(played, !first, this.abr.usesEncoder(rendition));
      const timeout = setTimeout(() => {
        if (opening) {
          abandon = lower;
          openingDeadlineUsed = true;
        }
        request.abort(new PlaybackFault('Segment deadline exceeded', 'network', true));
      }, opening ? Math.max(adaptiveVod.openingAbandonMinMs, next.duration * 1500) : 15000);
      let firstByteElapsed: number | undefined;
      let bodyMs = 0;
      let loadMs = 0;
      let headersMs: number | undefined;
      let paced = false;
      try {
        bytes = replacement ?? await this.bytes(next.url, request.signal, (received, elapsed) => {
          firstByteElapsed ??= elapsed;
          bodyMs = elapsed - firstByteElapsed;
          const buffered = bufferAhead(this.video);
          if (lower && (vod || (startupBuffered && !this.expensiveSwitches)) &&
            (encoderUpgradeSegments === undefined || buffered * 1000 / this.video.playbackRate < adaptiveVod.unopenedUpgradeBufferMs) &&
            this.abr.abandon(rendition, lower, next!.duration, received, vod ? bodyMs : elapsed, buffered)) {
            abandon = lower;
            request.abort();
          }
        }, vod ? (elapsed, encoderPaced) => { headersMs = elapsed; paced = encoderPaced; } : undefined, vod ? rendition.id : undefined);
        loadMs = performance.now() - this.segmentStarted;
        replacement = undefined;
      } catch (error) {
        cancelled(signal);
        if (this.pendingSeek !== null && request.signal.aborted) continue;
        if (!this.streamingAllowed && request.signal.aborted) continue;
        if (!abandon) throw request.signal.reason instanceof PlaybackFault ? request.signal.reason : error;
        if (vod) {
          this.bandwidth.clearMedia();
          this.abr.holdAfterStall(performance.now(), rendition);
          encoderUpgradeSegments = undefined;
        }
        const candidate = await this.playlist(abandon, signal);
        const anchor = candidate.segments.find((s) =>
          list.segments.some((old) => old.sequence === s.sequence),
        );
        if (!anchor || !candidate.segments.some((s) => s.sequence === sequence))
          throw new PlaybackFault('Replacement rendition lacks next segment boundary', 'source');
        const offset = list.segments.find((s) => s.sequence === anchor.sequence)!.start - anchor.start;
        candidate.segments.forEach((s) => {
          s.start += offset;
        });
        if (!codecKnown(abandon)) {
          const entry = candidate.segments.find(s => s.sequence === sequence)!;
          const bytes = await this.bytes(entry.init, signal);
          abandon = await this.verified(abandon, signal);
          preparedInit = { url: entry.init, bytes };
        }
        if (abandon.mime !== rendition.mime) {
          if (!vod || !permitsVodSwitch(abandon)) throw new PlaybackFault('Replacement codec changed', 'source');
          this.buffer.changeType(abandon.mime);
        }
        this.abr.decoder.reset();
        rendition = abandon;
        list = candidate;
        this.current = rendition;
        this.onRendition(rendition);
        init = '';
        continue;
      } finally {
        if (this.request === request) this.request = undefined;
        this.segmentStarted = null;
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
      }
      if (this.pendingSeek !== null) continue;
      // After a discontinuity the media's own clock may restart or jump: it is spliced onto the
      // end of what is buffered, so the timeline goes on where the previous segment ended.
      if (next.discontinuity && !first && this.buffer.buffered.length) {
        if (this.audio) throw new PlaybackFault('Discontinuity across separate audio is unsupported', 'source');
        const start = fragmentStart(bytes, this.timescales);
        if (start === null) throw new PlaybackFault('Discontinuous segment has no readable start', 'source');
        this.buffer.timestampOffset = this.buffer.buffered.end(this.buffer.buffered.length - 1) - start;
      } else if (first && live && this.liveWindowStart !== null) {
        // The server's window counts on from the session's first encoder, while a later one starts
        // its own clock at zero. Its media would land behind the playhead and never be reached.
        const start = fragmentStart(bytes, this.timescales);
        if (start !== null && next.start - start > TINY_GAP_SECONDS) this.buffer.timestampOffset = next.start - start;
      } else if ((newInit && shifted) || (vod && !first && (newInit || this.abr.usesEncoder(rendition)))) {
        // The playlist is on the title clock, while a transcoder may start its fragments at zero.
        const start = fragmentStart(bytes, this.timescales);
        if (start === null && shifted && newInit) throw new PlaybackFault('Chapter segment has no readable timestamp', 'source');
        // Independently encoded fragments can restart at zero under the same
        // map. Leave continuous clocks alone to preserve frame rounding and A/V sync.
        if (start !== null && (newInit || (start === 0 && next.start !== this.buffer.timestampOffset)))
          this.buffer.timestampOffset = next.start - start;
      }
      await this.append(bytes, signal);
      if (vod) this.lastAppended = {
        sequence, rendition: rendition.id, start: next.start, timestampOffset: this.buffer.timestampOffset,
      };
      if (encoderUpgradeSegments !== undefined) {
        encoderUpgradeSegments++;
        const bufferMs = bufferAhead(this.video) * 1000 / this.video.playbackRate;
        const deliveryMs = encoderUpgradeSegments === 1 ? bodyMs : loadMs;
        if (shouldRetreatFromEncoderUpgrade(encoderUpgradeSegments, next.duration * 1000,
          deliveryMs, bufferMs, previousEncoderUpgradeSlow)) {
          this.abr.retreatFromSlowUpgrade(rendition);
          encoderUpgradeSegments = undefined;
        } else if (encoderUpgradeSegments >= 2) {
          encoderUpgradeSegments = undefined;
        }
        previousEncoderUpgradeSlow = next.duration > 0 && deliveryMs > next.duration * 1000;
      }
      this.readCaptionSamples(bytes, next.start, next.discontinuity ||
        (previousCaptionSequence !== undefined && next.sequence !== previousCaptionSequence + 1));
      previousCaptionSequence = next.sequence;
      await this.audio?.fill(next.start, next.start + next.duration, list, signal);
      if (vod) {
        const mediaMs = next.duration * 1000;
        if (mediaMs >= adaptiveVod.defaultSegmentMs / 2) observedSegmentMs = mediaMs;
        this.abr.loadedVod(rendition, bufferAhead(this.video), mediaMs, paced ? loadMs : headersMs,
          queueLimited, loadMs);
        queueLimited = false;
      }
      if (first && live && this.liveWindowStart === null && this.buffer.buffered.length) {
        const offset = this.buffer.buffered.start(0) - next.start;
        list.segments.forEach((s) => {
          s.start += offset;
        });
        this.published(list);
      }
      if (seekingTo !== null) {
        const landing = liveSeekLanding(seekingTo, timeRanges(this.video.buffered));
        if (!landing) {
          sequence++;
          continue;
        }
        this.video.currentTime = landing.position;
        seekPositioned?.();
        seekPositioned = undefined;
        seekingTo = null;
        first = false;
      }
      if (first) {
        let start = live ? Math.max(next.start, position) : position;
        if (live || shifted) {
          // A resumed remux can begin after its requested position, even when
          // the playlist advertises media at that position.
          const landing = startupPosition(start, timeRanges(this.video.buffered));
          if (landing === null) {
            sequence++;
            continue;
          }
          start = landing;
        } else if (browserStartsAtZero) {
          start = gapJump(start, timeRanges(this.video.buffered), false, true) ?? start;
        }
        // Assigning currentTime at zero still starts a media seek. Start-over media is
        // already at zero, and a flush while its first frames are arriving can stall WebKit.
        if (this.video.currentTime !== start) this.video.currentTime = start;
        first = false;
      }
      if (!first && !this.initialPositionPlaced) {
        this.initialPositionPlaced = true;
        positioned?.();
      }
      sequence++;
      const retain = live ? 15 : 30;
      if (
        this.video.currentTime > retain &&
        this.buffer.buffered.length &&
        this.buffer.buffered.start(0) < this.video.currentTime - retain - 5
      ) {
        await mutation(this.buffer, signal, () => this.buffer!.remove(0, this.video.currentTime - retain));
      }
      await this.audio?.evict(this.video.currentTime - retain, signal);
      if (this.video.readyState >= 3 && !this.video.paused) played = true;
      this.jumpPlaybackGap(live && !played, browserStartsAtZero && !played);
      if (live && this.video.buffered.length) {
        this.video.playbackRate = this.livePlaybackRate;
      }
    }
  }

  private async runParts(
    rendition: Rendition, list: Playlist, preparedInit: { url: string; bytes: ArrayBuffer } | undefined,
    position: number | undefined, signal: AbortSignal, positioned?: () => void,
  ) {
    const buffer = this.buffer!;
    let previous: LivePart | undefined;
    let init = '';
    let calibrated = this.liveWindowStart !== null;
    let playingPosition: number | null = position ?? this.publishedEdge! - list.lowLatency!.holdBack;
    const land = () => {
      if (playingPosition === null) return false;
      const landing = liveSeekLanding(playingPosition, timeRanges(buffer.buffered));
      if (!landing) return false;
      if (this.video.currentTime !== landing.position) this.video.currentTime = landing.position;
      playingPosition = null;
      this.initialPositionPlaced = true;
      positioned?.();
      positioned = undefined;
      return true;
    };
    while (!signal.aborted) {
      const mode = list.lowLatency;
      if (!mode) {
        if (list.ended && this.media?.readyState === 'open') {
          this.media.endOfStream();
          return;
        }
        throw new PlaybackFault('Partial segment delivery disappeared', 'source');
      }
      this.partHoldBack = mode.holdBack;
      if (playingPosition === null && this.startLiveAtEdge && !this.video.paused) {
        const target = this.publishedEdge! - mode.holdBack;
        if (target - this.video.currentTime > 2 * mode.partTarget) {
          const landing = liveSeekLanding(target, timeRanges(buffer.buffered));
          if (landing) this.video.currentTime = landing.position;
        }
      }
      if (this.pendingSeek !== null) {
        playingPosition = this.pendingSeek.position;
        this.pendingSeek = null;
        if (!land()) previous = undefined;
      }
      if (!this.streamingAllowed || (playingPosition === null && bufferAhead(this.video) >= mode.holdBack + mode.partTarget)) {
        await delay(50, signal);
        continue;
      }
      const cursor = previous && nextPartCursor(list, previous);
      const independent = mode.parts.filter(part => part.independent && !part.gap);
      const next = cursor
        ? mode.parts.find(part => part.sequence === cursor.sequence && part.index === cursor.index)
        : (independent.findLast(part => part.start <= playingPosition!) ?? independent[0]);
      if (!next) {
        this.publicationPending = true;
        const fresh = await this.playlist(rendition, signal, cursor);
        if (!alignLivePlaylist(list, fresh)) throw new PlaybackFault('Live playlist lost timeline overlap', 'source');
        if (cursor && fresh.lowLatency &&
          fresh.lowLatency.parts[0].sequence > cursor.sequence) {
          previous = undefined;
          playingPosition = Math.max(
            fresh.lowLatency.parts[0].start, fresh.lowLatency.parts.at(-1)!.start - mode.holdBack,
          );
        } else if (fresh.lowLatency?.parts.at(-1)?.url === mode.parts.at(-1)?.url) {
          await delay(50, signal);
        }
        list = fresh;
        this.published(list, true);
        continue;
      }
      this.publicationPending = false;
      if (next.gap) {
        this.upstreamGap = true;
        throw new PlaybackFault('Publisher marked part unavailable', 'source');
      }
      if (next.init !== init) {
        const bytes = preparedInit?.url === next.init ? preparedInit.bytes : await this.bytes(next.init, signal);
        if (init) rendition = this.updateStreamInit(rendition, bytes);
        this.readCaptionInit(bytes);
        await this.append(bytes, signal);
        this.initDolbyVision = mp4DolbyVision(new Uint8Array(bytes));
        this.readCaptionSamples(bytes, next.start, next.discontinuity ||
          (!!previous && (next.sequence < previous.sequence || next.sequence > previous.sequence + 1 ||
            (next.sequence === previous.sequence && next.index !== previous.index + 1))));
        init = next.init;
        preparedInit = undefined;
      }
      this.segmentStarted = performance.now();
      this.segmentDuration = next.duration;
      try {
        const bytes = await this.bytes(next.url, signal);
        if (next.discontinuity && previous && buffer.buffered.length) {
          const start = fragmentStart(bytes, this.timescales);
          if (start === null) throw new PlaybackFault('Discontinuous part has no readable start', 'source');
          buffer.timestampOffset = buffer.buffered.end(buffer.buffered.length - 1) - start;
        }
        await this.append(bytes, signal);
      } finally {
        this.segmentStarted = null;
      }
      previous = next;
      if (!calibrated && buffer.buffered.length) {
        const offset = buffer.buffered.start(0) - next.start;
        shiftPlaylist(list, offset);
        if (playingPosition !== null) playingPosition += offset;
        this.published(list, true);
        calibrated = true;
      }
      land();
      const evictBefore = this.video.currentTime - 15;
      if (evictBefore > 0 && buffer.buffered.length && buffer.buffered.start(0) < evictBefore - 5) {
        await mutation(buffer, signal, () => buffer.remove(0, evictBefore));
      }
      if (playingPosition === null) this.jumpPlaybackGap(false);
    }
  }

  private jumpPlaybackGap(liveStarting: boolean, browserStartsAtZero = false) {
    // Live startup can also jump a large hole before its first media.
    if (this.video.seeking || this.video.readyState >= 3) return;
    const to = gapJump(this.video.currentTime, timeRanges(this.video.buffered), liveStarting, browserStartsAtZero);
    if (to !== null) this.video.currentTime = to;
  }
}

// A completed fragment may now be served directly from Ether's segment store.
// Keep the request off the playback critical path and reject ignored ranges.
export async function probeCompletedSegment(fetcher: MediaFetch, url: string, lifetime: AbortSignal, bandwidth: BandwidthEstimator) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(2000)]);
  const limit = 512 * 1024;
  const start = performance.now();
  try {
    const response = await fetcher(url, { signal, cache: 'no-store', credentials: 'same-origin',
      headers: { Range: `bytes=0-${limit - 1}` } });
    if (response.status !== 206 || response.headers.get('X-Ether-Paced') !== '0' ||
      Number(response.headers.get('Age')) > 0 || /hit/i.test(response.headers.get('X-Cache') ?? '') || !response.body) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body.getReader();
    const body = new SegmentBodyTransfer();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (body.bytes + value.length > limit) {
        await reader.cancel();
        return;
      }
      body.read(value.length, performance.now());
    }
    if (!signal.aborted && body.bytes >= adaptiveVod.firstUpgradeMinBodyBytes)
      bandwidth.sampleSegment(body, performance.now() - start, false);
  } catch { /* An optional measurement must never interrupt playback. */ }
}
