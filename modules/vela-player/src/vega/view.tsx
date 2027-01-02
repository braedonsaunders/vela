import { KeplerVideoView, VideoPlayer } from '@amazon-devices/react-native-w3cmedia';
import { livePaceRate } from '../../web/engine/live-behind';
import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { randomId } from '@vela/core';
import type { Command, Failure, PlaybackPlan, PlaybackSound, RecoveryRefusal, SessionCommand, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
import { updateSubtitlePreference } from '../../web/engine/universal/subtitles/preferences';
import { vegaCaptionDocument } from './caption-window';
import { defaultSubtitlePreferences } from '../../web/engine/universal/subtitles/types';
import { SeekLanding } from '../../web/engine/seek-landing';
import { observation } from '../../web/engine/protocol';
import { decodedVideoFrame } from '../../web/engine/first-video-frame';
import { codecFamily } from '../../web/engine/video-info';
import { mediaReference, mediaURL } from './media-access';
import { adaptivePlayer, releaseProbeVideo, type AdaptivePlayer, type ShakaError } from './shaka';
import { fileHlsFallback, fileOpenTimeout, mediaTime, pictureFacts, pictureSize, qualityForVariant, runningMediaTime, titleTime, variantForQuality } from './timeline';
import { vegaSound } from './sound';
import { VegaCaptions } from './captions';
import { buildLiveSnapshotFromSeekRange, shakaStartTime } from './live';
import { createVegaControlsClock } from './controls-clock';
import { trackVegaDisposal, vegaDisposalOf } from './disposal';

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
  const [surface, setSurface] = useState<{ video: VideoPlayer; position(): number } | null>(null);
  const [captionSeek, setCaptionSeek] = useState(0);
  const subtitleTiming = useRef(defaultSubtitlePreferences);
  const [captionDelay, setCaptionDelay] = useState(0);
  const engine = useRef<{ command(command: Command): void; updateSound(): void; updateRecovery(result?: RecoveryRefusal): void } | null>(null);
  const commandId = useRef(-1);
  const sequence = useRef(0);
  const pauseIntent = useRef<{ session: string; paused: boolean } | null>(null);
  const recovery = useRef({ sessionId: '', attempted: new Set<string>(), prepared: false });
  const disposal = useRef(Promise.resolve());
  const refresh = useRef<{ sessionId: string; url: string; at: number } | null>(null);
  const lostOriginal = useRef<{ sessionId: string; sourceGeneration: number } | null>(null);
  const subtitleError = useRef<string | null>(null);
  const [reload, setReload] = useState(0);
  const loadedSession = useRef<string | undefined>(undefined);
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
    if (recovery.current.sessionId !== initial.sessionId)
      recovery.current = { sessionId: initial.sessionId, attempted: new Set(), prepared: false };
    const attempts = recovery.current;
    const originalRefreshPending = () => lostOriginal.current?.sessionId === initial.sessionId &&
      lostOriginal.current.sourceGeneration === initial.sourceGeneration;
    if (originalRefreshPending()) return;
    let controlsClock: ReturnType<typeof createVegaControlsClock> | undefined;
    const saved = held.current;
    const localRetry = saved?.session === initial.sessionId && saved.generation === initial.seekGeneration;
    const startingPosition = localRetry ? saved.position : initial.positionSeconds;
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
      if (!hls && !ready) return;
      if (!disposed && !videoPresented && decodedFrame(event, pictureFacts(video), hls ? null : seekTarget)) {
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
    const firstLoad = loadedSession.current !== initial.sessionId;
    const loadStart = shakaStartTime(initial, startingPosition, origin, firstLoad, localRetry);
    let seekTarget: number | null = hls && loadStart !== null ? startingPosition : null;
    let publishedSeekId: number | undefined;
    let clampedSeekId: number | undefined;
    let waitingAt: number | undefined;
    let previousMediaTime: number | undefined;
    let lastAdvance = -Infinity;
    const landing = new SeekLanding();
    let renewing: ReturnType<typeof setTimeout> | undefined;
    let pendingRecovery: { command: SessionCommand; sessionId: string } | undefined;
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
      if (disposed || (failure && next !== 'failed') || (originalRefreshPending() && next !== 'recovering')) return;
      state = publishedSeekId !== undefined && seekTarget !== null && (next === 'playing' || next === 'paused')
        ? 'buffering' : next;
      const plan = currentPlan();
      const currentPath = plan.paths.find(option => option.id === selectedPath.id) ?? selectedPath;
      const choices = player?.getVariantTracks() ?? [];
      const active = choices.find(track => track.active);
      const quality = active && qualityForVariant(currentPath, active);
      const picture = ready ? pictureSize(video, active) : null;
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
      wasBehindLive = live?.canCatchUp === true && plan.live?.mode !== 'startOver';

      const snapshot: Snapshot = {
        sessionId: plan.sessionId, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration,
        state, videoPresented, sourceId: plan.selectedPathId, strategy: ready ? selectedPath.kind : null, backend: player ? 'mse' : 'file',
        renditionId: quality?.id ?? null, qualityIds: renditions.map(rung => rung.id), lockedQuality,
        capabilities: { pip: false, fullscreen: false, audioSwitch: Boolean(latest.current.onSessionCommand), publishedSeek: ready },
        audioTracks: plan.audioTracks.map(titleTrack), subtitleTracks: plan.subtitleTracks.map(titleTrack), renditions,
        video: picture && active?.videoCodec ? {
          ...picture, codec: codecFamily(active.videoCodec), dynamicRange: null,
        } : null,
        currentBitrateBps: active?.bandwidth ?? null, requiredBandwidthBps: quality?.bitrate ?? null,
        bufferAheadSeconds: bufferedEnd === undefined ? (ready && plan.live ? 0 : null) : bufferedEnd - at,
        throughputHistory: [], speed: 1, speeds: [1], pendingSubtitleTrackId: null, chapters: plan.chapters,
        subtitleError: subtitleError.current, subtitleStyle: vegaCaptionDocument(plan) ? subtitleTiming.current : null, subtitleStyleAvailable: false, live,
        // Startup suppression is temporary and must not become the watch's saved sound.
        seekTarget, waiting: state === 'buffering' || state === 'loading', ...vegaSound(sound, !!latest.current.ambient),
        preparation: state === 'loading' ? 'media-metadata' : null, position: at,
        duration: plan.live ? null : (plan.durationSeconds ?? (Number.isFinite(video.duration) ? titleTime(video.duration, origin) : null)),
        playable, localSeekRanges: playable, throughputBps: bandwidth !== undefined && bandwidth > 0 ? bandwidth : null, droppedFrames: null, totalFrames: null,
        audioTrackIds: plan.audioTracks.map(track => track.id), audioTrackId: ready ? plan.selectedAudioTrackId ?? null : null,
        pendingAudioTrackId: null, subtitleTrackId: ready && !subtitleError.current ? selectedSubtitle?.id ?? null : null,
        subtitleClientOnly: Boolean(selectedSubtitle?.delivery?.kind === 'external' || subtitleError.current), failure,
      };
      if (!latest.current.ambient && !latest.current.preroll) {
        controlsClock ??= createVegaControlsClock(initial.sessionId, initial.sourceGeneration);
        controlsClock.publish(snapshot);
      } else if (controlsClock) {
        controlsClock.close();
        controlsClock = undefined;
      }
      latest.current.onSnapshot?.(snapshot);
      // Keep a paused or rebuffering session alive, including during MSE reads.
      if (latest.current.ambient || (state === 'ended' && reportedState === 'ended')) return;
      const now = Date.now();
      if (now - lastReport < 1000 && reportedState === state) return;
      const report = observation(snapshot, ++sequence.current);
      if (!ready && report) delete report.subtitleTrackId;
      if (report) latest.current.onObservation?.({ sessionId: plan.sessionId, observation: report, clampedSeekId });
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
      if (ready || (!initial.live && !initial.channelId)) {
        held.current = { session: initial.sessionId, generation: initial.seekGeneration, position: position() };
      }
    }

    let retryPosition: number | undefined;
    function retry(at?: number) {
      retryPosition = at;
      if (at !== undefined) held.current = { session: initial.sessionId, generation: currentPlan().seekGeneration, position: at };
      else savePosition();
      setReload(value => value + 1);
    }

    function logMediaError(details: Record<string, number | string | undefined>) {
      console.warn('Vega playback media error', {
        sessionId: initial.sessionId, sourceGeneration: initial.sourceGeneration, seekGeneration: initial.seekGeneration,
        transport: selectedPath.transport, position: position(), ...details,
      });
    }

    function recover(error?: ShakaError) {
      if (disposed || failure || renewing || originalRefreshPending()) return;
      const value = error?.category === 1 ? error.data?.[1] : undefined;
      const status = typeof value === 'number' && value >= 400 && value <= 599 ? value : undefined;
      if (typeof error?.code === 'number') logMediaError({ shakaCode: error.code, category: error.category, status });
      if ((status === 401 || status === 403 || status === 410) && latest.current.onSessionRefresh &&
          (refresh.current?.sessionId !== initial.sessionId || refresh.current.url !== url || Date.now() - refresh.current.at >= 15_000)) {
        refresh.current = { sessionId: initial.sessionId, url: url!, at: Date.now() };
        savePosition();
        emit('recovering');
        latest.current.onSessionRefresh({ sessionId: initial.sessionId });
        // A renewed URL replaces this effect. An unchanged plan gets one fresh
        // attach at the held position before handing recovery to the host.
        renewing = setTimeout(() => retry(), 2500);
        return;
      }
      fail(error?.category === 1 ? 'network' : 'source',
        status ? `Vega media request failed (HTTP ${status})` : 'Vega could not play the selected media');
    }

    function seekPresented() {
      if (seekTarget === null) return false;
      const target = mediaTime(seekTarget, origin);
      const advancing = runningMediaTime(video) !== undefined && performance.now() - lastAdvance < 1500;
      const playable = ready && !video.seeking && !video.error &&
        (pause.paused ? video.paused && video.readyState >= 2
          : !video.paused && waitingAt === undefined && (video.readyState >= 3 || advancing));
      if (!landing.sample(video.currentTime, target, playable)) return false;
      if (Math.abs(titleTime(video.currentTime, origin) - seekTarget) >= 1) {
        clampedSeekId = publishedSeekId;
        setCaptionSeek(revision => revision + 1);
      }
      seekTarget = null;
      if (publishedSeekId !== undefined) lastReport = -Infinity;
      publishedSeekId = undefined;
      emit(pause.paused ? 'paused' : playable ? 'playing' : 'buffering');
      return true;
    }

    function placeSeek(target: number, commandId?: number) {
      const previousTarget = seekTarget;
      const previousId = publishedSeekId;
      seekTarget = target;
      publishedSeekId = commandId;
      clampedSeekId = undefined;
      landing.reset();
      previousMediaTime = undefined;
      lastAdvance = -Infinity;
      if (commandId !== undefined) lastReport = -Infinity;
      try { video.currentTime = mediaTime(target, origin); }
      catch (error) {
        seekTarget = previousTarget;
        publishedSeekId = previousId;
        throw error;
      }
      setCaptionSeek(revision => revision + 1);
      if (seekTarget !== null) emit(pause.paused && commandId === undefined ? 'paused' : 'buffering');
    }

    function samplePlayback() {
      if (!ready) return;
      const current = runningMediaTime(video);
      const advanced = current !== undefined && previousMediaTime !== undefined && current > previousMediaTime;
      previousMediaTime = current;
      if (advanced) {
        lastAdvance = performance.now();
        waitingAt = undefined;
        noteFrame('timeupdate');
      }
      if (!seekPresented()) emit(advanced && seekTarget === null && state === 'buffering' ? 'playing' : state);
    }

    const listeners = {
      loadedmetadata: () => fileReady?.(),
      loadeddata: () => noteFrame('loadeddata'),
      playing: () => {
        waitingAt = undefined;
        if (ready && !seekPresented() && seekTarget === null) emit('playing');
      },
      waiting: () => {
        waitingAt = video.currentTime;
        lastAdvance = -Infinity;
        landing.reset();
        if (ready && !pause.paused) emit('buffering');
      },
      pause: () => { if (ready && pause.paused && !seekPresented()) emit('paused'); },
      seeking: () => {
        landing.reset();
        previousMediaTime = undefined;
        lastAdvance = -Infinity;
        noteFrame('seeking');
        if (ready && !pause.paused) emit('buffering');
      },
      seeked: () => { noteFrame('seeked'); if (!seekPresented()) emit(); },
      timeupdate: () => {
        noteFrame('timeupdate');
        samplePlayback();
      },
      ended: () => { seekTarget = null; publishedSeekId = undefined; emit('ended'); },
      error: () => {
        if (disposed) return;
        logMediaError({ nativeCode: video.error?.code });
        if (fileFailed) fileFailed(new Error('File load failed'));
        else recover();
      },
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

    function requestFileRecovery(smaller: string[] = []) {
      const onSessionCommand = latest.current.onSessionCommand;
      if (!onSessionCommand) return false;
      const plan = currentPlan();
      const path = fileHlsFallback(plan, selectedPath, attempts.attempted, smaller);
      let fields: { kind: 'switch'; pathId: string; atSeconds: number } | { kind: 'prepare-fallback'; maxBitrate: number };
      if (path) {
        attempts.attempted.add(path.id);
        fields = { kind: 'switch', pathId: path.id, atSeconds: startingPosition };
      } else if (!attempts.prepared && plan.fallback?.state === 'idle') {
        attempts.prepared = true;
        fields = { kind: 'prepare-fallback', maxBitrate: 20_000_000 };
      } else return false;
      pendingRecovery = { sessionId: plan.sessionId, command: {
        ...fields, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration, idempotencyKey: randomId(),
      } };
      emit('recovering');
      renewing = setTimeout(() => {
        pendingRecovery = undefined;
        fail('source', 'Vega could not switch this file to HLS');
      }, 15_000);
      onSessionCommand({ ...pendingRecovery, recovery: true });
      return true;
    }

    function updateRecovery(result?: RecoveryRefusal) {
      const pending = pendingRecovery;
      const plan = latest.current.plan;
      if (disposed || !pending || !plan || plan.sessionId !== pending.sessionId ||
          plan.sourceGeneration !== pending.command.sourceGeneration || plan.seekGeneration !== pending.command.seekGeneration ||
          plan.selectedPathId !== selectedPath.id || plan.state === 'ended') return;
      const refused = result?.sessionId === pending.sessionId && result.idempotencyKey === pending.command.idempotencyKey &&
        result.sourceGeneration === pending.command.sourceGeneration && result.seekGeneration === pending.command.seekGeneration;
      const preparing = pending.command.kind === 'prepare-fallback';
      const fallback = plan.fallback?.state;
      if (!refused && (!preparing || fallback === 'idle' || fallback === 'preparing')) return;
      clearTimeout(renewing);
      renewing = undefined;
      pendingRecovery = undefined;
      if (refused ? !preparing && requestFileRecovery(result.smallerPathIds) : fallback === 'ready' && requestFileRecovery()) return;
      fail('unsupported', 'Vega could not switch this file to HLS');
    }

    function seek(seconds: number, id: number, preferBuffer = false, liveRecovery = false) {
      if (!Number.isFinite(seconds)) throw new Error('Invalid seek position');
      const plan = currentPlan();
      const range = ready ? player?.seekRange() : undefined;
      const minBound = plan.live?.windowStartSeconds ?? (range && range.end > range.start ? titleTime(range.start, origin) : 0);
      const maxBound = plan.live
        ? (range && range.end > range.start ? titleTime(range.end, origin) : (plan.live.liveEdgeSeconds ?? Infinity))
        : (plan.durationSeconds ?? Infinity);
      const target = Math.min(maxBound, Math.max(minBound, seconds));
      if (liveRecovery && (!range || !(range.end > range.start))) return;
      if (!ready) {
        queuedSeek = { seconds: target, id };
        return;
      }
      const local = mediaTime(target, origin);
      const buffered = preferBuffer && Array.from({ length: video.buffered.length }, (_, i) => i)
        .some(i => local >= video.buffered.start(i) && local < video.buffered.end(i));
      if (!buffered && (target < origin || (range && range.end > range.start && (local < range.start || local > range.end)))) {
        if (!liveRecovery) send({ kind: 'seek', positionSeconds: target }, id);
        return;
      }
      if (Math.abs(video.currentTime - local) < 0.05) return;
      placeSeek(target);
    }

    engine.current = {
      updateRecovery,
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
              case 'seek': seek(command.seconds, command.id, command.local, command.liveRecovery); break;
              case 'seekPublished':
                if (plan.sourceGeneration !== command.sourceGeneration || plan.seekGeneration !== command.seekGeneration ||
                    plan.selectedPathId !== command.pathId || !Number.isFinite(command.seconds) || !ready)
                  throw new Error('Playback source changed');
                placeSeek(command.seconds, command.id);
                break;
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
                  pause.paused = false;
                  placeSeek(titleTime(targetLocal, origin));
                  await video.play();
                  emit('buffering');
                }
                break;
              }
              case 'livePace':
                if (plan.live && ready) video.playbackRate = livePaceRate(command.value);
                break;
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
              case 'subtitleStyle': {
                if (!vegaCaptionDocument(plan) || !command.value.startsWith('subtitleOffset='))
                  throw new Error('Subtitle delay is unavailable for this track');
                subtitleTiming.current = updateSubtitlePreference(subtitleTiming.current, command.value);
                setCaptionDelay(subtitleTiming.current.offsetSeconds);
                emit();
                break;
              }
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
              case 'retry': retry(command.position); break;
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
      await vegaDisposalOf(initial.sessionId);
      if (disposed) return;
      const reference = mediaReference(url);
      const source = path.transport === 'hls' ? reference.href : await mediaURL(url);
      if (disposed) return;
      initialization = video.initialize().then(() => { initialized = true; });
      await initialization;
      if (disposed) return;
      updateSound();
      for (const [event, listener] of Object.entries(listeners)) video.addEventListener(event, listener);
      setCaptionSeek(revision => revision + 1);
      setSurface({ video, position });
      emit();
      const begin = mediaTime(startingPosition, origin);
      let progressivePlay: Promise<void> | undefined;
      if (hls) {
        const audio = initial.audioTracks.find(track => track.id === initial.selectedAudioTrackId);
        const liveOptions = initial.live ? {
          lowDelay: initial.live.mode === 'low-delay' || initial.livePolicy?.latencyProfile === 'low',
          targetLatencySeconds: initial.livePolicy?.targetLatencySeconds,
        } : undefined;
        player = adaptivePlayer(video, () => {
          const current = latest.current.plan;
          if (disposed || originalRefreshPending() || current?.sessionId !== initial.sessionId ||
              current.sourceGeneration !== initial.sourceGeneration) return;
          const positionSeconds = position();
          lostOriginal.current = { sessionId: initial.sessionId, sourceGeneration: initial.sourceGeneration };
          clearTimeout(renewing);
          emit('recovering');
          latest.current.onSessionRefresh?.({
            sessionId: initial.sessionId, reason: 'original_lost', positionSeconds,
            sourceGeneration: initial.sourceGeneration,
          });
        }, audio, liveOptions);
        player.addEventListener('error', event => { if (event.detail?.severity === 2) recover(event.detail); });
        player.addEventListener('adaptation', () => emit());
        player.addEventListener('variantchanged', () => emit());
        attachment = player.attach(video);
        await attachment;
        if (disposed) return;
        await player.load(source, loadStart, 'application/x-mpegurl');
      } else {
        const canRecoverFile = reference.protocol === 'http:' && !!latest.current.onSessionCommand;
        const fallback = canRecoverFile ? fileHlsFallback(initial, path, attempts.attempted) : undefined;
        const opened = await new Promise<boolean>((resolve, reject) => {
          const timeout = setTimeout(() => fileFailed?.(new Error('File metadata timed out')), fileOpenTimeout(fallback));
          fileReady = () => { clearTimeout(timeout); fileReady = undefined; fileFailed = undefined; resolve(true); };
          fileFailed = error => { clearTimeout(timeout); fileReady = undefined; fileFailed = undefined; reject(error); };
          try {
            video.src = source;
            progressivePlay = video.play();
            void progressivePlay.catch(error => fileFailed?.(error));
          } catch {
            fileFailed?.(new Error('File load failed'));
          }
        }).catch(error => {
          if (disposed) return false;
          if (!canRecoverFile || !requestFileRecovery()) throw error;
          return false;
        });
        if (!opened) return;
        if (begin > 0 && !disposed) {
          seekTarget = startingPosition;
          video.currentTime = begin;
        }
      }
      if (disposed) return;
      ready = true;
      loadedSession.current = initial.sessionId;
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
    const tick = setInterval(() => {
      if (!initialized || originalRefreshPending()) return;
      if (failure || renewing) {
        if (latest.current.livePictureRecovery) emit();
        return;
      }
      if (ready) samplePlayback();
      else emit();
    }, 1000);
    return () => {
      if (retryPosition === undefined) savePosition();
      disposed = true;
      controlsClock?.close();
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
      trackVegaDisposal(initial.sessionId, disposal.current);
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
    engine.current?.updateRecovery(props.recoveryRefusal);
  }, [surface, props.plan, props.recoveryRefusal]);

  useEffect(() => {
    engine.current?.updateSound();
  }, [props.ambient, props.sound]);

  return <View style={props.style}>{surface && (
    <>
      <KeplerVideoView videoPlayer={surface.video} showControls={false} showCaptions={false}
        style={StyleSheet.absoluteFill} scalingmode={props.videoFill ? 'fill' : 'fit'} />
      <VegaCaptions key={captionSeek} position={surface.position} delay={captionDelay} plan={props.plan} insets={props.captionInsets}
        onError={message => { subtitleError.current = message; }} />
    </>
  )}</View>;
}
