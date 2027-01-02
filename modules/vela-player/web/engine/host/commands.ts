import { fullscreenHost, type PlaybackSound } from '@vela/player-api';
import { readRetries } from './recovery';
import { seekFromCommand, seekPublished } from './command-seek';
import { selectAudioFromCommand, selectSubtitleFromCommand } from './command-tracks';
import { selectQualityFromCommand, switchPathFromCommand } from './command-selection';
import { updateSubtitlePreference } from '../universal/subtitles/preferences';
import type { Command, Failure } from '../model';
import type { HostContext } from './state';
import { playMedia, pauseMedia } from './transport';
import { loadSession } from './session';
import { readPosition, readDuration } from './position';
import { publishHostState, emitHostEvent } from './events';
import { adaptLive, catchUpTarget } from './live';
import { livePaceRate } from '../live-behind';
import { defaultPlaybackSound, readSavedPlaybackSound, saveVolume, pipCapabilities, fullscreenAvailable } from './platform';

export function setSoundPersistence(context: HostContext, persist: boolean) {
  const { surface } = context;
  if (persist === surface.persistSound) return;
  if (!surface.ambient && !surface.shared) {
    // Restoring either source's starting sound must not overwrite the saved film preference.
    surface.persistSound = false;
    applyPlaybackSound(context, persist ? readSavedPlaybackSound() : defaultPlaybackSound);
  }
  surface.persistSound = persist;
}

export function applyPlaybackSound(context: HostContext, sound: PlaybackSound) {
  const { video } = context.surface;
  if (sound.muted === true) {
    video.muted = true;
    context.media.runtime?.setMuted(true);
  }
  if (sound.volume !== undefined) {
    video.volume = sound.volume;
    context.media.runtime?.setVolume(sound.volume);
  }
  if (sound.muted === false) {
    video.muted = false;
    context.media.runtime?.setMuted(false);
  }
  saveVolume(context);
  context.telemetry.lastObservation = -Infinity;
}

export async function executeCommand(context: HostContext, command: Command) {
  if (context.lifecycle.disposed) {
    return { kind: 'action', message: 'Player is disposed', recoverable: false } satisfies Failure;
  }
  let failure: Failure | undefined;
  try {
    switch (command.type) {
      case 'play':
        context.playback.localIntent = 'playing';
        context.playback.wantsPlay = true;
        // Startup applies the latest intent after metadata and the resume seek.
        if (context.media.runtime || context.surface.video.readyState > 0) await playMedia(context);
        break;
      case 'pause':
        context.playback.localIntent = 'paused';
        context.playback.wantsPlay = false;
        pauseMedia(context);
        break;
      case 'retry':
        readRetries.delete(context);
        if (context.session.current)
          await loadSession(context, {
            ...context.session.current,
            position: command.position ?? context.session.pendingSeek?.position ?? context.playback.terminalMedia?.position ?? readPosition(context),
          });
        break;
      case 'switchPath':
        if (!(await switchPathFromCommand(context, command))) {
          return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
        }
        break;
      case 'seekBy': {
        if (!Number.isFinite(command.seconds)) throw new Error('Invalid relative seek');
        const upper = readDuration(context) ?? Infinity;
        failure = await executeCommand(context, {
          id: command.id,
          type: 'seek',
          seconds: Math.max(
            0,
            Math.min(
              upper,
              (context.session.pendingSeek?.position ?? readPosition(context)) + command.seconds,
            ),
          ),
        });
        break;
      }
      case 'seek':
        if (!(await seekFromCommand(context, command))) {
          return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
        }
        break;
      case 'seekPublished':
        await seekPublished(context, command);
        break;
      case 'catchUp': {
        const target = catchUpTarget(context);
        if (target === null) throw new Error('No newer usable live buffer or seekable range');
        failure = await executeCommand(context, { id: command.id, type: 'seek', seconds: target });
        break;
      }
      case 'mute':
        applyPlaybackSound(context, { muted: command.muted ?? !context.surface.video.muted });
        break;
      case 'volume':
        if (!Number.isFinite(command.value) || command.value < 0 || command.value > 1)
          throw new Error('Volume outside 0–1');
        applyPlaybackSound(context, { volume: command.value, ...(command.value > 0 ? { muted: false } : {}) });
        break;
      case 'livePace':
        if (!context.session.current?.live) break;
        context.live.pace = livePaceRate(command.value);
        adaptLive(context);
        break;
      case 'speed':
        if (context.session.current?.live) throw new Error('Live playback speed is managed automatically');
        if (!Number.isFinite(command.value) || command.value < 0.5 || command.value > 2)
          throw new Error('Playback speed must be between 0.5 and 2');
        if (context.media.runtime) {
          if (!context.media.runtime.setSpeed) throw new Error('Playback speed requires an updated runtime');
          await context.media.runtime.setSpeed(command.value);
        } else context.surface.video.playbackRate = command.value;
        context.playback.speed = command.value;
        break;
      case 'subtitleStyle':
        context.tracks.subtitleStyle = updateSubtitlePreference(context.tracks.subtitleStyle, command.value);
        context.tracks.overlay?.setPreferences(context.tracks.subtitleStyle);
        break;
      case 'quality':
        if (!(await selectQualityFromCommand(context, command))) {
          return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
        }
        break;
      case 'audio':
        if (!(await selectAudioFromCommand(context, command))) {
          return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
        }
        break;
      case 'subtitle':
        if (!(await selectSubtitleFromCommand(context, command))) {
          return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
        }
        break;
      // Older shells may still send this. Latency now follows source policy
      // and sustained buffer evidence, never a viewer mode override.
      case 'lowDelay':
        break;
      case 'pip':
        if (!pipCapabilities(context.surface.video, context.playback.status === 'ended', document.pictureInPictureEnabled).pipReady)
          throw new Error('Picture-in-picture is unavailable');
        if (document.pictureInPictureElement === context.surface.video) await document.exitPictureInPicture();
        else if (document.pictureInPictureEnabled && context.surface.video.requestPictureInPicture)
          await context.surface.video.requestPictureInPicture();
        else context.surface.video.webkitSetPresentationMode?.('picture-in-picture');
        break;
      case 'fullscreen': {
        const host = fullscreenHost(context.surface.fullscreenContainer);
        if (!fullscreenAvailable(context)) break;
        if (host) await host.toggle();
        else if (context.surface.video.webkitDisplayingFullscreen)
          context.surface.video.webkitExitFullscreen?.();
        else if (context.surface.video.webkitEnterFullscreen) context.surface.video.webkitEnterFullscreen();
        break;
      }
    }
  } catch (e) {
    if (command.type === 'fullscreen') return { kind: 'action', message: 'Fullscreen request failed', recoverable: true } satisfies Failure;
    if (e instanceof DOMException && e.name === 'AbortError') {
      return { kind: 'action', message: 'Command superseded', recoverable: true } satisfies Failure;
    }
    failure = { kind: 'action', message: e instanceof Error ? e.message : String(e), recoverable: true };
    if (!(command.type === 'seek' && command.liveRecovery)) {
      emitHostEvent(context, { type: 'error', failure });
    }
  }
  publishHostState(context);
  return failure;
}
