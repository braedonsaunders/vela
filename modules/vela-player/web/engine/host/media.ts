import { localMediaURL, localMediaPolicy } from '../local-media';
import { activatePacketRuntime } from './packet-runtime';
import { playbackMark } from '../timing';
import { type DecoderRetry } from '../universal/retry';
import { codecKnown } from '../model';
import type { Source } from '../model';
import { cancelled, delay, type Generation } from '../session';
import { PlaybackFault, SegmentPipeline } from '../pipeline';
import { nativeMediaPlaylist } from '../native-hls';
import { masterRenditions, readAdaptiveMaster } from '../adaptive-master';
import { finiteTailTarget } from '../gap-jump';
import type { HostContext } from './state';
import { releaseOverlay, applySubtitle } from './subtitles';
import { resetProgress, recordPlaybackProgress } from './watchdog';
import { bindMedia, detachMedia } from './native-events';
import { nativeLiveEdgeStart, usesLivePlaylistStart } from './live-join';
import { nativeOriginSeconds, nativeSeekTime, readPosition } from './position';
import { publishHostState, emitHostEvent } from './events';
import { usesPacketRuntime, backendFor } from './quality';
import { recoverPlayback } from './recovery';
import { applyNativeAudio } from './platform';
import { releaseSeekPicture } from './seek-picture';
import { playMedia, retirePlayIntent } from './transport';
import { startEncodedCaptions } from './encoded-captions';
import { originalRefreshPending, refreshLostOriginal, refreshLostPlaylist } from './original-refresh';
export function releaseOriginal(context: HostContext) {
  releaseOverlay(context);
  if (context.watchdog.startTimer) clearTimeout(context.watchdog.startTimer);
  context.watchdog.startTimer = undefined;
  const original = context.media.runtime;
  context.media.runtime = undefined;
  context.media.runtimeJob?.abort();
  context.media.runtimeJob = undefined;
  context.media.runtimeGeneration = undefined;
  if (original) context.media.closingRuntime = original.dispose().catch(() => {});
}
export function resetMedia(context: HostContext, keepPicture = false) {
  if (!keepPicture) releaseSeekPicture(context);
  retirePlayIntent(context);
  detachMedia(context);
  context.watchdog.frameSeen = false;
  if (context.watchdog.startTimer) clearTimeout(context.watchdog.startTimer);
  context.watchdog.startTimer = undefined;
  releaseOriginal(context);
  context.media.nativeOrigin = 0;
  context.media.nativeFileStartedAt = undefined;
  context.media.nativeDolbyVision = undefined;
  context.playback.terminalMedia = undefined;
  context.surface.video.pause();
  context.media.pipeline?.dispose();
  context.media.pipeline = undefined;
  context.media.encodedCaptions?.dispose();
  context.media.encodedCaptions = undefined;
  context.tracks.nativeTrack?.remove();
  context.tracks.nativeTrack = undefined;
  context.surface.video.removeAttribute('src');
  context.surface.video.load();
  if (context.media.nativeObjectURL) {
    URL.revokeObjectURL(context.media.nativeObjectURL);
    context.media.nativeObjectURL = undefined;
  }
  context.surface.video.playbackRate = 1;
}
export async function activateSource(
  context: HostContext,
  source: Source,
  position: number,
  recovery = false,
  initial = false,
  retry?: DecoderRetry,
  joinsLive?: boolean,
) {
  if (joinsLive === undefined && context.session.current?.live) {
    // Local source reloads of presented media already have a cursor from the actual stream.
    joinsLive = context.session.presentedLiveSession !== context.session.current.id &&
      usesLivePlaylistStart(context.session.current, position);
  }
  if (initial && originalRefreshPending(context, context.session.controller.token())) {
    context.session.controller.suspend();
    return;
  }
  context.watchdog.startupDeadlineMs = source.renditions?.some((r) => !codecKnown(r)) ? 60000 : 45000;
  // A source is admitted only after its plan arrives. Server preparation and
  // the earlier Play intent are outside this client startup deadline.
  context.playback.resumePosition = position;
  resetProgress(context, position);
  const token = context.session.controller.changeSource(!initial);
  resetMedia(context, !!context.session.pendingSeek && !!context.session.current?.live);
  // WebKit's auto preload routes local MP4 blobs through a GStreamer ring buffer
  // that can corrupt reads during preroll. Load metadata before starting playback.
  const localMp4 = context.session.current?.id.startsWith('local-') &&
    source.mime.split(';', 1)[0]?.trim().toLowerCase() === 'video/mp4';
  context.surface.video.preload = localMp4 ? 'metadata' : 'auto';
  context.media.source = source;
  context.media.masterVariants = undefined;
  playbackMark('source:open', source.delivery);
  bindMedia(context, token);
  context.recovery.attempted.add(source.id);
  context.playback.status = recovery ? 'recovering' : 'loading';
  context.playback.failure = null;
  context.telemetry.lastObservation = -Infinity;
  publishHostState(context);
  if (usesPacketRuntime(context, source)) {
    context.media.backend = 'webgpu';
    context.watchdog.startupDeadlineMs = 8000;
    context.watchdog.startTimer = setTimeout(() => {
      context.watchdog.startTimer = undefined;
      if (!context.session.controller.current(token)) return;
      if (context.media.runtime?.implementation === 'vela-core' && context.media.runtime.startupPending)
        return;
      recordPlaybackProgress(context);
      if (!context.watchdog.everPlayed)
        void recoverPlayback(
          context,
          new PlaybackFault('Original first-frame deadline exceeded (8 seconds)', 'decoder'),
          token,
        );
    }, 8000);
  }
  try {
    const fetchPlaylist = refreshLostPlaylist(context, token);
    let initialPosition: Promise<void> | undefined;
    let legacyOffset = false;
    const liveWindowStart = context.session.current?.liveWindowStart;
    if (source.delivery === 'hls' && source.adaptive && source.renditions?.length && !context.quality.manual &&
        (usesPacketRuntime(context, source) || backendFor(context, source) === 'mse')) {
      const variants = await readAdaptiveMaster(source.url, token.signal, fetchPlaylist);
      const renditions = masterRenditions(variants, source.renditions);
      if (!renditions.length) throw new PlaybackFault('The adaptive master has no described renditions', 'source');
      context.media.masterVariants = variants;
      source = context.media.source = { ...source, renditions };
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3500);
      context.media.closingRuntime.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        () => {
          clearTimeout(timer);
          resolve();
        },
      );
    });
    cancelled(token.signal);
    if (usesPacketRuntime(context, source)) {
      await activatePacketRuntime(context, source, position, token, retry, joinsLive);
      return;
    }
    if (source.delivery === 'hls' && backendFor(context, source) === 'mse') {
      context.media.backend = 'mse';
      const pipeline = (context.media.pipeline = new SegmentPipeline(
        context.surface.video,
        () => publishHostState(context),
        () => {
          if (context.media.pipeline === pipeline && !token.signal.aborted && context.session.current)
            emitHostEvent(context, { type: 'session-refresh', sessionId: context.session.current.id });
        },
        context.surface.mediaAccess?.fetch,
        startEncodedCaptions(context),
        () => refreshLostOriginal(context, token),
      ));
      pipeline.timelineOriginSeconds = source.timelineOriginSeconds ?? 0;
      pipeline.audioRenditions = source.audioRenditions ?? [];
      pipeline.initialAudioTrackId = context.tracks.audio;
      pipeline.onWarmRung = () => publishHostState(context, true);
      pipeline.expensiveSwitches = source.strategy === 'transcode';
      pipeline.initialRenditionId = context.quality.manual ?? source.initialRenditionId;
      pipeline.liveTargetSeconds = context.live.targetSeconds;
      pipeline.lowDelay = !!context.session.current?.lowDelay;
      pipeline.startLiveAtEdge = joinsLive ?? (!context.session.pendingSeek && !context.session.current?.startOver);
      pipeline.liveWindowStart = context.session.current?.liveWindowStart ?? null;
      pipeline.maxLiveDrift = context.session.current?.liveMaxDrift ?? 45;
      pipeline.abr.manual = context.quality.manual;
      const live = !!context.session.current?.live;
      pipeline.openingBudget = source.openingBudget ?? 0;
      pipeline.adaptiveVod = !live && source.adaptive === true;
      pipeline.startupPositionPending = 'ManagedMediaSource' in globalThis &&
        // A live join has no seek to settle, but WebKit can still freeze when play starts before its first media.
        (live ? !!context.session.pendingSeek || !!joinsLive : position === 0);
      const run = (positioned?: () => void) => pipeline.run(source.renditions ?? [], joinsLive ? 0 : position, live, token.signal, source.url, positioned);
      if (pipeline.startupPositionPending) {
        initialPosition = new Promise<void>((resolve, reject) => {
          let placed = false;
          void run(() => { placed = true; resolve(); }).then(resolve, e => {
            if (!placed) reject(e);
            else if (context.media.pipeline === pipeline && !token.signal.aborted) void recoverPlayback(context, e, context.session.controller.token());
          });
        });
      } else {
        void run().catch(e => {
          if (context.media.pipeline === pipeline && !token.signal.aborted) void recoverPlayback(context, e, context.session.controller.token());
        });
      }
    } else {
      context.media.backend = source.delivery === 'file' ? 'file' : 'native-hls';
      context.surface.video.disableRemotePlayback = false;
      const pinned = source.renditions?.find((r) => r.id === context.quality.manual);
      const media =
        source.delivery === 'hls'
          ? await nativeMediaPlaylist(
              pinned?.url ?? source.url,
              token.signal,
              0,
              fetchPlaylist,
              source.adaptive === true && !pinned,
            )
          : { url: source.url, duration: null };
      cancelled(token.signal);
      context.media.nativeDolbyVision = 'dolbyVision' in media && !!media.dolbyVision;
      legacyOffset =
        !context.session.current?.live &&
        position > 0 &&
        media.duration !== null &&
        context.session.current?.duration !== undefined &&
        Math.abs(media.duration + position - context.session.current.duration) <= 0.25;
      if (
        source.timelineOriginSeconds !== undefined &&
        (!Number.isFinite(source.timelineOriginSeconds) || source.timelineOriginSeconds < 0)
      )
        throw new Error('Invalid media timeline origin');
      if (source.delivery === 'hls' && !context.session.current?.live)
        context.media.nativeOrigin = nativeOriginSeconds({ timelineOriginSeconds: source.timelineOriginSeconds,
          live: false, legacyOffset, position });
      let attached: string;
      if (context.session.current?.id.startsWith('local-')) {
        const local = localMediaURL(media.url);
        if (!local) throw new Error('Local media URL is outside the downloads scope');
        attached = local.href;
        if (local.protocol !== 'blob:') {
          // The native element has no credentials-omit mode for a same-origin URL.
          const response = await localMediaPolicy().fetch(local, { signal: token.signal });
          if (!response.ok) throw new Error('Local media could not be opened');
          cancelled(token.signal);
          const blob = await response.blob();
          cancelled(token.signal);
          attached = context.media.nativeObjectURL = URL.createObjectURL(blob);
        }
      } else {
        attached = context.surface.mediaAccess
          ? await context.surface.mediaAccess.nativeURL(media.url, token.signal)
          : media.url;
      }
      cancelled(token.signal);
      if (context.media.backend === 'file') context.media.nativeFileStartedAt = performance.now();
      context.surface.video.src = attached;
    }
    const joinAt = (seekable: TimeRanges) => nativeLiveEdgeStart(seekable, context.live.targetSeconds,
      context.session.current?.liveEdge === undefined ? undefined : nativeSeekTime(position, context.media.nativeOrigin));
    await Promise.all([metadata(context, token), initialPosition]);
    cancelled(token.signal);
    if (context.media.backend === 'native-hls' && context.session.current?.live) {
      const video = context.surface.video;
      if (liveWindowStart !== undefined) {
        // Metadata can precede the first seekable range. Assigning currentTime
        // with no range can drop the seek, including when opening paused.
        while (!video.seekable.length && !video.error) {
          if (performance.now() - context.watchdog.waitSince >= context.watchdog.startupDeadlineMs)
            throw new PlaybackFault('Live seekable range deadline exceeded', 'network', true);
          await delay(50, token.signal);
        }
        // Its range can still be a point then. Starting a long window at its far end is worse than a short wait.
        const patience = performance.now() + 3000;
        while (joinsLive && !video.error
            && joinAt(video.seekable) === null && performance.now() < patience)
          await delay(50, token.signal);
        if (video.error) return; // The native error listener owns recovery.
      }
      const seekable = video.seekable;
      context.media.nativeOrigin = nativeOriginSeconds({
        timelineOriginSeconds: source.timelineOriginSeconds,
        live: true,
        liveWindowStart,
        seekableStart: seekable.length ? seekable.start(0) : undefined,
        legacyOffset,
        position,
      });
    }
    if (context.media.pipeline?.startupPositionPending) {
      // WebKit can expose metadata before the first buffered range. Start
      // playback once startup media has arrived and any initial seek has settled.
      await mediaReady(context, token, 'seeked');
      cancelled(token.signal);
      context.media.pipeline.startupPositionPending = false;
    }
    context.surface.video.playbackRate = context.playback.speed;
    if (context.media.backend !== 'mse' && (position > 0 || joinsLive || context.session.current?.startOver)) {
      const video = context.surface.video;
      const target = nativeSeekTime(position, context.media.nativeOrigin);
      const at = joinsLive && context.media.backend === 'native-hls'
        ? joinAt(video.seekable)
        : context.media.backend === 'native-hls' && !context.session.current?.live && Number.isFinite(video.duration)
          ? finiteTailTarget(target, 0, video.duration)
          : target;
      if (at !== null) video.currentTime = at;
      else if (!context.playback.wantsPlay) context.session.pendingSeek = undefined;
    }
    // MSE can expose metadata before placing the video at the authorized position.
    applySubtitle(context, position);
    applyNativeAudio(context);
    context.playback.status = context.playback.wantsPlay ? 'loading' : 'paused';
    // Media already at an authorized seek's target is not sought again (above, and the segment pipeline's
    // first position), so no `seeked` ends that seek: a paused open ends it here and reports it at once.
    const pending = context.session.pendingSeek;
    const landed = !!pending?.authorized && context.playback.status === 'paused' && !context.surface.video.seeking &&
      Math.abs(readPosition(context) - pending.position) < 0.001;
    if (landed) context.session.pendingSeek = undefined;
    if (context.playback.wantsPlay) await playMedia(context);
    publishHostState(context, landed);
  } catch (e) {
    if (context.session.controller.current(token) && !(e instanceof DOMException && e.name === 'AbortError')) await recoverPlayback(context, e, token);
  }
}
export function metadata(context: HostContext, token: Generation): Promise<void> {
  return mediaReady(context, token, 'loadedmetadata');
}
function mediaReady(context: HostContext, token: Generation, event: 'loadedmetadata' | 'seeked'): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clean();
      resolve();
    };
    const abort = () => {
      clean();
      reject(new DOMException('Superseded', 'AbortError'));
    };
    const error = () => {
      clean();
      // bindMedia owns classification (including HTTP range status probing).
      reject(new DOMException('Media error handled by native listener', 'AbortError'));
    };
    const remaining = event === 'seeked'
      ? Math.max(0, context.watchdog.startupDeadlineMs - (performance.now() - context.watchdog.waitSince))
      : context.watchdog.startupDeadlineMs;
    const timer = setTimeout(() => {
      clean();
      reject(new PlaybackFault(event === 'seeked' ? 'Initial seek deadline exceeded' : 'Metadata deadline exceeded', 'network', true));
    }, remaining);
    const clean = () => {
      clearTimeout(timer);
      context.surface.video.removeEventListener(event, done);
      context.surface.video.removeEventListener('error', error);
      token.signal.removeEventListener('abort', abort);
    };
    context.surface.video.addEventListener(event, done, { once: true });
    context.surface.video.addEventListener('error', error, { once: true });
    token.signal.addEventListener('abort', abort, { once: true });
    if (event === 'seeked' ? !context.surface.video.seeking : context.surface.video.readyState >= 1) done();
    else if (token.signal.aborted) abort();
  });
}
