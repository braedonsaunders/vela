import { adaptiveMaster } from './adaptive-rungs';
import type { AdaptiveRung } from '@vela/protocol/types';
import { serveAudioFixture } from './audio-fixtures';
import type { OriginalVideo, Track } from '@vela/protocol/types';
import { homedir } from 'node:os';
import { join } from 'node:path';
export const fixtureDurationSeconds = 180;
/** VELA_MOCK_MEDIA_ROOT moves the generated fixture (when the scratch drive is away). */
export const mediaRoot = process.env.VELA_MOCK_MEDIA_ROOT ?? join(homedir(), '.scratch/tmp/vela/media');
/** Format-matrix fixtures (scripts/make-format-matrix.ts), served one at a time as sessions' original file. */
export const formatsRoot = process.env.VELA_MOCK_FORMATS_ROOT ?? join(homedir(), '.scratch/tmp/vela/formats');
export const originalFixture: { name: string | null; durationSeconds: number; video?: OriginalVideo; audio?: Track[]; subtitles?: Track[]; selectSubtitle?: boolean } = { name: null, durationSeconds: 30 };

/** What Ether's ffprobe reports for an original: the plan's originalVideo and the audio inventory. */
export async function probeOriginalFixture(name: string): Promise<Pick<typeof originalFixture, 'durationSeconds' | 'video' | 'audio' | 'subtitles'>> {
  const probe = Bun.spawn(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', join(formatsRoot, name)], { stdout: 'pipe', stderr: 'ignore' });
  const data = await new Response(probe.stdout).json() as { format: { duration?: string }; streams: Record<string, any>[] };
  if (await probe.exited) throw new Error('ffprobe failed');
  const v = data.streams.find((stream) => stream.codec_type === 'video');
  const dovi = v?.side_data_list?.find((side: { side_data_type?: string }) => side.side_data_type === 'DOVI configuration record');
  const [num, den] = String(v?.r_frame_rate ?? '0/1').split('/').map(Number);
  const video: OriginalVideo | undefined = v && {
    codec: v.codec_name, width: v.width, height: v.height, profile: v.profile, level: v.level,
    bitDepth: Number(v.bits_per_raw_sample) || (String(v.pix_fmt).includes('10') ? 10 : 8),
    ...(num && den ? { frameRate: num / den } : {}),
    colorPrimaries: v.color_primaries, colorTransfer: v.color_transfer, colorSpace: v.color_space, colorRange: v.color_range,
    isInterlaced: v.field_order ? v.field_order !== 'progressive' : undefined,
    ...(dovi ? { dvProfile: dovi.dv_profile, dvLevel: dovi.dv_level, dvBlSignalCompatibilityId: dovi.dv_bl_signal_compatibility_id,
      rpuPresent: dovi.rpu_present_flag === 1, elPresent: dovi.el_present_flag === 1, blPresent: dovi.bl_present_flag === 1 } : {}),
  };
  const audio = data.streams.filter((stream) => stream.codec_type === 'audio').map((stream, n) => ({
    id: `original-audio-${n}`, kind: 'audio' as const, streamIndex: stream.index, language: stream.tags?.language ?? 'und',
    name: `${String(stream.codec_name).toUpperCase()} ${stream.channel_layout ?? `${stream.channels} ch`}`, codec: stream.codec_name, channels: stream.channels, default: n === 0 }));
  const subtitles = data.streams.filter((stream) => stream.codec_type === 'subtitle').map((stream, n) => ({
    id: `original-subtitle-${n}`, kind: 'subtitle' as const, streamIndex: stream.index, language: stream.tags?.language ?? 'und',
    name: String(stream.codec_name), codec: stream.codec_name, forced: stream.disposition?.forced === 1, delivery: { kind: 'embedded' as const } }));
  return { durationSeconds: Number(data.format.duration) || 30, video, audio, subtitles };
}
const originalTypes: Record<string, string> = { mkv: 'video/x-matroska', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime' };
export const originalFixtureName = /^[\w.()-]+\.(mkv|webm|mp4|mov)$/;
export interface Faults {
  imageSubtitleWindows: boolean;
  subtitleWindowFailures: number;
  publishedSeek: boolean;
  publishedSeekEvictsOnce: boolean;
  audioLanguageVersions: boolean;
  limit4kDelivery: boolean;
  failVersionSwitchOnce: boolean;
  keepVersionOnSwitchOnce: boolean;
  versionSwitchStallMs: number;
  versionSwitchUnavailableOnce: number;
  /** Reads of a title's versions that still hold only the first one, as while Ether looks for more. */
  versionReadsBeforeFound: number;
  /** The next version switch is refused 503 `playback_capacity` (class `capacity`, retry allowed after three seconds). */
  versionSwitchCapacityOnce: boolean;
  versionRestartUnavailableOnce: boolean;
  liveTuneDelayMs: number;
  audioOnlyChannel: boolean;
  videoStartDelayOnceMs: number;
  bootstrapDelayMs: number;
  discCreateDelayMs: number;
  discStreamPlaylist503s: number;
  discCreateTimeouts: number;
  discViewerLimit: boolean;
  discJavaUnavailable: boolean;
  discPointerUnsupported: boolean;
  discCapacityFailures: number;
  discHDMVOnly: boolean;
  discPrepareDelayMs: number;
  discIndexStepMs: number;
  discPrepareTimeouts: number;
  adaptiveRungFacts: boolean;
  adaptiveWarmReplyDelayMs: number;
  adaptiveWarmRejects: number;
  serverOwnedRungStart: boolean;
  rangeFailSeconds: number; bandwidthBps: number; failEvery: number; truncateEvery: number; stallMs: number; fallbackUnavailable: boolean; capacityExhausted: boolean;
  /** Buffering observations at the same generations before the fixture completes an adaptive handoff. Zero disables it. */
  serverHandoffObservations: number;
  originalMkv: boolean;
  ignoreRemuxSwitch: boolean;
  unindexedMkv: boolean;
  originalLost409: number;
  originalLostAfterSeek: boolean;
  originalLostTruncate: number;
  originalRangeDelayMs: number;
  originalResumeHang: number;
  downloadTruncate: number;
  transcodedDownloads: boolean;
  downloadPrepareFailure: boolean;
  downloadPrepareHold: boolean;
  originalLostVersionUnavailable: boolean;
  /** Session refresh (POST /auth/refresh) fails for this many seconds from when it is set (main.ts). */
  refreshFailSeconds: number;
  /** 500 answers like a server whose database is busy (no retry offered); 503 offers a retry after 2 s. */
  refreshFailStatus: number;
  /** Delay before any refresh answer, to stand in for a server that does not answer. */
  refreshStallMs: number;
  /**
   * The next refresh key stores its replay entry, stalls this long, then answers 409
   * `mutation_outcome_unknown`; that key answers the same 409 at once from then on (main.ts).
   */
  refreshAbandonMs: number;
  /**
   * The next this many audio (track, audiobook, part) and video (film, episode) playback starts are
   * answered 503 `preparation_pending` (retry allowed after a second), as Ether answers a start it is
   * still preparing; each refusal counts one down, so the retry plays (main.ts). Queued (gapless) starts
   * are not refused.
   */
  audioStartPending: number;
  musicSecondTrackUnavailable: boolean;
  videoStartPending: number;
  endVideoAtStart: number;
  endVideoOnTerminalSeek: boolean;
  unsupportedClientBuild: boolean;
  /**
   * The next this many video playback starts are answered 503 `preparing` (class `source`, retry
   * after a second, forty attempts) with a download-queue position counting down, as Ether answers a
   * title whose source it is still finding or downloading (W464); each refusal counts one down.
   */
  videoStartPreparing: number;
  /** The next video playback start is refused 503 `network` (class `transient`, retry allowed after three seconds), a retry that is not the server preparing. */
  videoStartBusyOnce: boolean;
  /** The next this many bootstrap reads return row ids from the preceding feed snapshot. */
  bootstrapStaleReads: number;
  /** The next this many bootstrap reads are refused while the feed is rebuilt. */
  bootstrapChangedReads: number;
  libraryBrowseFailures: number;
  deleteFixtureCollection: boolean;
  bootstrapEmpty: boolean;
  markHomeTrailerPicture: boolean;
  catchUpFixture: boolean;
  /** Local midnight as an epoch minute for the deterministic two-channel schedule. */
  guideMidnightEpochMinute: number;
  guideFirstChannelGap: boolean;
  /** Give the handoff suite a fixed media source on channel 2. */
  liveHandoffFixture: boolean;
  /**
   * The next this many playback starts are answered with the viewer's most recently stopped session,
   * its state shown as `ready`, as Ether rc.15's broker reused a stopped session (main.ts).
   */
  startStoppedSession: number;
  noLiveChannels: boolean;
  failingChannels: boolean;
  fixturePoster404: boolean;
  fixtureBackdrop404: boolean;
  guideProgrammeArtwork: boolean;
  screenDocumentDelayMs: number;
  noLiveLibrary: boolean;
  tallTitleHeader: boolean;
  titleGuideFixture: number;
  plexHomeProfiles: boolean;
  profileGroups: number;
  overlappingHomeProgress: boolean;
  watchOrderFixture: boolean;
  /** Episode credits end before a scene that runs to the end, and none is the tail credits. */
  creditsBeforeScene: boolean;
  searchFilterDelayMs: number;
  typeAheadSearch: boolean;
  typeAheadUpdateDelayMs: number;
}
export const faults: Faults = { adaptiveRungFacts: false, adaptiveWarmReplyDelayMs: 0, adaptiveWarmRejects: 0, serverOwnedRungStart: false, imageSubtitleWindows: false, subtitleWindowFailures: 0, publishedSeek: false, publishedSeekEvictsOnce: false, audioLanguageVersions: false, limit4kDelivery: false, failVersionSwitchOnce: false, keepVersionOnSwitchOnce: false, versionSwitchStallMs: 0, versionSwitchUnavailableOnce: 0, versionReadsBeforeFound: 0, versionRestartUnavailableOnce: false, liveTuneDelayMs: 0, audioOnlyChannel: false, videoStartDelayOnceMs: 0, bootstrapDelayMs: 0, discCreateDelayMs: 0, discStreamPlaylist503s: 0, discCreateTimeouts: 0, discViewerLimit: false, discJavaUnavailable: false, discPointerUnsupported: false, discCapacityFailures: 0, discHDMVOnly: false, discPrepareDelayMs: 0, discIndexStepMs: 0, discPrepareTimeouts: 0, rangeFailSeconds: 0, bandwidthBps: 0, failEvery: 0, truncateEvery: 0, stallMs: 0, fallbackUnavailable: false, capacityExhausted: false, serverHandoffObservations: 0, originalMkv: false, ignoreRemuxSwitch: false, unindexedMkv: false, originalLost409: 0, originalLostAfterSeek: false, originalLostTruncate: 0, originalRangeDelayMs: 0, originalResumeHang: 0, downloadTruncate: 0, transcodedDownloads: process.env.VELA_MOCK_TRANSCODED_DOWNLOADS === '1', downloadPrepareFailure: false, downloadPrepareHold: false, originalLostVersionUnavailable: false, refreshFailSeconds: 0, refreshFailStatus: 500, refreshStallMs: 0, refreshAbandonMs: 0, audioStartPending: 0, musicSecondTrackUnavailable: false, videoStartPending: 0, endVideoAtStart: 0, endVideoOnTerminalSeek: false, unsupportedClientBuild: false, videoStartPreparing: 0, bootstrapStaleReads: 0, bootstrapChangedReads: 0, libraryBrowseFailures: 0, deleteFixtureCollection: false, bootstrapEmpty: false, markHomeTrailerPicture: false, catchUpFixture: false, guideMidnightEpochMinute: 0, guideFirstChannelGap: false, liveHandoffFixture: false, startStoppedSession: 0, noLiveChannels: false, failingChannels: false, fixturePoster404: false, fixtureBackdrop404: false, guideProgrammeArtwork: false, screenDocumentDelayMs: 0, noLiveLibrary: false, tallTitleHeader: false, titleGuideFixture: 0, plexHomeProfiles: false, profileGroups: Number(process.env.VELA_MOCK_PROFILE_GROUPS) || 0, overlappingHomeProgress: false, watchOrderFixture: false, searchFilterDelayMs: Number(process.env.VELA_MOCK_SEARCH_FILTER_DELAY_MS) || 0, typeAheadSearch: process.env.VELA_MOCK_TYPEAHEAD_SEARCH === '1', typeAheadUpdateDelayMs: 250, versionSwitchCapacityOnce: false, videoStartBusyOnce: false, creditsBeforeScene: false };
let segmentCount = 0;
let rangeFailureUntil = 0;
let rangeFailureSetting = 0;
export async function serveMedia(req: Request, resource: string, truncateOriginal = false, etag?: string, ladder?: readonly AdaptiveRung[]): Promise<Response> {
  if (resource === 'master.m3u8' && ladder) {
    const file = Bun.file(join(mediaRoot, resource));
    if (!await file.exists()) return new Response(null, { status: 404 });
    return new Response(req.method === 'HEAD' ? null : adaptiveMaster(await file.text(), ladder), {
      headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' },
    });
  }
  if (resource.startsWith('cea/')) return serveCaptionFixture(req, resource.slice(4));
  if (faults.rangeFailSeconds !== rangeFailureSetting) {
    rangeFailureSetting = faults.rangeFailSeconds;
    rangeFailureUntil = Date.now() + rangeFailureSetting * 1000;
  }
  if (req.headers.has('range') && rangeFailureSetting > 0 && Date.now() < rangeFailureUntil)
    return new Response('Injected temporary range failure', { status: 503 });
  if (resource === 'subtitles/window.vtt') {
    if (req.method === 'GET' && faults.subtitleWindowFailures > 0) {
      faults.subtitleWindowFailures--;
      return new Response('Injected subtitle window unavailable', { status: 503 });
    }
    const query = new URL(req.url).searchParams;
    const cursor = query.get('from_ms') ?? '';
    const from = Number(cursor);
    if (query.get('ether_window') !== '1' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(from))
      return new Response('Invalid subtitle window', { status: 400 });
    const cues = [
      { start: 62_000, end: 65_000, vtt: '00:01:02.000 --> 00:01:05.000\nVela offset HLS subtitle.' },
      { start: 89_000, end: 116_000, vtt: '00:01:29.000 --> 00:01:56.000 line:0%\nVela subtitle across a seek.' },
      { start: 194_000, end: 198_000, vtt: '00:03:14.000 --> 00:03:18.000\nVela subtitle in a later window.' },
    ];
    const complete = from + 120_000 >= 198_000;
    const selected = complete ? cues : cues.filter(cue => cue.end > from && cue.start < from + 120_000);
    const body = `WEBVTT\n\n${selected.map(cue => cue.vtt).join('\n\n')}\n`;
    return new Response(req.method === 'HEAD' ? null : body, { headers: {
      'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Ether-Subtitle-Complete': complete ? '1' : '0',
    } });
  }
  if (resource === 'version-subtitles.vtt') {
    return new Response(req.method === 'HEAD' ? null : 'WEBVTT\n\n00:00:00.000 --> 00:03:00.000\nVela cached edition subtitle.\n', {
      headers: { 'Content-Type': 'text/vtt', 'Cache-Control': 'no-store' },
    });
  }
  if (resource.startsWith('audio/')) return serveAudioFixture(req, resource.slice(6));
  if (resource === 'v720/seek-tail.m3u8') {
    const full = await Bun.file(join(mediaRoot, 'v720/index.m3u8')).text();
    const [header, ...segments] = full.split(/(?=^#EXTINF:)/m);
    // Keep a small EXTINF rounding difference between the published tail and the title clock.
    const head = header!.replace(/^#EXT-X-MEDIA-SEQUENCE:0$/m, `#EXT-X-MEDIA-SEQUENCE:${segments.length - 2}`);
    const last = segments.at(-1)!.replace(/^#EXTINF:[^\n]+/, '#EXTINF:3.98,');
    const tail = head + segments.at(-2)! + last;
    return new Response(req.method === 'HEAD' ? null : tail, {
      headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' },
    });
  }
  // One rung of the master as a playlist of its own (a fixed-rung path beside the adaptive one): its video and audio.
  const rung = /^fixed-(360|540|720)\.m3u8$/.exec(resource)?.[1];
  if (rung) {
    const master = Bun.file(join(mediaRoot, 'master.m3u8'));
    if (!await master.exists()) return Response.json({ error: 'media_not_generated', message: 'Run bun mock-server/scripts/make-media.ts' }, { status: 503 });
    const lines = (await master.text()).split('\n');
    const kept = lines.filter((line, i) => !line.startsWith('#EXT-X-STREAM-INF') && !/^v\d+\//.test(line) ? true
      : line.startsWith('#EXT-X-STREAM-INF') ? lines[i + 1] === `v${rung}/index.m3u8` : line === `v${rung}/index.m3u8`);
    return new Response(req.method === 'HEAD' ? null : kept.join('\n'), { headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' } });
  }
  const original = /^original\/(.+)$/.exec(resource)?.[1];
  if (original !== undefined && !originalFixtureName.test(original)) return new Response('Not found', { status: 404 });
  if (original === undefined && !/^(master\.m3u8|mse-master\.m3u8|ts-master\.m3u8|direct\.(?:mp4|mkv)|direct-unindexed\.mkv|download\.mp4|universal-avc\.mp4|subtitles\.vtt|(?:v(?:360|540|720)|video(?:360|540|720)|pluto360|a_(?:en|es))\/(?:index\.m3u8|init\.mp4|seg-\d+\.m4s)|ts(?:360|540|720)\/(?:index\.m3u8|seg-\d+\.ts))$/.test(resource)) return new Response('Not found', { status: 404 });
  const file = Bun.file(original ? join(formatsRoot, original) : join(mediaRoot, resource));
  if (original && !await file.exists()) return new Response('Not found', { status: 404 });
  if (!await file.exists()) return Response.json({ error: 'media_not_generated', message: 'Run bun mock-server/scripts/make-media.ts' }, { status: 503 });
  const f = { ...faults };
  for (const key of ['bandwidthBps', 'failEvery', 'truncateEvery', 'stallMs'] as const) {
    const q = new URL(req.url).searchParams.get(key);
    if (q !== null && Number.isFinite(Number(q))) f[key] = Math.max(0, Math.min(60_000_000, Number(q)));
  }
  const segment = resource.endsWith('.m4s') || resource.endsWith('.ts'), count = segment ? ++segmentCount : 0;
  if (segment && f.failEvery > 0 && count % f.failEvery === 0) return new Response('Injected source failure', { status: 502 });
  const audio = resource.startsWith('a_');
  const headers = new Headers({ 'Content-Type': original ? originalTypes[original.slice(original.lastIndexOf('.') + 1)]! : resource.endsWith('.mkv') ? 'video/x-matroska' : resource.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : resource.endsWith('.vtt') ? 'text/vtt' : resource.endsWith('.ts') ? 'video/mp2t' : resource.endsWith('.m4s') ? (audio ? 'audio/iso.segment' : 'video/iso.segment') : (audio ? 'audio/mp4' : 'video/mp4'), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  let start = 0, end = file.size - 1, status = 200;
  if (etag) headers.set('ETag', etag);
  const ifRange = req.headers.get('if-range');
  const ignoreRange = !!(etag && ifRange && ifRange !== etag);
  const range = ignoreRange ? null : req.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
    start = m[1] ? Number(m[1]) : Math.max(0, file.size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), end) : end;
    if (start > end || start >= file.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
    headers.set('Content-Range', `bytes ${start}-${end}/${file.size}`); status = 206;
  }
  // Cap the unindexed original's readable prefix so a far seek cannot be served from mpv's cache.
  // The remux and the indexed control file retain their complete media.
  const readLimit = resource === 'direct-unindexed.mkv' ? 8 * 1024 * 1024 : file.size;
  if (start >= readLimit) return new Response('Injected original range read failure', { status: 502 });
  const length = end - start + 1;
  headers.set('Content-Length', String(length));
  // The adaptive fixture starts with one explicit paced response and one legacy
  // chunked response. Subsequent fragments are complete when requested.
  const legacyPaced = !!ladder && !range && resource === 'v360/seg-001.m4s';
  if (ladder && !range && resource === 'v360/seg-000.m4s') headers.set('X-Ether-Paced', '1');
  if (legacyPaced) {
    headers.set('Accept-Ranges', 'none');
    headers.delete('Content-Length');
  }
  if (req.method === 'HEAD') return new Response(null, { status, headers });
  const truncate = end >= readLimit || truncateOriginal || (segment && f.truncateEvery > 0 && count % f.truncateEvery === 0);
  // Bun automatically applies Range to a file-backed response. Use the chunk reader below
  // when If-Range rejected the client's validator and the full original must be sent.
  // Force separated body reads in the adaptive fixture so throughput is measurable on localhost.
  const bandwidthBps = f.bandwidthBps || (ladder && segment ? 8_000_000 : 0);
  if (!ignoreRange && !bandwidthBps && !f.stallMs && !truncate) return new Response(file.slice(start, end + 1), { status, headers });
  // Bun sends ReadableStream responses chunked, dropping Content-Length.
  // The local gate proxy can preserve the known size for native media loaders.
  if (!legacyPaced && !truncate && process.env.VELA_MOCK_PROXY_MEDIA_LENGTH === '1')
    headers.set('X-Vela-Mock-Media-Length', String(length));
  const stop = end >= readLimit ? readLimit : truncate ? start + Math.floor(length / 2) : end + 1;
  let pos = start, first = true, cancelled = false;
  const wait = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(done, ms); function done() { clearTimeout(timer); req.signal.removeEventListener('abort', done); resolve(); } req.signal.addEventListener('abort', done, { once: true }); if (req.signal.aborted) done(); });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (first) { first = false; if (f.stallMs) await wait(Math.min(f.stallMs, 60000)); }
      if (cancelled || req.signal.aborted) { if (!cancelled) controller.close(); return; }
      if (pos >= stop) {
        if (truncateOriginal) controller.close();
        else if (truncate) controller.error(new Error('Injected truncated segment'));
        else controller.close();
        return;
      }
      const size = bandwidthBps ? Math.max(1, Math.min(16384, Math.floor(bandwidthBps / 8 / 10))) : 16384;
      const next = Math.min(stop, pos + size), bytes = new Uint8Array(await file.slice(pos, next).arrayBuffer());
      if (bandwidthBps) await wait(bytes.length * 8000 / bandwidthBps);
      if (cancelled) return;
      pos = next; controller.enqueue(bytes);
    }, cancel() { cancelled = true; },
  });
  return new Response(body, { status, headers });
}

async function serveCaptionFixture(req: Request, resource: string): Promise<Response> {
  if (resource === 'master.m3u8') return new Response(
    '#EXTM3U\n#EXT-X-VERSION:7\n' +
    '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="English",LANGUAGE="en",INSTREAM-ID="CC1"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=330000,CODECS="avc1.4d400d,mp4a.40.2",CLOSED-CAPTIONS="cc"\nindex.m3u8\n',
    { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } },
  );
  if (resource === 'index.m3u8') return new Response(
    '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:9\n#EXT-X-MAP:URI="init.mp4"\n' +
    '#EXTINF:8.042667,\npart-0.m4s\n#EXT-X-ENDLIST\n',
    { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } },
  );
  if (resource !== 'init.mp4' && resource !== 'part-0.m4s')
    return new Response('Unknown caption fixture resource', { status: 404 });
  const file = Bun.file(new URL('../modules/vela-player/test/fixtures/fragmented-cea-avc.mp4', import.meta.url));
  const view = new DataView(await file.arrayBuffer());
  let mediaStart = 0;
  while (mediaStart + 8 <= view.byteLength) {
    if (view.getUint32(mediaStart + 4) === 0x6d6f6f66) break; // moof
    const size = view.getUint32(mediaStart);
    if (size < 8) return new Response('Invalid caption fixture', { status: 500 });
    mediaStart += size;
  }
  const part = resource === 'init.mp4' ? file.slice(0, mediaStart) : file.slice(mediaStart);
  return new Response(req.method === 'HEAD' ? null : part, {
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(part.size) },
  });
}
