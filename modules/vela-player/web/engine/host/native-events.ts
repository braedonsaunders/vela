import { decodedVideoFrame } from '../first-video-frame';
import { playbackMark } from '../timing';
import { releaseSeekPicture } from './seek-picture';
import { MediaHttpError } from '../read-retry';
import { type Generation } from '../session';
import { PlaybackFault } from '../pipeline';
import type { HostContext } from './state';
import { saveVolume } from './platform';
import { endPlayback } from './session';
import { adaptiveVodSnapshot, recoverPlayback } from './recovery';
import { publishHostState } from './events';
import { readPosition } from './position';
import { originalEndedEarly, originalLostResponse } from '../original-lost';
import { refreshLostOriginal } from './original-refresh';
import { settleMediaSeek } from './seek-landing';
import { applyNativeCaptions } from './native-captions';
export function detachMedia(context: HostContext) {
  for (const remove of context.lifecycle.listeners) remove();
  context.lifecycle.listeners = [];
  context.watchdog.samplePresentedFrames = undefined;
}
export function bindMedia(context: HostContext, token: Generation) {
  const { video } = context.surface;
  detachMedia(context);
  const sameMedia = () => !token.signal.aborted && context.media.backend !== 'webgpu' &&
    !context.media.runtime && !context.lifecycle.disposed;
  const captionsChanged = () => {
    if (!sameMedia() || context.media.backend !== 'native-hls') return;
    applyNativeCaptions(context);
    publishHostState(context, true);
  };
  const textTracks = video.textTracks;
  if (textTracks) {
    for (const name of ['addtrack', 'removetrack', 'change'] as const) {
      textTracks.addEventListener(name, captionsChanged);
      context.lifecycle.listeners.push(() => textTracks.removeEventListener(name, captionsChanged));
    }
  }
  const firstFrame = () => {
    if (!sameMedia() || context.watchdog.frameSeen) return;
    context.watchdog.frameSeen = true;
    releaseSeekPicture(context);
    playbackMark('first-frame', context.media.backend === 'mse' ? 'mse' : 'native');
    publishHostState(context, true);
  };
  if (!context.watchdog.frameSeen) {
    const callback = video.requestVideoFrameCallback?.(firstFrame);
    if (callback !== undefined) context.lifecycle.listeners.push(() => video.cancelVideoFrameCallback(callback));
  }
  if (context.session.current?.livePictureRecovery && video.requestVideoFrameCallback) {
    let callback: number | undefined;
    let frames: number | undefined;
    context.watchdog.samplePresentedFrames = () => {
      // Sample at report cadence without subscribing to every displayed frame.
      if (callback === undefined) callback = video.requestVideoFrameCallback((_time, metadata) => {
        callback = undefined;
        if (sameMedia()) frames = metadata.presentedFrames;
      });
      return frames;
    };
    context.lifecycle.listeners.push(() => {
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    });
  }
  const fallback = decodedVideoFrame();
  for (const name of ['loadeddata', 'timeupdate', 'seeking', 'seeked'] as const) {
    const listener = () => {
      if (!sameMedia() || context.watchdog.frameSeen) return;
      if (fallback(name, video)) firstFrame();
    };
    video.addEventListener(name, listener);
    context.lifecycle.listeners.push(() => video.removeEventListener(name, listener));
  }
  let waitingPosition: number | undefined;
  const playing = () => {
    waitingPosition = undefined;
    context.playback.status = 'playing';
    context.playback.failure = null;
    settleMediaSeek(context, { completion: 'media' });
  };
  for (const [name, handler] of Object.entries({
    volumechange: () => {
      saveVolume(context);
    },
    playing: () => {
      if (!video.paused && !video.error && video.readyState >= 3) playing();
    },
    seeking: () => {
      waitingPosition = undefined;
    },
    seeked: () => {
      if (context.playback.status === 'buffering') waitingPosition = video.currentTime;
      if (!context.playback.wantsPlay && video.readyState >= 2)
        settleMediaSeek(context, { completion: 'media' });
      if (!context.playback.wantsPlay && video.readyState >= 2 && context.playback.status === 'buffering')
        context.playback.status = 'paused';
    },
    timeupdate: () => {
      // WebKit can advance after a seek without dispatching another playing event.
      if (
        context.playback.status === 'buffering' && context.playback.wantsPlay &&
        !video.paused && !video.seeking && !video.error &&
        waitingPosition !== undefined && video.currentTime > waitingPosition
      ) playing();
    },
    pause: () => {
      if (
        !context.playback.wantsPlay &&
        !['loading', 'recovering', 'failed', 'ended'].includes(context.playback.status)
      )
        context.playback.status = 'paused';
    },
    progress: () => {
      context.watchdog.loadEvents++;
    },
    waiting: () => {
      if (!['recovering', 'ended', 'failed'].includes(context.playback.status)) {
        context.playback.status = 'buffering';
        waitingPosition = video.seeking ? undefined : video.currentTime;
      }
    },
    ended: () => {
      const session = context.session.current;
      if (context.media.source?.original && session && originalEndedEarly(readPosition(context), session.duration)) {
        refreshLostOriginal(context, token, readPosition(context));
        return;
      }
      endPlayback(context);
    },
    error: () => {
      const e = video.error;
      if (
        !e ||
        !context.session.current ||
        context.lifecycle.disposed ||
        ['failed', 'ended'].includes(context.playback.status)
      )
        return;
      const kind = e.code === 2 ? 'network' : e.code === 3 ? 'decoder' : 'source';
      const generation = context.session.controller.token();
      // WebKit can clear currentTime or roll it back before the HTTP probe finishes.
      const snapshot = adaptiveVodSnapshot(context);
      const recoveryPosition = context.session.pendingSeek?.position ?? readPosition(context);
      void (async () => {
        let message = e.message || `Media error ${e.code}`;
        let failureKind: 'network' | 'source' | 'decoder' = kind;
        // Chromium reports an HTTP range refusal as code 4 ("Format error").
        // Verify transport before treating it as an unsupported container.
        if ((e.code === 2 || e.code === 4) && context.media.source) {
          try {
            const response = await (context.surface.mediaAccess?.fetch ?? fetch)(context.media.source.url, {
              headers: { Range: 'bytes=0-0' }, signal: AbortSignal.any([generation.signal, AbortSignal.timeout(5000)]),
            });
            void response.body?.cancel().catch(() => {});
            if (originalLostResponse(response)) {
              refreshLostOriginal(context, generation, recoveryPosition);
              return;
            }
            if (!response.ok) {
              await recoverPlayback(context, MediaHttpError.from(response, message), generation, snapshot);
              return;
            }
          } catch (error) {
            if (generation.signal.aborted) return;
            message = 'Network read failed'; failureKind = 'network';
          }
        }
        await recoverPlayback(context, new PlaybackFault(message, failureKind), generation, snapshot);
      })();
    },
  })) {
    const listener = () => {
      if (
        !context.session.controller.current(token) ||
        ['failed', 'ended'].includes(context.playback.status) ||
        (context.media.backend === 'webgpu' && name !== 'volumechange')
      )
        return;
      const previous = context.playback.status;
      const failure = context.playback.failure;
      const pendingSeek = context.session.pendingSeek;
      handler();
      settleMediaSeek(context, { interrupted: name === 'seeking' || name === 'waiting' || name === 'error' });
      const changed = previous !== context.playback.status || pendingSeek !== context.session.pendingSeek;
      if (name === 'timeupdate' && !changed) return;
      if (changed || failure !== context.playback.failure)
        context.telemetry.lastObservation = -Infinity;
      publishHostState(context);
    };
    video.addEventListener(name, listener);
    context.lifecycle.listeners.push(() => video.removeEventListener(name, listener));
  }
}
