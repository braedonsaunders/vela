import { KeplerVideoView, VideoPlayer } from '@amazon-devices/react-native-w3cmedia';
import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import type { Command, Failure, PlaybackPlan, PlaybackSound, SessionCommand, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
import { defaultSubtitlePreferences } from '../../web/engine/universal/subtitles/types';
import { observation } from '../../web/engine/protocol';
import { decodedVideoFrame } from '../../web/engine/first-video-frame';
import { codecFamily } from '../../web/engine/video-info';
import { mediaReference, mediaURL } from './media-access';
import { adaptivePlayer, releaseProbeVideo, type AdaptivePlayer, type ShakaError } from './shaka';
import { fileHlsFallback, mediaTime, qualityForVariant, titleTime, variantForQuality } from './timeline';
import { vegaSound } from './sound';
import { VegaCaptions } from './captions';
import { buildLiveSnapshotFromSeekRange, shakaStartTime } from './live';

type Path = PlaybackPlan['paths'][number];
const titleTrack = (track: PlaybackPlan['audioTracks'][number]) => ({
  id: track.id, label: track.name, language: track.language, codec: track.codec, default: track.default,
  channels: track.channels, forced: track.forced, hearingImpaired: track.hearingImpaired,
});

export function VelaPlayerView(props: VelaPlayerViewProps) {
  const latest = useRef(props);
  latest.current = props;
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active');
  const path = props.plan?.paths.find(path => path.id === props.plan?.selectedPathId);
  const url = appActive && props.active !== false && !props.serverError && path?.readiness === 'ready' ? path.url : undefined;
  const [surface, setSurface] = useState<VideoPlayer | null>(null);
  const engine = useRef<{ command(command: Command): void; updateSound(): void } | null>(null);
  const commandId = useRef(-1);
  const sequence = useRef(0);
  const pauseIntent = useRef<{ session: string; paused: boolean } | null>(null);
  const disposal = useRef(Promise.resolve());
  const refresh = useRef<{ sessionId: string; url: string; at: number } | null>(null);
  const subtitleError = useRef<string | null>(null);
  const [reload, setReload] = useState(0);
  const held = useRef<{ session: string; generation: number; position: number } | null>(null);

  // Amazon Vega media lifecycle requirement: release the W3C VideoPlayer and Shaka instance
  // immediately when the app leaves the foreground, and re-attach cleanly on return.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      setAppActive(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!url || !props.plan || !path) return;
    const initial = props.plan;
    const saved = held.current;
    const startingPosition = saved?.session === initial.sessionId && saved.generation === initial.seekGeneration
      ? saved.position : initial.positionSeconds;
    held.current = null;
    const selectedPath: Path = path;
    if (pauseIntent.current?.session !== initial.sessionId) {
      pauseIntent.current = { session: initial.sessionId, paused: initial.state === 'paused' };
    }
    const pause = pauseIntent.current;
    const hls = path.transport === 'hls';
    const origin = hls ? path.timelineOriginSeconds ?? 0 : 0;
    const video = new VideoPlayer();
    let player: AdaptivePlayer | undefined;
    let initialized = false;
    let disposed = false;
    let ready = false;
    let videoPresented = false;
    const decodedFrame = decodedVideoFrame();
    function noteFrame(event: Parameters<typeof decodedFrame>[0]) {
      if (!hls && (!ready || (seekTarget !== null && Math.abs(video.currentTime - seekTarget) > 1))) return;
      if (!disposed && !videoPresented && decodedFrame(event, video)) {
        videoPresented = true;
        emit();
      }
    }
    let inputSound = latest.current.sound;
    let sound = inputSound;
    const updateSound = (override?: PlaybackSound) => {
      const current = latest.current;
      if (inputSound !== current.sound) {
        inputSound = current.sound;
        sound = inputSound;
      }
      if (override) sound = { ...sound, ...override };
      if (!initialized || disposed) return;
      const settings = vegaSound(sound, !!current.ambient || (!ready && !hls));
      video.muted = settings.muted;
      video.volume = settings.volume;
    };
    let wasBehindLive = false;
    let initialization: Promise<void> | undefined;
    let attachment: Promise<void> | undefined;
    let queuedSeek: { seconds: number; id: number } | undefined;
    let state: Snapshot['state'] = 'loading';
    let failure: Failure | null = null;
    let lastReport = 0;
    let reportedState: Snapshot['state'] | undefined;
    let lockedQuality: string | null = null;
    let seekTarget: number | null = null;
    let renewing: ReturnType<typeof setTimeout> | undefined;
    let fileReady: (() => void) | undefined;
    let fileFailed: ((error: Error) => void) | undefined;
    const currentPlan = () => {
      const current = latest.current.plan;
      return current?.sessionId === initial.sessionId && current.sourceGeneration === initial.sourceGeneration &&
        current.seekGeneration === initial.seekGeneration && current.selectedPathId === initial.selectedPathId ? current : initial;
    };
    const position = () => seekTarget ?? (ready && Number.isFinite(video.currentTime)
      ? titleTime(video.currentTime, origin) : startingPosition);

    function emit(next = state) {
      if (disposed || (failure && next !== 'failed')) return;
      state = next;
      const plan = currentPlan();
      const currentPath = plan.paths.find(option => option.id === selectedPath.id) ?? selectedPath;
      const choices = player?.getVariantTracks() ?? [];
      const active = choices.find(track => track.active);
      const quality = active && qualityForVariant(currentPath, active);
      const renditions = currentPath.qualities.filter(rung => variantForQuality(currentPath, choices, rung.id)).map(rung => ({
        id: rung.id, bandwidth: rung.bitrate, bitrateBps: rung.averageBitrate ?? rung.bitrate, requiredBandwidthBps: rung.bitrate,
        width: rung.width, height: rung.height, codec: codecFamily(rung.videoCodec), mime: selectedPath.mimeType,
      }));
      const playable: Snapshot['playable'] = [];
      const ranges = ready ? video.buffered : undefined;
      for (let index = 0; ranges && index < ranges.length; index++) {
        playable.push({ start: titleTime(ranges.start(index), origin), end: titleTime(ranges.end(index), origin) });
      }
      const at = position();
      const bufferedEnd = playable.find(range => range.start <= at && at < range.end)?.end;
      const selectedSubtitle = plan.subtitleTracks.find(track => track.id === plan.selectedSubtitleTrackId);
      const bandwidth = player?.getStats().estimatedBandwidth;
      const seekRange = ready ? player?.seekRange() : undefined;
      const live = buildLiveSnapshotFromSeekRange(
        plan,
        seekRange,
        origin,
        at,
        Date.now(),
        wasBehindLive,
        state === 'recovering',
      );
      if (live) wasBehindLive = (live.driftSeconds ?? 0) > 3;

      const snapshot: Snapshot = {
        sessionId: plan.sessionId, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
        state, videoPresented, sourceId: plan.selectedPathId, strategy: selectedPath.kind, backend: player ? 'mse' : 'file',
        renditionId: quality?.id ?? null, qualityIds: renditions.map(rung => rung.id), lockedQuality,
        capabilities: { pip: false, fullscreen: false, audioSwitch: Boolean(latest.current.onSessionCommand) },
        audioTracks: plan.audioTracks.map(titleTrack), subtitleTracks: plan.subtitleTracks.map(titleTrack), renditions,
        video: ready && video.videoWidth > 0 && video.videoHeight > 0 && active?.videoCodec ? {
          width: video.videoWidth, height: video.videoHeight, codec: codecFamily(active.videoCodec), dynamicRange: null,
        } : null,
        currentBitrateBps: active?.bandwidth ?? null, requiredBandwidthBps: quality?.bitrate ?? null,
        bufferAheadSeconds: bufferedEnd === undefined ? null : bufferedEnd - at,
        throughputHistory: [], speed: 1, speeds: [1], pendingSubtitleTrackId: null, chapters: plan.chapters,
        subtitleError: subtitleError.current, subtitleStyle: defaultSubtitlePreferences, subtitleStyleAvailable: false, live,
        // Startup suppression is temporary and must not become the watch's saved sound.
        seekTarget, waiting: state === 'buffering' || state === 'loading', ...vegaSound(sound, !!latest.current.ambient),
        preparation: state === 'loading' ? 'media-metadata' : null, position: at,
        duration: plan.live ? null : (plan.durationSeconds ?? (Number.isFinite(video.duration) ? titleTime(video.duration, origin) : null)),
        playable, throughputBps: bandwidth !== undefined && bandwidth > 0 ? bandwidth : null, droppedFrames: null, totalFrames: null,
        audioTrackIds: plan.audioTracks.map(track => track.id), audioTrackId: ready ? plan.selectedAudioTrackId ?? null : null,
        pendingAudioTrackId: null, subtitleTrackId: ready && !subtitleError.current ? selectedSubtitle?.id ?? null : null,
        subtitleClientOnly: Boolean(selectedSubtitle?.delivery?.kind === 'external' || subtitleError.current), failure,
      };
      latest.current.onSnapshot?.(snapshot);
      // Keep a paused or rebuffering session alive, including during MSE reads.
      if (latest.current.ambient || (state === 'ended' && reportedState === 'ended')) return;
      const now = Date.now();
      if (now - lastReport < 1000 && reportedState === state) return;
      const report = observation(snapshot, ++sequence.current);
      if (!ready && report) delete report.subtitleTrackId;
      if (report) latest.current.onObservation?.({ sessionId: plan.sessionId, observation: report });
      lastReport = now;
      reportedState = state;
    }

    function fail(kind: Failure['kind'], message: string) {
      if (disposed || failure) return;
      failure = { kind, message, recoverable: kind === 'source' || kind === 'network' };
      emit('failed');
      latest.current.onError?.(failure);
    }

    function savePosition() {
      if (!initial.live) {
        held.current = { session: initial.sessionId, generation: initial.seekGeneration, position: position() };
      }
    }

    function retry() {
      savePosition();
      setReload(value => value + 1);
    }

    function recover(error?: ShakaError) {
      if (disposed || failure || renewing) return;
      const value = error?.category === 1 ? error.data?.[1] : undefined;
      const status = typeof value === 'number' && value >= 400 && value <= 599 ? value : undefined;
      if ((status === 401 || status === 403 || status === 410) && latest.current.onSessionRefresh &&
          (refresh.current?.sessionId !== initial.sessionId || refresh.current.url !== url || Date.now() - refresh.current.at >= 15_000)) {
        refresh.current = { sessionId: initial.sessionId, url: url!, at: Date.now() };
        savePosition();
        emit('recovering');
        latest.current.onSessionRefresh({ sessionId: initial.sessionId });
        // A renewed URL replaces this effect. An unchanged plan gets one fresh
        // attach at the held position before handing recovery to the host.
        renewing = setTimeout(retry, 2500);
        return;
      }
      fail(error?.category === 1 ? 'network' : 'source',
        status ? `Vega media request failed (HTTP ${status})` : 'Vega could not play the selected media');
    }

    function seekPresented() {
      if (!ready) return;
      // Vega can report seeked on the pre-seek frame in URL mode. Hold the
      // resume point until the native clock reaches the requested position.
      if (selectedPath.transport === 'file' && seekTarget !== null &&
          Math.abs(video.currentTime - seekTarget) > 1) return;
      seekTarget = null;
      emit(pause.paused ? 'paused' : video.paused || video.seeking ? 'buffering' : 'playing');
    }

    const listeners = {
      loadedmetadata: () => fileReady?.(),
      loadeddata: () => noteFrame('loadeddata'),
      playing: () => { if (ready && seekTarget === null) emit('playing'); },
      waiting: () => { if (ready && !pause.paused) emit('buffering'); },
      pause: () => { if (ready && pause.paused) emit('paused'); },
      seeking: () => {
        noteFrame('seeking');
        if (ready && !pause.paused) emit('buffering');
      },
      seeked: () => { noteFrame('seeked'); seekPresented(); },
      timeupdate: () => {
        noteFrame('timeupdate');
        if (!ready) return;
        if (selectedPath.transport === 'file' && seekTarget !== null) seekPresented();
        else emit();
      },
      ended: () => { seekTarget = null; emit('ended'); },
      error: () => { fileFailed?.(new Error('File load failed')); recover(); },
    };

    function send(kind: Pick<Extract<SessionCommand, { kind: 'seek' }>, 'kind' | 'positionSeconds'> |
      Pick<Extract<SessionCommand, { kind: 'tracks' }>, 'kind' | 'audioTrackId' | 'subtitleTrackId'> |
      { kind: 'goLive' } |
      { kind: 'switch'; pathId: string; atSeconds: number }, id: number) {
      const session = currentPlan();
      if (!latest.current.onSessionCommand) throw new Error('The playback session cannot accept this change');
      latest.current.onSessionCommand({
        sessionId: session.sessionId,
        command: { ...kind, sourceGeneration: session.sourceGeneration, seekGeneration: session.seekGeneration,
          idempotencyKey: `vega:${session.sessionId}:${session.sourceGeneration}:${session.seekGeneration}:${id}` },
      });
    }

    function seek(seconds: number, id: number) {
      if (!Number.isFinite(seconds)) throw new Error('Invalid seek position');
      const plan = currentPlan();
      const range = ready ? player?.seekRange() : undefined;
      const minBound = plan.live?.windowStartSeconds ?? (range && range.end > range.start ? titleTime(range.start, origin) : 0);
      const maxBound = plan.live
        ? (range && range.end > range.start ? titleTime(range.end, origin) : (plan.live.liveEdgeSeconds ?? Infinity))
        : (plan.durationSeconds ?? Infinity);
      const target = Math.min(maxBound, Math.max(minBound, seconds));
      if (!ready) {
        queuedSeek = { seconds: target, id };
        return;
      }
      const local = mediaTime(target, origin);
      if (target < origin || (range && range.end > range.start && (local < range.start || local > range.end))) {
        send({ kind: 'seek', positionSeconds: target }, id);
        return;
      }
      if (Math.abs(video.currentTime - local) < 0.05) return;
      seekTarget = target;
      try { video.currentTime = local; } catch (error) { seekTarget = null; throw error; }
      emit(pause.paused ? 'paused' : 'buffering');
    }

    engine.current = {
      updateSound,
      command(command) {
        void (async () => {
          try {
            const plan = currentPlan();
            switch (command.type) {
              case 'play':
                pause.paused = false;
                if (ready) await video.play();
                break;
              case 'pause':
                pause.paused = true;
                if (ready) video.pause();
                emit('paused');
                break;
              case 'seek': seek(command.seconds, command.id); break;
              case 'seekBy': seek(position() + command.seconds, command.id); break;
              case 'catchUp': {
                if ((plan.live?.timeshift || plan.live?.mode === 'startOver') && latest.current.onSessionCommand) {
                  pause.paused = false;
                  send({ kind: 'goLive' }, command.id);
                  break;
                }
                const range = ready ? player?.seekRange() : undefined;
                if (range && range.end > range.start) {
                  const targetLocal = Math.max(range.start, range.end - 2);
                  seekTarget = titleTime(targetLocal, origin);
                  video.currentTime = targetLocal;
                  pause.paused = false;
                  await video.play();
                  emit('buffering');
                }
                break;
              }
              case 'audio':
                if (!plan.audioTracks.some(track => track.id === command.trackId)) throw new Error('Audio track is no longer offered');
                send({ kind: 'tracks', audioTrackId: command.trackId }, command.id);
                break;
              case 'subtitle':
                if (command.trackId !== null && !plan.subtitleTracks.some(track => track.id === command.trackId)) {
                  throw new Error('Subtitle track is no longer offered');
                }
                send({ kind: 'tracks', subtitleTrackId: command.trackId }, command.id);
                break;
              case 'switchPath':
                send({ kind: 'switch', pathId: command.pathId, atSeconds: position() }, command.id);
                break;
              case 'quality': {
                const id = command.renditionId;
                if (id?.startsWith('path:')) {
                  send({ kind: 'switch', pathId: id.slice(5), atSeconds: position() }, command.id);
                  break;
                }
                const currentPath = plan.paths.find(option => option.id === selectedPath.id) ?? selectedPath;
                const track = variantForQuality(currentPath, player?.getVariantTracks() ?? [], id);
                if (id && !track) throw new Error('Quality is no longer offered');
                player?.configure({ abr: { enabled: id === null } });
                if (track) player?.selectVariantTrack(track, true, 0);
                lockedQuality = id;
                emit();
                break;
              }
              case 'retry': retry(); break;
              case 'mute':
                updateSound({ muted: command.muted ?? !vegaSound(sound, false).muted });
                emit();
                break;
              case 'volume':
                updateSound({ volume: command.value });
                emit();
                break;
              default: throw new Error('This control is unavailable on Vega');
            }
            if (!disposed) latest.current.onCommand?.({ id: command.id, ok: true });
          } catch (error) {
            if (!disposed) latest.current.onCommand?.({ id: command.id, ok: false,
              failure: { kind: 'action', message: 'Vega could not apply the selected playback control', recoverable: false } });
          }
        })();
      },
    };

    const prior = disposal.current;
    void (async () => {
      await prior;
      if (disposed) return;
      const reference = mediaReference(url);
      if (path.transport === 'file' && reference.protocol !== 'https:') {
        // On-device URL mode rejects cleartext URIs in the native media service.
        const fallback = fileHlsFallback(initial, path);
        if (!fallback || !latest.current.onSessionCommand) {
          fail('unsupported', 'Vega requires HTTPS for progressive playback');
          return;
        }
        emit('recovering');
        send({ kind: 'switch', pathId: fallback.id, atSeconds: startingPosition }, -1);
        renewing = setTimeout(() => fail('source', 'Vega could not switch this file to HLS'), 15_000);
        return;
      }
      const source = path.transport === 'hls' ? reference.href : await mediaURL(url);
      if (disposed) return;
      initialization = video.initialize().then(() => { initialized = true; });
      await initialization;
      if (disposed) return;
      updateSound();
      for (const [event, listener] of Object.entries(listeners)) video.addEventListener(event, listener);
      setSurface(video);
      emit();
      const begin = mediaTime(startingPosition, origin);
      const loadStart = shakaStartTime(initial, startingPosition, origin);
      let progressivePlay: Promise<void> | undefined;
      if (hls) {
        const audio = initial.audioTracks.find(track => track.id === initial.selectedAudioTrackId);
        const liveOptions = initial.live ? {
          lowDelay: initial.live.mode === 'low-delay' || initial.livePolicy?.latencyProfile === 'low',
          targetLatencySeconds: initial.livePolicy?.targetLatencySeconds,
        } : undefined;
        player = adaptivePlayer(video, audio, liveOptions);
        player.addEventListener('error', event => { if (event.detail?.severity === 2) recover(event.detail); });
        player.addEventListener('adaptation', () => emit());
        player.addEventListener('variantchanged', () => emit());
        attachment = player.attach(video);
        await attachment;
        if (disposed) return;
        await player.load(source, loadStart, 'application/x-mpegurl');
      } else {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => fileFailed?.(new Error('File metadata timed out')), 15_000);
          fileReady = () => { clearTimeout(timeout); fileReady = undefined; fileFailed = undefined; resolve(); };
          fileFailed = error => { clearTimeout(timeout); fileReady = undefined; fileFailed = undefined; reject(error); };
          video.src = source;
          // URL mode can defer the native read until play() is requested.
          // Request it muted, then apply the resume position at metadata.
          const play = video.play();
          progressivePlay = play;
          void play.catch(error => fileFailed?.(error));
        });
        if (begin > 0 && !disposed) {
          seekTarget = startingPosition;
          video.currentTime = begin;
        }
      }
      if (disposed) return;
      ready = true;
      if (pause.paused) video.pause();
      if (!hls && seekTarget === null) noteFrame('loadeddata');
      updateSound();
      if (queuedSeek) seek(queuedSeek.seconds, queuedSeek.id);
      if (pause.paused) {
        emit('paused');
      } else {
        emit('buffering');
        await (progressivePlay ?? video.play());
        if ((state as Snapshot['state']) === 'buffering' && seekTarget === null && !video.paused && !video.seeking && video.readyState >= 3) emit('playing');
      }
    })().catch(error => recover(error));
    const tick = setInterval(() => { if (initialized && !failure && !renewing) emit(); }, 1000);
    return () => {
      savePosition();
      disposed = true;
      clearTimeout(renewing);
      clearInterval(tick);
      engine.current = null;
      setSurface(null);
      fileFailed?.(new Error('File closed'));
      disposal.current = (async () => {
        await initialization?.catch(() => undefined);
        if (initialized) {
          for (const [event, listener] of Object.entries(listeners)) video.removeEventListener(event, listener);
          video.pause();
        }
        await attachment?.catch(() => undefined);
        await player?.destroy().catch(() => undefined);
        releaseProbeVideo(video);
        if (initialized) await video.deinitialize().catch(() => undefined);
      })().catch(() => undefined);
    };
  }, [url, props.plan?.sessionId, props.plan?.sourceGeneration, props.plan?.seekGeneration, path?.id,
    path?.timelineOriginSeconds, props.plan?.selectedAudioTrackId, reload]);

  useEffect(() => {
    const command = props.command;
    if (!surface || !engine.current || !command || command.id <= commandId.current) return;
    commandId.current = command.id;
    engine.current.command(command);
  }, [surface, props.command]);

  useEffect(() => {
    engine.current?.updateSound();
  }, [props.ambient, props.sound]);

  return <View style={props.style}>{surface && (
    <>
      <KeplerVideoView videoPlayer={surface} showControls={false} showCaptions={false}
        style={StyleSheet.absoluteFill} scalingmode={props.videoFill ? 'fill' : 'fit'} />
      <VegaCaptions player={surface} plan={props.plan} origin={path?.transport === 'hls' ? path.timelineOriginSeconds ?? 0 : 0} insets={props.captionInsets}
        onError={message => { subtitleError.current = message; }} />
    </>
  )}</View>;
}
