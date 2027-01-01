import { mockAdaptiveLadder } from './adaptive-rungs';
import { cloneJson } from '@vela/protocol/clone-json';
import type { AudioShaping, LiveEventRef, PlaybackPlan, PlaybackRequest, PlayerObservation, SessionCommand, SessionEvent, SessionSnapshot } from '@vela/protocol/types';
import { faults, mediaRoot, fixtureDurationSeconds, originalFixture } from './media';
import { liveWindow, liveFaults, plutoWindow, takeoverWindow, videoOnlyLive, liveHandoffPathId } from './live';
import { refreshLive } from './catch-up';
import { imageSubtitleFixture, imageSubtitleTrack } from './image-subtitles';
import { mseFixture } from './mse';
import { trickplayOffer } from './trickplay';
export const audioShapingFixture = { enabled: process.env.VELA_MOCK_AUDIO_SHAPING === '1', measured: true };
const audioShapingDefaults: AudioShaping = { nightMode: false, dialogueBoost: 'low', loudness: true };

export function mockAudioShaping(request: PlaybackRequest): AudioShaping {
  const client = request.client.features?.audioShaping;
  const requested = request.audioShaping;
  const dialogue = requested?.dialogueBoost;
  return {
    nightMode: !client?.nightMode && (typeof requested?.nightMode === 'boolean' ? requested.nightMode : audioShapingDefaults.nightMode),
    dialogueBoost: client?.dialogueBoost ? 'off' : dialogue === 'off' || dialogue === 'low' || dialogue === 'high' ? dialogue : audioShapingDefaults.dialogueBoost,
    loudness: !client?.loudness && (typeof requested?.loudness === 'boolean' ? requested.loudness : audioShapingDefaults.loudness),
  };
}

interface PendingCodecs { neverVerify: boolean; values: Map<string, { videoCodec: string; audioCodec?: string }>; timers: Map<string, ReturnType<typeof setTimeout>> }
export interface Session { owner: string; mediaToken: string; plan: PlaybackPlan; history: SessionEvent[]; listeners: Map<ReadableStreamDefaultController<Uint8Array>, () => void>; sequence: number; expires: number; pendingCodecs?: PendingCodecs; imageSubtitles?: ReturnType<typeof imageSubtitleFixture>;
  cursor?: number;
  publication?: Pick<SessionSnapshot, 'publishedRanges'> & { path: string; source: number; seek: number };
  observationFloor?: { source: number; seek: number; sequence: number };
  retainedReplies?: Map<string, PlaybackPlan>;
  adaptiveWarmAt?: number;
  handoffEvidence?: { source: number; seek: number; buffering: number };
  originalResumeArmed?: boolean;
  /** The live event on air on a live channel session (Sports A6); undefined for other sessions. */ liveEvent?: LiveEventRef | null;
  /** `freeze-media`: its playlists still answer but its media segments never do (an engine's reload stuck loading behind a frozen picture). */ mediaFrozen?: boolean }
export const sessions = new Map<string, Session>();
/** The sidecar title (POST /__admin/sidecar): new VOD plans of the generated fixture carry its English WebVTT as an
 * external file, beside a French track embedded in the source, as Jellyfin, Emby and Plex sidecars arrive, selected from the start when `selected` (a default or
 * remembered subtitle). The direct MP4 is the original file and `pathId` is where plans start. Track commands are
 * answered as Ether answers them: off the original file, with a new source generation. */
export const sidecarFixture = { enabled: false, selected: true, pathId: 'direct', versionSwitch: false, windowed: false, inband: false };
export function withSidecar(plan: PlaybackPlan, base: string) {
  plan.subtitleTracks = [{ id: 'sub-en', kind: 'subtitle', language: 'en', name: 'English · sidecar', codec: 'webvtt',
    delivery: { kind: 'external', format: 'webvtt', url: `${base}/subtitles.vtt` } },
    // A track inside the source, which only the server can deliver over its HLS (here it delivers nothing).
    { id: 'sub-fr', kind: 'subtitle', language: 'fr', name: 'French · in the file', codec: 'subrip', streamIndex: 3, delivery: { kind: 'embedded' } }];
  plan.selectedSubtitleTrackId = sidecarFixture.selected ? 'sub-en' : null;
  // The original's own audio streams, which a player switches itself, and a commentary the file lacks: the server's.
  plan.audioTracks = [...plan.audioTracks.map((track, n) => ({ ...track, streamIndex: n + 1 })),
    { id: 'audio-commentary', kind: 'audio', language: 'en', name: 'English commentary · server', codec: 'aac', channels: 2, streamIndex: 3 }];
  const direct = plan.paths.find(path => path.id === 'direct');
  if (direct) Object.assign(direct, { original: true, range: true });
  // The remux names its output, so a player's quality menu offers it as a path to switch to.
  const remux = plan.paths.find(path => path.id === 'remux');
  if (remux) remux.quality = { width: 1280, height: 720, bitrate: 2200000, codec: 'h264', videoCodec: 'avc1.64001f', codecStatus: 'verified' };
  if (plan.paths.some(path => path.id === sidecarFixture.pathId)) plan.selectedPathId = sidecarFixture.pathId;
  if (sidecarFixture.inband) {
    const hls = plan.paths.find(path => path.id === plan.selectedPathId && path.transport === 'hls');
    if (hls) {
      hls.url = `${base}/cea/master.m3u8`;
      hls.qualities = [];
      hls.boundaries = [];
      plan.durationSeconds = 8.043;
      plan.chapters = [];
    }
  }
  versionSidecar(plan, base);
  if (sidecarFixture.windowed) {
    const hls = plan.paths.find(path => path.id === plan.selectedPathId && path.transport === 'hls') ?? remux;
    if (!hls) return;
    plan.selectedPathId = hls.id;
    hls.timelineOriginSeconds = 60;
    plan.positionSeconds = Math.max(plan.positionSeconds, hls.timelineOriginSeconds);
    plan.durationSeconds = fixtureDurationSeconds + hls.timelineOriginSeconds;
    const track = plan.subtitleTracks[0]!;
    track.delivery = { kind: 'external', format: 'webvtt-window', url: `${base}/subtitles/window.vtt?ether_window=1&from_ms=0` };
  }
}
/** The cached edition has a different sidecar and uses HLS, on start and switch alike. */
function versionSidecar(plan: PlaybackPlan, base: string) {
  if (!sidecarFixture.versionSwitch) return;
  const cached = plan.versions?.find(version => version.id === plan.playingVersionId)?.availability === 'cached';
  const previous = plan.subtitleTracks[0];
  if (!previous || (previous.id !== 'sub-en' && previous.id !== 'sub-en-cached')) return;
  const id = cached ? 'sub-en-cached' : 'sub-en';
  plan.subtitleTracks[0] = { ...previous, id, name: cached ? 'English · cached edition' : 'English · sidecar',
    delivery: { kind: 'external', format: 'webvtt', url: `${base}/${cached ? 'version-subtitles' : 'subtitles'}.vtt` } };
  if (plan.selectedSubtitleTrackId || sidecarFixture.selected) plan.selectedSubtitleTrackId = id;
  const pathId = cached ? 'remux' : sidecarFixture.pathId;
  if (plan.paths.some(path => path.id === pathId)) plan.selectedPathId = pathId;
}
/** Ether's answer to a track choice: the original file applies it in the player; a server path makes a new source. */
export function answerTracks(plan: PlaybackPlan, cmd: { audioTrackId?: string; subtitleTrackId?: string | null; burnImageSubtitles?: boolean }) {
  if (cmd.audioTrackId !== undefined) plan.selectedAudioTrackId = cmd.audioTrackId;
  if (cmd.subtitleTrackId !== undefined) plan.selectedSubtitleTrackId = cmd.subtitleTrackId;
  if (cmd.burnImageSubtitles) {
    const track = plan.subtitleTracks.find(track => track.id === cmd.subtitleTrackId);
    const delivery = track?.delivery;
    if (track && delivery?.kind === 'external' && delivery.format === 'pgs' && delivery.canBurnIn &&
        plan.paths.some(path => path.id === 'transcode')) {
      track.delivery = { kind: 'burn-in', canRenderExternally: true };
      plan.selectedPathId = 'transcode';
      plan.sourceGeneration++;
      plan.seekGeneration++;
      return;
    }
  }
  if (sidecarFixture.enabled && plan.paths.find(path => path.id === plan.selectedPathId)?.original !== true) plan.sourceGeneration++;
}
/** Ether W380: the release actually playing. The first row is Auto, which plays the top release
 * (its own row, which forces exactly that release when chosen); any other row plays itself. */
export function setPlaying(plan: PlaybackPlan, versionId?: string) {
  const versions = plan.versions ?? [];
  const auto = versions[0]?.id === plan.selectedVersionId;
  const playing = versions.find(v => v.id === (versionId ?? (auto ? versions[1]?.id : plan.selectedVersionId)));
  if (plan.titleId === 'title-1-1') {
    const source = playing?.source === 'Remux' ? {
      origin: 'North Atlantic Independent Film, Television, and Documentary Archive Collection Connector',
      releaseName: 'The.Last.Observatory.2026.Extended.Theatrical.Edition.2160p.Dolby.Vision.HDR.TrueHD.Atmos.7.1.BluRay.Remux.mkv',
    } : playing?.source === 'WEB-DL' ? {
      origin: 'أرشيف الأفلام المستقلة',
      releaseName: 'The.Last.Observatory.1080p.WEB-DL.mkv',
    } : undefined;
    if (source) plan.sourceOrigin = source.origin;
    else delete plan.sourceOrigin;
    for (const path of plan.paths) {
      if (source) path.releaseName = source.releaseName;
      else delete path.releaseName;
    }
  }
  if (!playing) { delete plan.playingVersionId; delete plan.playingLabel; return; }
  plan.playingVersionId = playing.id;
  plan.playingLabel = playing.label;
}
/** A mid-stream failover to the next release that can play: a plan of a higher revision naming it. */
export function failover(s: Session): boolean {
  const versions = s.plan.versions ?? [];
  const from = versions.findIndex(v => v.id === s.plan.playingVersionId);
  const next = versions.find((v, i) => i > Math.max(0, from) && v.availability !== 'unavailable' && v.availability !== 'fetch');
  if (!next) return false;
  setPlaying(s.plan, next.id);
  publish(s);
  return true;
}
export function alternatePlayingVersion(s: Session): boolean {
  const [auto, first, second] = s.plan.versions ?? [];
  if (!auto || !first || !second || auto.id !== s.plan.selectedVersionId || s.plan.state === 'ended') return false;
  setPlaying(s.plan, s.plan.playingVersionId === first.id ? second.id : first.id);
  s.plan.sourceGeneration++;
  publish(s);
  return true;
}
/** Ether 0.3.22's conclusive original-loss result: either publish the pinned-version failure, or
 * fence the old byte coordinates with a fresh grant and publish the replacement release/source. */
export function originalLost(s: Session, versionUnavailable = false): boolean {
  if (versionUnavailable) {
    s.plan.sourceFailure = 'version_unavailable';
    publish(s);
    return true;
  }
  const versions = s.plan.versions ?? [];
  const from = versions.findIndex(version => version.id === s.plan.playingVersionId);
  const next = versions.find((version, index) => index > Math.max(0, from) && version.availability !== 'unavailable' && version.availability !== 'fetch');
  if (next) setPlaying(s.plan, next.id);
  const old = s.mediaToken, fresh = crypto.randomUUID();
  const replace = (url: string) => url.replace(`/sessions/media/${s.plan.sessionId}/${old}/`, `/sessions/media/${s.plan.sessionId}/${fresh}/`);
  for (const path of s.plan.paths) {
    if (path.url) path.url = replace(path.url);
    for (const quality of path.qualities) quality.url = replace(quality.url);
    for (const rendition of path.audioRenditions ?? []) rendition.url = replace(rendition.url);
    path.sourceId = `${path.sourceId ?? path.id}:replacement:${s.plan.sourceGeneration + 1}`;
  }
  for (const track of s.plan.subtitleTracks) {
    if (track.url) track.url = replace(track.url);
    if (track.delivery?.kind === 'external') track.delivery.url = replace(track.delivery.url);
  }
  s.mediaToken = fresh;
  s.plan.sourceGeneration++;
  delete s.plan.sourceFailure;
  publish(s);
  return true;
}
const playingOf = (plan: PlaybackPlan) => ({ ...(plan.playingVersionId !== undefined ? { playingVersionId: plan.playingVersionId } : {}), ...(plan.playingLabel !== undefined ? { playingLabel: plan.playingLabel } : {}) });
export function snapshot(s: Session): SessionSnapshot {
  const live = s.plan.live && (s.plan.paths[0]?.sourceId === 'synthetic-pluto' ? plutoWindow() : s.plan.paths[0]?.sourceId === 'synthetic-takeover' ? takeoverWindow() : liveWindow());
  const coverage = s.publication;
  const publishedRanges = s.plan.publishedSeek
    ? coverage?.path === s.plan.selectedPathId && coverage.source === s.plan.sourceGeneration && coverage.seek === s.plan.seekGeneration ? coverage.publishedRanges : []
    : live ? [{ startSeconds: live.windowStartSeconds, endSeconds: live.liveEdgeSeconds }]
      : s.plan.paths.length ? [{ startSeconds: 0, endSeconds: s.plan.durationSeconds ?? fixtureDurationSeconds }] : [];
  return { ...playingOf(s.plan), ...(s.liveEvent !== undefined ? { liveEvent: s.liveEvent } : {}),
    cursor: String(s.cursor ?? s.plan.revision), revision: s.plan.revision, plan: s.plan, publishedRanges, lastObservationSequence: s.sequence };
}
const encode = (event: SessionEvent) => new TextEncoder().encode(`id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
export function publish(s: Session) {
  s.cursor = (s.cursor ?? s.plan.revision) + 1;
  s.plan.revision++;
  refreshLive(s.plan);
  const base = { cursor: String(s.cursor), revision: s.plan.revision, sessionId: s.plan.sessionId, ...playingOf(s.plan) };
  const event: SessionEvent = s.plan.state === 'ended' ? { ...base, type: 'ended', reason: s.plan.endReason ?? 'stopped' } : { ...base, type: 'plan', plan: cloneJson(s.plan) };
  s.history.push(event); if (s.history.length > 128) s.history.shift();
  for (const [c, close] of s.listeners) { c.enqueue(encode(event)); if (event.type === 'ended') close(); }
  if (event.type === 'ended') {
    s.listeners.clear();
    for (const timer of s.pendingCodecs?.timers.values() ?? []) clearTimeout(timer);
    s.pendingCodecs?.timers.clear();
  }
}
export function publishRanges(s: Session, publishedRanges: SessionSnapshot['publishedRanges']) {
  s.publication = { path: s.plan.selectedPathId, source: s.plan.sourceGeneration, seek: s.plan.seekGeneration, publishedRanges };
  s.cursor = (s.cursor ?? s.plan.revision) + 1;
  const event: SessionEvent = { type: 'snapshot', cursor: String(s.cursor), revision: s.plan.revision,
    sessionId: s.plan.sessionId, snapshot: cloneJson(snapshot(s)) };
  s.history.push(event);
  if (s.history.length > 128) s.history.shift();
  for (const [listener] of s.listeners) listener.enqueue(encode(event));
}
/** Skip ranges on the fixture's 180-second timeline. */
export function episodeMarkers(recapPreviewMarkers = false): NonNullable<PlaybackPlan['markers']> {
  if (faults.creditsBeforeScene) return [
    { kind: 'intro', startSeconds: 5, endSeconds: 25 },
    { kind: 'credits', startSeconds: 130, endSeconds: 165 },
  ];
  return [
    { kind: 'intro', startSeconds: 5, endSeconds: 25 },
    ...(recapPreviewMarkers ? [{ kind: 'recap', startSeconds: 30, endSeconds: 50 } as const] : []),
    { kind: 'credits', startSeconds: 140, endSeconds: 155 },
    { kind: 'credits', startSeconds: 165, endSeconds: recapPreviewMarkers ? 172 : fixtureDurationSeconds, final: true },
    ...(recapPreviewMarkers ? [{ kind: 'preview', startSeconds: 173, endSeconds: 178 } as const] : []),
  ];
}
export async function createSession(owner: string, request: PlaybackRequest, pending?: { neverVerify: boolean; pathId: string }, versionData?: Pick<PlaybackPlan, 'selectedVersionId' | 'versions' | 'rememberedChoice'>, offerFixedPaths = false): Promise<Session> {
  const id = crypto.randomUUID(), token = crypto.randomUUID(), base = `/sessions/media/${id}/${token}`;
  const available = await Bun.file(`${mediaRoot}/master.m3u8`).exists();
  const tracks = ['en', 'es'].map((language, n) => ({ id: `audio-${language}`, kind: 'audio' as const, language, name: n ? 'Spanish · test tone' : 'English · test tone', codec: 'aac', channels: 2, default: n === 0 }));
  if (request.titleId === 'title-1-1') tracks[1]!.name = 'Spanish commentary with the director, cinematographer and original cast';
  const plan: PlaybackPlan = { sessionId: id, revision: 1, sourceGeneration: 1, seekGeneration: 1,
    titleId: request.titleId, channelId: request.channelId, extraId: request.extraId, state: 'ready', positionSeconds: request.positionSeconds ?? 0, durationSeconds: fixtureDurationSeconds,
    paths: available ? [
      { id: 'direct', kind: 'direct', transport: 'file', url: `${base}/direct.mp4`, mimeType: 'video/mp4', sourceId: 'synthetic-original', timelineId: `synthetic-${fixtureDurationSeconds}`, readiness: 'ready', qualities: [], boundaries: [] },
      { id: 'remux', kind: 'remux', transport: 'hls', url: `${base}/v720/index.m3u8`, mimeType: 'application/vnd.apple.mpegurl', sourceId: 'synthetic-original', timelineId: `synthetic-${fixtureDurationSeconds}`, readiness: 'ready', qualities: [{ id: '720p', width: 1280, height: 720, bitrate: 2200000, videoCodec: 'avc1.64001f', audioCodec: 'mp4a.40.2', url: `${base}/v720/index.m3u8` }], boundaries: [] },
      ...(request.allowTranscode === false || faults.fallbackUnavailable ? [] : [{ id: 'transcode', kind: 'transcode' as const, transport: 'hls' as const, url: `${base}/master.m3u8`, mimeType: 'application/vnd.apple.mpegurl', sourceId: 'synthetic-original', timelineId: `synthetic-${fixtureDurationSeconds}`, readiness: 'ready' as const,
        qualities: [[360, 640, 500000], [540, 960, 1100000], [720, 1280, 2200000]].map(([height, width, bitrate]) => ({ id: `${height}p`, width, height, bitrate, videoCodec: 'avc1.64001f', audioCodec: 'mp4a.40.2', url: `${base}/v${height}/index.m3u8` })),
        boundaries: Array.from({ length: fixtureDurationSeconds / 4 }, (_, n) => ({ atSeconds: n * 4, independent: true, timelineId: `synthetic-${fixtureDurationSeconds}`, compatibility: 'same-source' as const, audioTrackIds: ['audio-en'], subtitleTrackIds: ['sub-en'] })) }]),
    ] : [], selectedPathId: 'direct', audioTracks: tracks, subtitleTracks: [{ id: 'sub-en', kind: 'subtitle', language: 'en', name: 'English', codec: 'webvtt', url: `${base}/subtitles.vtt` }],
    selectedAudioTrackId: request.audioTrackId ?? 'audio-en', selectedSubtitleTrackId: request.subtitleTrackId ?? null, chapters: [0,60,120].map((startSeconds, i) => ({ id: `chapter-${i + 1}`, name: ['Signal', 'Crossing', 'Homeward'][i], startSeconds, endSeconds: startSeconds + 60 })),
    fallback: { state: faults.fallbackUnavailable ? 'unavailable' : 'unsupported', reason: 'Mock serves pre-generated alternatives; no proactive encoder scheduler.' },
    ...versionData,
  };
  // A client that adapts across an HLS master itself (Ether 0.3.25 features.adaptiveHLS) gets the multi-rendition
  // transcode as an adaptive path, and each of its rungs as a path of one quality beside it (Ether's fixed rungs), which
  // a viewer's explicit quality switches to.
  const adaptive = (offerFixedPaths || request.client.features?.adaptiveHLS) ? plan.paths.find(path => path.id === 'transcode') : undefined;
  if (adaptive) {
    adaptive.adaptive = true;
    for (const rung of adaptive.qualities) plan.paths.push({ id: `quality-${rung.height}p`, kind: 'transcode', transport: 'hls', readiness: 'ready',
      url: `${base}/fixed-${rung.height}.m3u8`, mimeType: adaptive.mimeType, sourceId: adaptive.sourceId, timelineId: adaptive.timelineId,
      quality: { width: rung.width, height: rung.height, codec: 'h264', bitrate: rung.bitrate, averageBitrate: Math.round(rung.bitrate * 0.8) },
      qualities: [], boundaries: adaptive.boundaries });
  }
  const selectedVersion = plan.versions?.find(version => version.id === plan.selectedVersionId);
  const converted = plan.paths.find(path => path.id === 'transcode');
  if (faults.limit4kDelivery && selectedVersion?.resolution === '4K' && converted) {
    plan.selectedPathId = converted.id;
    converted.decisionReason = 'transcode; 2160p exceeds 720p limit';
    plan.qualityLimitations = [{ height: 2160, reason: 'decoder_profile_limit' }];
  }
  if (!request.channelId && available && request.client.mse && request.allowTranscode !== false && !faults.fallbackUnavailable) {
    const mse = await mseFixture(base);
    if (mse) plan.paths.push({ id: 'transcode-mse', kind: 'transcode', transport: 'hls', mimeType: 'application/vnd.apple.mpegurl',
      sourceId: 'synthetic-original', timelineId: `synthetic-${fixtureDurationSeconds}`, readiness: 'ready', ...mse,
      boundaries: Array.from({ length: fixtureDurationSeconds / 4 }, (_, n) => ({ atSeconds: n * 4, independent: true,
        timelineId: `synthetic-${fixtureDurationSeconds}`, compatibility: 'same-source', audioTrackIds: ['audio-en', 'audio-es'], subtitleTrackIds: ['sub-en'] })) });
  }
  if ((faults.originalMkv || faults.unindexedMkv) && !request.channelId && !request.extraId) {
    const direct = plan.paths.find(path => path.id === 'direct');
    const remux = plan.paths.find(path => path.id === 'remux');
    if (direct?.readiness === 'ready' && remux) {
      plan.paths = [
        { ...direct, url: `${base}/${faults.unindexedMkv ? 'direct-unindexed.mkv' : 'direct.mkv'}`, mimeType: 'video/x-matroska',
          original: true, range: true, originalVideo: { codec: 'h264' } },
        { ...remux, boundaries: [{ atSeconds: 0, independent: true, timelineId: remux.timelineId!,
          compatibility: 'same-source', audioTrackIds: ['audio-en'], subtitleTrackIds: ['sub-en'] }] },
      ];
    }
  }
  if (sidecarFixture.enabled && available && !request.channelId && !request.extraId && !originalFixture.name) withSidecar(plan, base);
  if (!request.channelId && !request.extraId && originalFixture.name) {
    // A format-matrix fixture leads as the original file; the synthetic paths stay as the fallback.
    const mimeType = { mkv: 'video/x-matroska', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime' }[originalFixture.name.slice(originalFixture.name.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
    plan.paths.unshift({ id: 'original', kind: 'direct', transport: 'file', original: true, range: true, url: `${base}/original/${originalFixture.name}`, mimeType,
      sourceId: `format-${originalFixture.name}`, timelineId: `format-${originalFixture.name}`, readiness: 'ready', qualities: [], boundaries: [] });
    plan.selectedPathId = 'original';
    plan.durationSeconds = originalFixture.durationSeconds;
    if (originalFixture.video) plan.paths[0].originalVideo = originalFixture.video;
    if (originalFixture.audio?.length) {
      // The original's own inventory; the synthetic fallbacks keep their tracks for their boundaries.
      plan.audioTracks = originalFixture.audio;
      plan.selectedAudioTrackId = request.audioTrackId && originalFixture.audio.some((track) => track.id === request.audioTrackId) ? request.audioTrackId : originalFixture.audio[0].id;
    }
    if (originalFixture.subtitles?.length) {
      plan.subtitleTracks = originalFixture.subtitles;
      plan.selectedSubtitleTrackId = request.subtitleTrackId ?? (originalFixture.selectSubtitle ? originalFixture.subtitles[0].id : null);
    }
  }
  // The playback choices fixture adds recap and preview for clients that opt in.
  if (request.titleId?.startsWith('episode-') && !originalFixture.name) {
    plan.markers = episodeMarkers(request.titleId === 'episode-1-3' && request.client.features?.recapPreviewMarkers === true);
  }
  // The fixture's scrub thumbnails, for on-demand plans of the fixture itself (not a format original).
  const trickplay = !request.channelId && !originalFixture.name && available ? await trickplayOffer() : null;
  if (trickplay) plan.trickplay = trickplay;
  if (request.channelId) {
    const handoffFile = faults.liveHandoffFixture && request.channelId === 'channel-2' &&
      !request.programmeId && !request.startAt && !request.multiview
      ? plan.paths.find(path => path.id === 'direct') : undefined;
    plan.durationSeconds = undefined;
    plan.live = { ...liveWindow(), mode: request.liveMode ?? 'adaptive' };
    // Ether starts an unobserved live viewer at the edge (alignUnobservedLivePosition):
    // a fresh plan's position is its live edge, not zero, and it is not behind live.
    plan.positionSeconds = plan.live.liveEdgeSeconds ?? 0;
    plan.live.behindLiveSeconds = 0;
    // Ether sends timelineOriginSeconds on every HLS path: the requested position at
    // creation (frontends/vela/playback.go:388), overwritten by the stream session's
    // TimelineOrigin (output.go:69) — the broadcast encoder's base, 0 here as the
    // mock's first segment sits at media time 0. Live seeks never update it
    // (live_commands.go commandLive), and Go live from the archive resets it to 0
    // (catchup.go:419), so it stays 0 for this path's whole life.
    plan.paths = [{ id: 'live', kind: 'remux', transport: 'hls', url: `${base}/live/master.m3u8`, mimeType: 'application/vnd.apple.mpegurl', sourceId: 'synthetic-live', timelineId: 'synthetic-live', readiness: 'ready', timelineOriginSeconds: 0, boundaries: [],
      qualities: [[360, 640, 700000], [540, 960, 1400000], [720, 1280, 2600000]].map(([height, width, bitrate]) => ({ id: `${height}p`, width, height, bitrate, videoCodec: 'avc1.64001f', ...(!videoOnlyLive ? { audioCodec: 'mp4a.40.2' } : {}), url: `${base}/live/v${height}/index.m3u8` })) }];
    plan.selectedPathId = 'live';
    plan.audioTracks = videoOnlyLive ? [] : [tracks[0]];
    plan.selectedAudioTrackId = videoOnlyLive ? undefined : tracks[0].id;
    plan.subtitleTracks = []; plan.selectedSubtitleTrackId = null; plan.chapters = [];
    // The handoff gate checks session ownership and mute while the video is
    // actually playing. Use a fixed file to keep HLS recovery out of that flow.
    if (handoffFile) {
      plan.live = { mode: 'adaptive', windowStartSeconds: 0, liveEdgeSeconds: fixtureDurationSeconds,
        timeshift: { maxMinutes: fixtureDurationSeconds / 60 } };
      plan.paths = [{ ...handoffFile, id: liveHandoffPathId }];
      plan.selectedPathId = liveHandoffPathId;
      plan.audioTracks = [tracks[0]!];
      plan.selectedAudioTrackId = tracks[0]!.id;
    } else if (liveFaults.takeoverSeconds) {
      plan.live = takeoverWindow(true);
      plan.positionSeconds = plan.live.liveEdgeSeconds ?? 0;
      plan.paths[0] = { ...plan.paths[0]!, readiness: 'ready', sourceId: 'synthetic-takeover', timelineId: 'synthetic-takeover', url: `${base}/live/takeover/index.m3u8`, qualities: [] };
    } else if (liveFaults.pluto) {
      plan.live = plutoWindow();
      plan.positionSeconds = plan.live.liveEdgeSeconds ?? 0;
      plan.paths[0] = { ...plan.paths[0]!, readiness: 'ready', sourceId: 'synthetic-pluto', timelineId: 'synthetic-pluto', url: `${base}/live/pluto/index.m3u8`, qualities: [] };
      plan.audioTracks = [];
      plan.selectedAudioTrackId = undefined;
    }
    if (faults.audioOnlyChannel && request.channelId === 'channel-1') {
      // The radio path is a plain file on its own timeline from zero, not the HLS live
      // timeline: Ether only aligns a position to the edge when the plan carries live
      // window bounds (output.go liveWindowBounds/alignUnobservedLivePosition), and a
      // file path has none. Publishing the broadcast window and edge position here
      // would seek the short audio file hours past its end, so it never plays.
      delete plan.live;
      plan.positionSeconds = 0;
      plan.media = 'audio';
      plan.paths = [{ id: 'radio', kind: 'direct', transport: 'file', url: `${base}/radio.m4a`,
        mimeType: 'audio/mp4', sourceId: 'synthetic-radio', timelineId: 'synthetic-radio',
        readiness: 'ready', qualities: [], boundaries: [] }];
      plan.selectedPathId = 'radio';
      plan.audioTracks = [tracks[0]!];
      plan.selectedAudioTrackId = tracks[0]!.id;
    }
  }
  if (plan.versions?.length) setPlaying(plan);
  if (faults.audioLanguageVersions && request.titleId === 'episode-1-3' && !request.extraId) {
    const remux = plan.paths.find(path => path.id === 'remux');
    if (remux?.readiness === 'ready') {
      plan.paths = [{ id: 'primary', kind: 'remux', transport: 'hls', url: remux.url,
        mimeType: remux.mimeType, readiness: 'ready', timelineOriginSeconds: 0,
        decisionReasonCode: 'compatible_remux', qualities: remux.qualities, boundaries: [] }];
      plan.selectedPathId = 'primary';
      plan.playingVersionId = 'synthetic-original';
      plan.playingLabel = '720p SDR WEB-DL · AAC 2.0';
    }
  }
  if (faults.serverOwnedRungStart && !request.channelId && !request.extraId && converted) {
    const primary = converted.qualities.find(quality => quality.id === '720p');
    if (primary) {
      converted.adaptive = false;
      converted.initialRenditionId = primary.id;
      if (converted.readiness === 'ready') converted.url = primary.url;
      plan.selectedPathId = converted.id;
    }
  } else if (faults.adaptiveRungFacts && !request.channelId && !request.extraId && converted) {
    converted.adaptive = true;
    plan.ladder = mockAdaptiveLadder;
    converted.qualities = converted.qualities.map(quality => {
      const rung = mockAdaptiveLadder.find(rung => rung.height === quality.height);
      return rung ? { ...quality, bitrate: rung.bandwidth } : quality;
    });
    // Simulate an Ether route ceiling below the local selector’s 540p budget.
    const opening = converted.qualities.find(q => q.height === 360);
    if (request.abr?.estimateSource === 'history' && opening &&
      opening.bitrate <= request.abr.sustainableBitrateKbps * 1000) plan.openingVariant = {
      id: opening.id, height: opening.height, bitrateKbps: Math.ceil(opening.bitrate / 1000),
      mode: 'transcode', reason: 'Opening within the measured route limit.',
    };
    plan.selectedPathId = converted.id;
  }
  const s: Session = { owner, mediaToken: token, plan, history: [], listeners: new Map(), sequence: 0, expires: Date.now() + 86400000 };
  if (pending) {
    s.pendingCodecs = { neverVerify: pending.neverVerify, values: new Map(), timers: new Map() };
    for (const p of plan.paths.filter(p => p.kind === 'transcode')) for (const q of p.qualities) {
      s.pendingCodecs.values.set(`${p.id}:${q.id}`, { videoCodec: q.videoCodec, ...(q.audioCodec ? { audioCodec: q.audioCodec } : {}) });
      q.videoCodec = ''; delete q.audioCodec; q.codecStatus = 'pending';
    }
    plan.selectedPathId = pending.pathId;
  }
  if (audioShapingFixture.enabled && !request.channelId) {
    plan.audioDefaults = { ...audioShapingDefaults };
    if (audioShapingFixture.measured) plan.loudness = { lufs: -30, trackGainDb: 12, reference: -18, source: 'measured' };
    const shaping = mockAudioShaping(request);
    if (!request.extraId && converted && (shaping.nightMode || shaping.dialogueBoost !== 'off' || shaping.loudness)) {
      // Simulate Ether selecting a server audio transcode using the generated fixture.
      plan.selectedPathId = converted.id;
      converted.decisionReason = 'Server audio shaping (fixture)';
      plan.audioShaping = { ...shaping, appliedBy: 'server' };
    }
  }
  if (faults.serverHandoffObservations > 0 && adaptive && !request.extraId
    && plan.selectedPathId === 'direct' && plan.selectedVersionId === plan.versions?.[0]?.id) {
    plan.serverHandoff = 'pending';
  }
  if (faults.imageSubtitleWindows && !request.channelId && !request.extraId) {
    const acceptsPgs = (request.client.imageSubtitleWindowFormats ?? request.client.subtitleFormats)?.includes('pgs') ?? false;
    imageSubtitleTrack(plan, base, acceptsPgs, !sidecarFixture.enabled);
    if (acceptsPgs) s.imageSubtitles = imageSubtitleFixture();
  }
  if (faults.publishedSeek && !plan.live && plan.paths.some(path => path.id === plan.selectedPathId && path.transport === 'hls')) {
    plan.publishedSeek = true;
    const startSeconds = plan.paths.find(path => path.id === plan.selectedPathId)?.timelineOriginSeconds ?? 0;
    publishRanges(s, [{ startSeconds, endSeconds: plan.durationSeconds ?? fixtureDurationSeconds }]);
  }
  sessions.set(id, s); return s;
}
export function requestedInit(s: Session, resource: string, authorized: () => boolean) {
  const pending = s.pendingCodecs;
  if (!pending || pending.neverVerify) return;
  for (const path of s.plan.paths.filter(p => p.kind === 'transcode')) for (const quality of path.qualities) {
    const prefix = `/sessions/media/${s.plan.sessionId}/${s.mediaToken}/`;
    const init = quality.url.startsWith(prefix) ? quality.url.slice(prefix.length).replace(/index\.m3u8$/, 'init.mp4') : undefined;
    const key = `${path.id}:${quality.id}`;
    if (resource !== init || quality.codecStatus !== 'pending' || pending.timers.has(key)) continue;
    const source = s.plan.sourceGeneration, seek = s.plan.seekGeneration;
    const timer = setTimeout(() => {
      pending.timers.delete(key);
      if (!authorized() || s.expires <= Date.now() || s.plan.state === 'ended' || source !== s.plan.sourceGeneration || seek !== s.plan.seekGeneration) return;
      const codecs = pending.values.get(key);
      if (!codecs) return;
      Object.assign(quality, codecs, { codecStatus: 'verified' });
      pending.values.delete(key);
      publish(s);
    }, 250);
    pending.timers.set(key, timer);
  }
}
function switchPath(s: Session, cmd: Extract<SessionCommand, { kind: 'switch' }>) {
  if (!('pathId' in cmd)) return;
  delete s.plan.serverHandoff;
  // A broker may publish a fresh generation while still offering the failed original.
  if (!(faults.ignoreRemuxSwitch && cmd.pathId === 'remux')) s.plan.selectedPathId = cmd.pathId;
  s.plan.sourceGeneration++;
  s.plan.positionSeconds = cmd.atSeconds;
}
export function applyCommand(s: Session, cmd: SessionCommand) {
  switch (cmd.kind) {
    case 'seek': {
      s.plan.seekGeneration++;
      s.plan.positionSeconds = cmd.positionSeconds;
      if (faults.endVideoOnTerminalSeek && !s.plan.live && s.plan.media !== 'audio'
          && cmd.positionSeconds === s.plan.durationSeconds) {
        s.plan.state = 'ended';
        break;
      }
      const selected = s.plan.paths.find(path => path.id === s.plan.selectedPathId);
      if (faults.audioLanguageVersions && s.plan.titleId === 'episode-1-3' &&
          selected?.id === 'primary' && selected.readiness === 'ready') {
        const atTail = cmd.positionSeconds >= fixtureDurationSeconds - 1;
        const playlist = atTail ? 'seek-tail.m3u8' : 'index.m3u8';
        const url = `/sessions/media/${s.plan.sessionId}/${s.mediaToken}/v720/${playlist}`;
        selected.timelineOriginSeconds = atTail ? fixtureDurationSeconds - 8 : 0;
        selected.url = url;
        selected.qualities = selected.qualities.map(quality => ({ ...quality, url }));
      }
      // With a loss armed, make the next seek read the original over the wire even
      // if the browser still has bytes buffered for its previous media URL.
      if (faults.originalLost409 > 0 && selected?.original && selected.url) {
        const [path, query] = selected.url.split('?');
        const params = new URLSearchParams(query);
        params.set('lostSeek', String(s.plan.seekGeneration));
        selected.url = `${path}?${params}`;
      }
      break;
    }
    case 'pause': s.plan.state = 'paused'; break;
    case 'resume': s.plan.state = 'playing'; break;
    case 'stop': s.plan.state = 'ended'; break;
    case 'tracks': answerTracks(s.plan, cmd); break;
    case 'switch': switchPath(s, cmd); break;
    case 'version':
      delete s.plan.serverHandoff;
      s.plan.selectedVersionId = cmd.versionId;
      setPlaying(s.plan);
      s.plan.sourceGeneration++;
      s.plan.seekGeneration++;
      if (cmd.positionSeconds !== undefined) s.plan.positionSeconds = cmd.positionSeconds;
      if (sidecarFixture.enabled) versionSidecar(s.plan, `/sessions/media/${s.plan.sessionId}/${s.mediaToken}`);
      break;
  }
  publish(s);
  return s.plan;
}
export function observe(s: Session, o: PlayerObservation) {
  if (o.sequence <= Math.max(s.sequence, observationFloor(s))) return;
  if (audioShapingFixture.enabled && o.audioShaping) s.plan.audioShaping = o.audioShaping;
  if (o.state === 'paused' && faults.originalResumeHang > 0) s.originalResumeArmed = true;
  s.sequence = o.sequence; s.plan.positionSeconds = o.positionSeconds;
  if (o.audioTrackId !== undefined && s.plan.audioTracks.some(t => t.id === o.audioTrackId)) s.plan.selectedAudioTrackId = o.audioTrackId;
  if (o.subtitleTrackId === null || s.plan.subtitleTracks.some(t => t.id === o.subtitleTrackId)) s.plan.selectedSubtitleTrackId = o.subtitleTrackId ?? null;
  s.plan.state = o.state === 'buffering' ? 'recovering' : o.state;
  if (s.plan.serverHandoff === 'pending' && o.state === 'buffering' && faults.serverHandoffObservations > 0) {
    const { sourceGeneration: source, seekGeneration: seek } = s.plan;
    if (s.handoffEvidence?.source !== source || s.handoffEvidence?.seek !== seek) {
      s.handoffEvidence = { source, seek, buffering: 0 };
    }
    if (++s.handoffEvidence.buffering >= faults.serverHandoffObservations) {
      s.plan.selectedPathId = 'transcode';
      s.plan.serverHandoff = 'completed';
      s.plan.sourceGeneration++;
      s.plan.seekGeneration++;
      s.plan.autoSelectionReason = { code: 'source_delivery', message: 'Automatic switched to adaptive quality to match source delivery.' };
    }
  }
  publish(s);
}
export function observationFloor(s: Session): number {
  const floor = s.observationFloor;
  return floor?.source === s.plan.sourceGeneration && floor.seek === s.plan.seekGeneration ? floor.sequence : 0;
}
export function events(s: Session, req: Request, authorized: () => boolean): Response {
  for (const close of s.listeners.values()) close(); s.listeners.clear();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  function cleanup() { if (heartbeat) clearInterval(heartbeat); if (controller) s.listeners.delete(controller); req.signal.removeEventListener('abort', abort); }
  function abort() { cleanup(); try { controller?.close(); } catch {} }
  const stream = new ReadableStream<Uint8Array>({ start(c) {
    controller = c;
    // Current-cursor subscribers have nothing to replay. Flush the open
    // immediately so slow media startup cannot look like a lost event stream.
    c.enqueue(new TextEncoder().encode(': open\n\n'));
    const cursor = req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('cursor');
    const current = s.cursor ?? s.plan.revision;
    const number = Number(cursor), oldest = Number(s.history[0]?.cursor ?? current);
    if (cursor && Number.isInteger(number) && number >= oldest - 1 && number <= current) {
      for (const event of s.history) if (Number(event.cursor) > number) c.enqueue(encode(event));
    } else c.enqueue(encode({ type: 'snapshot', cursor: String(current), revision: s.plan.revision, sessionId: s.plan.sessionId, snapshot: snapshot(s) }));
    if (s.plan.state === 'ended') { c.close(); return; }
    // The programme on air's event (Sports A6), as Ether sends it whenever that programme changes.
    if (s.liveEvent !== undefined) c.enqueue(new TextEncoder().encode(`event: liveEvent\ndata: ${JSON.stringify({ liveEvent: s.liveEvent })}\n\n`));
    s.listeners.set(c, abort); heartbeat = setInterval(() => { if (!authorized()) { abort(); return; } c.enqueue(new TextEncoder().encode(': keepalive\n\n')); }, 15000);
    req.signal.addEventListener('abort', abort, { once: true }); if (req.signal.aborted) abort();
  }, cancel: cleanup });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}
