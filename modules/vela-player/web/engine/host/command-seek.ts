import type { Command } from '../model';
import type { HostContext } from './state';
import { nativeSeekTime, readDuration } from './position';
import { requestSeek } from './authorizations';
import { activateSource } from './media';
import { publishHostState } from './events';
import { resetProgress } from './watchdog';
import { playMedia } from './transport';
import { nativeLiveStart } from './live-join';

export async function seekPublished(context: HostContext, command: Extract<Command, { type: 'seekPublished' }>) {
  const token = context.session.controller.token();
  const source = context.media.source;
  if (!source || source.id !== command.pathId || token.source !== command.sourceGeneration ||
      token.seek !== command.seekGeneration || !Number.isFinite(command.seconds)) {
    throw new Error('Playback source changed');
  }
  const seconds = command.seconds;
  const runtime = context.media.runtime;
  const pipeline = context.media.pipeline;
  const pending = { position: seconds, startedAt: performance.now(), authorized: true, published: !runtime,
    commandId: command.id, placed: !pipeline };
  if (!runtime && pipeline && !pipeline.seekPublished(seconds, () => {
    pending.placed = true;
    if (context.session.controller.current(token) && context.media.pipeline === pipeline && context.playback.wantsPlay)
      void playMedia(context);
  })) throw new Error('Published position is unavailable on the active playlist');
  context.session.clampedSeekId = undefined;
  context.session.pendingSeek = pending;
  resetProgress(context, seconds);
  publishHostState(context, true);
  if (context.tracks.overlay)
    void context.tracks.overlay.seek(seconds, ++context.tracks.overlayEpoch).catch(() => {});
  if (runtime) {
    await runtime.seek(seconds);
    if (context.session.controller.current(token) && context.media.runtime === runtime) {
      if (context.playback.wantsPlay) runtime.resume();
      context.session.pendingSeek = undefined;
      context.playback.status = runtime.readout.state;
    }
  } else if (!pipeline) {
    context.surface.video.currentTime = nativeSeekTime(seconds, context.media.nativeOrigin);
    if (context.playback.wantsPlay) void playMedia(context);
  }
  publishHostState(context);
}
export async function seekFromCommand(
  context: HostContext,
  command: Extract<
    Command,
    {
      type: 'seek';
    }
  >,
) {
  if (
    !Number.isFinite(command.seconds) ||
    command.seconds < 0 ||
    (readDuration(context) !== null && command.seconds > readDuration(context)!)
  )
    throw new Error('Seek outside media timeline');
  if (command.liveRecovery && context.media.backend === 'native-hls') {
    const video = context.surface.video;
    const at = nativeLiveStart(nativeSeekTime(command.seconds, context.media.nativeOrigin), video.seekable);
    if (at !== null) {
      resetProgress(context, at + context.media.nativeOrigin);
      video.currentTime = at;
      if (context.playback.wantsPlay) void playMedia(context);
    }
    return true;
  }
  if (command.liveRecovery && context.media.pipeline && context.media.source) {
    const token = context.session.controller.token();
    await seekPublished(context, { type: 'seekPublished', id: command.id, seconds: command.seconds,
      sourceGeneration: token.source, seekGeneration: token.seek, pathId: context.media.source.id });
    return true;
  }
  if (context.session.current?.live && context.media.runtime?.live) {
    const original = context.media.runtime;
    const bounds = original.live;
    if (!bounds) throw new Error('Live source was retired');
    if (command.seconds < bounds.startSeconds || command.seconds >= bounds.edgeSeconds)
      throw new Error('Seek is outside the retained live window');
    const token = context.session.controller.token();
    context.session.pendingSeek = {
      position: command.seconds,
      startedAt: performance.now(),
      authorized: true,
    };
    context.playback.status = 'buffering';
    publishHostState(context, true);
    resetProgress(context, command.seconds);
    if (context.tracks.overlay)
      void context.tracks.overlay.seek(command.seconds, ++context.tracks.overlayEpoch).catch(() => {});
    await original.seek(command.seconds);
    if (context.session.controller.current(token) && context.media.runtime === original) {
      resetProgress(context, original.position);
      context.session.pendingSeek = undefined;
      context.playback.status = original.readout.state;
    }
    return true;
  }
  if (command.local && !context.media.runtime && context.media.source && !context.session.pendingSeek) {
    const video = context.surface.video;
    const target = command.seconds - context.media.nativeOrigin;
    const ranges = video.buffered;
    if (Array.from({ length: ranges.length }, (_, i) => i)
      .some(i => target >= ranges.start(i) && target < ranges.end(i))) {
      resetProgress(context, command.seconds);
      if (context.tracks.overlay)
        void context.tracks.overlay.seek(command.seconds, ++context.tracks.overlayEpoch).catch(() => {});
      // Buffered native seeks can land before WebKit publishes a seeking snapshot.
      // Report the intent so the session can recover a stall at the landed position.
      context.session.pendingSeek = { position: command.seconds, startedAt: performance.now(), authorized: true };
      try {
        publishHostState(context, true);
        video.currentTime = target;
      } finally {
        context.session.pendingSeek = undefined;
      }
      return true;
    }
  }
  if (context.session.current?.serverControlled) {
    requestSeek(context, command.seconds);
    return true;
  }
  const token = context.session.controller.changeSeek();
  resetProgress(context, command.seconds);
  if (context.media.runtime) {
    const original = context.media.runtime;
    context.media.runtimeGeneration = token;
    context.session.pendingSeek = {
      position: command.seconds,
      startedAt: performance.now(),
      authorized: true,
    };
    publishHostState(context, true);
    if (context.tracks.overlay)
      void context.tracks.overlay.seek(command.seconds, ++context.tracks.overlayEpoch).catch(() => {});
    await original.seek(command.seconds);
    if (context.session.controller.current(token) && context.media.runtime === original) {
      resetProgress(context, original.position);
      context.session.pendingSeek = undefined;
      context.playback.status = original.readout.state;
    }
  } else if (context.media.backend === 'mse' && context.media.source)
    await activateSource(context, context.media.source, command.seconds, false, true);
  else context.surface.video.currentTime = nativeSeekTime(command.seconds, context.media.nativeOrigin);
  return true;
}
