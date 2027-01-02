import { join } from 'node:path';
import { rebaseFragment } from './live-fragment';
import { mediaRoot, serveMedia } from './media';

// One shared broadcast clock; URLs keep sequence identity across playlist refreshes. With catch-up
// (VELA_MOCK_CATCHUP, on unless 0) the broadcast began 66 minutes before the mock did, past the
// 60-minute rewind window, so a channel opens with a full window that slides, as on a channel
// Ether has run for hours: the gate never depends on mock uptime to reach that case.
export const catchUpEnabled = process.env.VELA_MOCK_CATCHUP !== '0';
const timeshiftRaw = process.env.VELA_MOCK_TIMESHIFT_MINUTES;
export const timeshiftMinutes = catchUpEnabled ? Math.max(0, Math.min(240, Number(timeshiftRaw === undefined || timeshiftRaw === '' ? 60 : timeshiftRaw) || 0)) : 0;
/** How old the broadcast is when the mock starts (VELA_MOCK_LIVE_AGE_MINUTES; 66 when unset,
 * an empty pass-through counts as unset): past VELA_MOCK_TIMESHIFT_MINUTES the rewind
 * window is full and slides. Set it below the window for a still-growing window. */
const ageRaw = process.env.VELA_MOCK_LIVE_AGE_MINUTES;
const ageMinutes = Number(ageRaw === undefined || ageRaw === '' ? 66 : ageRaw);
const epoch = Date.now() - (timeshiftMinutes ? (Number.isFinite(ageMinutes) && ageMinutes >= 0 ? ageMinutes : 66) * 60_000 : 60_000);
/**
 * mediaLeadSeconds: every live segment's media starts this much later than its playlist time, as a
 * relay starting from its backlog published it (Ether, November 2026: 5 s). A player that parks at
 * the playlist's time sits in front of a hole it never fills.
 * takeoverSeconds: the server converting the channel dies this long after the channel opened, and
 * another one takes the session over (serveTakeover).
 * stallEvery, stallSeconds: every so many seconds nothing new is published for so long, and then all of it at
 * once, as a provider that hiccups: a player runs dry and is left that much further behind.
 * stallAt: the same once, from this wall-clock instant; `stallNow: seconds` in the request starts one.
 */
export const liveFaults = { gapEvery: 0, delayEvery: 0, delayMs: 8000, mediaLeadSeconds: 0, rewindSegments: 0, pluto: 0, takeoverSeconds: 0, stallEvery: 0, stallSeconds: 0, stallAt: 0 };
/** The newest published segment's sequence number. */
export const edgeSequence = (now = Date.now()) => {
  const every = liveFaults.stallEvery * 1000;
  const into = every ? (now - epoch) % every : liveFaults.stallAt ? now - liveFaults.stallAt : 0;
  const missing = into > 0 && into < liveFaults.stallSeconds * 1000 ? into : 0;
  return Math.floor((now - epoch - missing) / 4000);
};
/** The segment carrying a wall-clock instant (negative before the broadcast began: the archive). */
export const sequenceAt = (ms: number) => Math.floor((ms - epoch) / 4000);
const windowSegments = () => liveFaults.rewindSegments || (timeshiftMinutes ? timeshiftMinutes * 15 : 12);
export function liveWindow() {
  const edgeSeq = edgeSequence(), edge = edgeSeq * 4;
  // As Ether publishes it (frontend.LiveAnchor): the anchor is the first segment in the
  // published playlist and that segment's time on the broadcast clock, the same anchor the
  // playlist response headers carry. Vela's packet runtime (https or localhost) refuses a
  // live playlist it cannot anchor.
  const firstSeq = Math.max(0, edgeSeq - windowSegments());
  return { mode: 'adaptive' as const, anchor: { mediaSequence: firstSeq, windowStartSeconds: firstSeq * 4 }, windowStartSeconds: firstSeq * 4, liveEdgeSeconds: edge, maxDriftSeconds: 45,
    ...(timeshiftMinutes ? { timeshift: { maxMinutes: timeshiftMinutes }, edgeAt: new Date(epoch + edgeSeq * 4000).toISOString() } : {}) };
}
/** A programme from the archive, on its own timeline from zero: its start, and its end (still airing: open). */
export function archiveWindow(startSeq: number, endSeq: number | null) {
  const edgeSeq = Math.min(edgeSequence(), endSeq ?? Infinity);
  return { edge: Math.max(0, edgeSeq - startSeq) * 4, edgeAt: new Date(epoch + edgeSeq * 4000).toISOString(), ended: endSeq !== null && endSeq <= edgeSequence() };
}
export const liveHandoffPathId = 'live-handoff';

const headers = { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' };

// The muted browser gate exercises the video timeline with the generated video-only
// CMAF ladder. GStreamer's muxed audio and video queues can deadlock on a seek flush.
export const videoOnlyLive = process.env.VELA_MOCK_VIDEO_ONLY_LIVE === '1';
function liveFile(resource: string): string {
  return videoOnlyLive ? resource.replace(/^v(360|540|720)\//, 'video$1/') : resource;
}

/** One fixture segment for a sequence number, its decode times moved `shift` seconds earlier. */
async function segmentBytes(variant: string, seq: number, shift: number): Promise<ArrayBuffer> {
  const k = ((seq % 15) + 15) % 15, cycle = Math.floor(seq / 15);
  return rebaseFragment(
    join(mediaRoot, liveFile(`${variant}/init.mp4`)),
    join(mediaRoot, liveFile(`${variant}/seg-${String(k).padStart(3, '0')}.m4s`)),
    cycle * 60 - shift,
  );
}

/**
 * A programme from the archive: `archive/<startSeq>/<endSeq|open>/…`. Its playlist runs from the
 * programme's first segment, rebased so the programme starts at zero: an ended one is on-demand
 * media (ENDLIST), one still airing an EVENT playlist that grows with the broadcast (Start over).
 */
async function serveArchive(req: Request, startSeq: number, endSeq: number | null, rest: string): Promise<Response> {
  if (rest === 'master.m3u8') return serveLive(req, rest);
  const playlist = /^(v360|v540|v720)\/index\.m3u8$/.exec(rest);
  if (playlist) {
    const last = Math.min(edgeSequence(), endSeq ?? Infinity), ended = endSeq !== null && endSeq <= edgeSequence();
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS', '#EXT-X-TARGETDURATION:4', `#EXT-X-PLAYLIST-TYPE:${ended ? 'VOD' : 'EVENT'}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MAP:URI="init.mp4"'];
    for (let seq = startSeq; seq < last; seq++) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(epoch + seq * 4000).toISOString()}`, '#EXTINF:4.000,', `segment-${seq}.m4s`);
    if (ended) lines.push('#EXT-X-ENDLIST');
    return new Response(lines.join('\n') + '\n', { headers });
  }
  const segment = /^(v360|v540|v720)\/segment-(-?\d+)\.m4s$/.exec(rest);
  if (segment) {
    const seq = Number(segment[2]);
    if (!Number.isSafeInteger(seq) || seq < startSeq || seq >= Math.min(edgeSequence(), endSeq ?? Infinity)) return new Response('Not in the archive', { status: 404 });
    const bytes = await segmentBytes(segment[1]!, seq, startSeq * 4);
    return new Response(req.method === 'HEAD' ? null : bytes, { headers: { 'Content-Type': 'video/iso.segment', 'Cache-Control': 'no-store', 'Content-Length': String(bytes.byteLength) } });
  }
  return serveMedia(req, liveFile(rest));
}

export async function serveLive(req: Request, resource: string): Promise<Response> {
  if (resource.startsWith('takeover/')) return serveTakeover(req, resource.slice('takeover/'.length));
  if (resource.startsWith('pluto/')) return servePluto(req, resource.slice('pluto/'.length));
  const archive = /^archive\/(-?\d+)\/(-?\d+|open)\/(.+)$/.exec(resource);
  if (archive) return serveArchive(req, Number(archive[1]), archive[2] === 'open' ? null : Number(archive[2]), archive[3]!);
  if (resource === 'master.m3u8') {
    const text = await Bun.file(join(mediaRoot, resource)).text();
    // The generated video ladder already contains English audio. Avoid a second
    // independent audio timeline in the small mock live fixture.
    const master = text.split('\n').filter(line => !line.startsWith('#EXT-X-MEDIA:')).map(line => line.replace(',AUDIO="audio"', '')).join('\n');
    return new Response(videoOnlyLive ? master.replaceAll(',mp4a.40.2', '') : master, { headers });
  }
  const playlist = /^(v360|v540|v720)\/index\.m3u8$/.exec(resource);
  if (playlist) {
    const edge = edgeSequence(), first = Math.max(0, edge - windowSegments());
    // Ether's live playlists carry a negative EXT-X-START (its target latency), so a player
    // that joins by the playlist alone lands near the edge, not at the window's first segment.
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS', '#EXT-X-TARGETDURATION:4', `#EXT-X-MEDIA-SEQUENCE:${first}`, '#EXT-X-START:TIME-OFFSET=-12.000,PRECISE=NO', '#EXT-X-MAP:URI="init.mp4"'];
    for (let seq = first; seq < edge; seq++) {
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(epoch + seq * 4000).toISOString()}`, '#EXTINF:4.000,');
      if (liveFaults.gapEvery > 0 && seq % liveFaults.gapEvery === 0) lines.push('#EXT-X-GAP');
      lines.push(`segment-${seq}.m4s`);
    }
    // Ether anchors every live media playlist: its first sequence and that segment's time. Vela's
    // packet runtime (https or localhost) refuses a live playlist without one.
    return new Response(lines.join('\n') + '\n', { headers: { ...headers, 'X-Ether-Live-Media-Sequence': String(first), 'X-Ether-Live-Window-Start': String(first * 4) } });
  }
  const segment = /^(v360|v540|v720)\/segment-(\d+)\.m4s$/.exec(resource);
  if (segment) {
    const seq = Number(segment[2]);
    if (!Number.isSafeInteger(seq) || seq >= Math.floor((Date.now() - epoch) / 4000)) return new Response('Not published', { status: 404 });
    if (liveFaults.gapEvery > 0 && seq % liveFaults.gapEvery === 0) return new Response('Upstream gap', { status: 410 });
    if (liveFaults.delayEvery > 0 && seq % liveFaults.delayEvery === 0) {
      await new Promise<void>(resolve => { const timer = setTimeout(done, Math.min(60000, liveFaults.delayMs)); function done() { clearTimeout(timer); req.signal.removeEventListener('abort', done); resolve(); } req.signal.addEventListener('abort', done, { once: true }); if (req.signal.aborted) done(); });
      if (req.signal.aborted) return new Response(null, { status: 499 });
    }
    const bytes = await segmentBytes(segment[1]!, seq, -liveFaults.mediaLeadSeconds);
    return new Response(req.method === 'HEAD' ? null : bytes, { headers: { 'Content-Type': 'video/iso.segment', 'Cache-Control': 'no-store', 'Content-Length': String(bytes.byteLength) } });
  }
  return serveMedia(req, liveFile(resource));
}

const PLUTO_SEGMENT_SECONDS = 5;
const PLUTO_SEGMENTS_PER_PERIOD = 3;

function plutoEdge() {
  return Math.floor((Date.now() - epoch) / (PLUTO_SEGMENT_SECONDS * 1000));
}

export function plutoWindow() {
  const edge = plutoEdge();
  const first = Math.max(0, edge - 6);
  return {
    mode: 'adaptive' as const, windowStartSeconds: first * PLUTO_SEGMENT_SECONDS,
    liveEdgeSeconds: edge * PLUTO_SEGMENT_SECONDS, maxDriftSeconds: 45,
    anchor: { mediaSequence: first, windowStartSeconds: first * PLUTO_SEGMENT_SECONDS },
  };
}

/** Five-second GOPs with an HLS discontinuity at each loop boundary. */
export async function servePluto(req: Request, resource: string): Promise<Response> {
  if (resource === 'index.m3u8') {
    const { anchor: { mediaSequence: first }, liveEdgeSeconds, windowStartSeconds } = plutoWindow();
    const edge = liveEdgeSeconds / PLUTO_SEGMENT_SECONDS;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS',
      '#EXT-X-TARGETDURATION:5', `#EXT-X-MEDIA-SEQUENCE:${first}`,
      `#EXT-X-DISCONTINUITY-SEQUENCE:${Math.floor(first / PLUTO_SEGMENTS_PER_PERIOD)}`,
      '#EXT-X-MAP:URI="init.mp4"'];
    for (let seq = first; seq < edge; seq++) {
      if (seq > first && seq % PLUTO_SEGMENTS_PER_PERIOD === 0) lines.push('#EXT-X-DISCONTINUITY');
      lines.push('#EXTINF:5.000,', `segment-${seq}.m4s`);
    }
    return new Response(lines.join('\n') + '\n', { headers: {
      ...headers, 'X-Ether-Live-Media-Sequence': String(first), 'X-Ether-Live-Window-Start': String(windowStartSeconds),
    } });
  }
  if (resource === 'init.mp4') return serveMedia(req, 'pluto360/init.mp4');
  const seq = Number(/^segment-(\d+)\.m4s$/.exec(resource)?.[1]);
  if (!Number.isSafeInteger(seq) || seq >= plutoEdge()) return new Response('Not published', { status: 404 });
  const period = Math.floor(seq / PLUTO_SEGMENTS_PER_PERIOD);
  const segment = `seg-${String(seq % PLUTO_SEGMENTS_PER_PERIOD).padStart(3, '0')}.m4s`;
  const bytes = await rebaseFragment(join(mediaRoot, 'pluto360/init.mp4'), join(mediaRoot, 'pluto360', segment),
    period * PLUTO_SEGMENTS_PER_PERIOD * PLUTO_SEGMENT_SECONDS);
  return new Response(req.method === 'HEAD' ? null : bytes, {
    headers: { 'Content-Type': 'video/iso.segment', 'Cache-Control': 'no-store', 'Content-Length': String(bytes.byteLength) },
  });
}

const TAKEOVER_SEGMENT_SECONDS = 4;
const TAKEOVER_BACKLOG = 3;
/** Nothing new is published between the first encoder's end and the second one's first segment. */
const TAKEOVER_SILENCE_SECONDS = 7;
let takeoverOpened = 0;

/**
 * As Ether publishes a channel whose converting server died (three servers, December 2026): the
 * playlist starts again at the next sequence number with only the second encoder's segments, behind
 * a discontinuity and with its own init (another picture size and codec configuration). The window
 * goes on where the first encoder ended, while the second one's media timestamps begin at zero.
 */
function takeoverState(now = Date.now()) {
  takeoverOpened ||= now;
  const age = (now - takeoverOpened) / 1000, end = liveFaults.takeoverSeconds;
  const published = (seconds: number) => TAKEOVER_BACKLOG + Math.floor(seconds / TAKEOVER_SEGMENT_SECONDS);
  const before = published(Math.min(age, end));
  const again = age - end - TAKEOVER_SILENCE_SECONDS;
  if (again < 0) return { first: 0, edge: before, start: 0, second: false, handover: Infinity };
  const handover = published(end);
  return { first: handover, edge: handover + Math.max(1, published(again) - 1), second: true, handover,
    start: handover * TAKEOVER_SEGMENT_SECONDS };
}

export function takeoverWindow(opening = false) {
  if (opening) takeoverOpened = 0;
  const { first, edge, start } = takeoverState();
  return { mode: 'adaptive' as const, windowStartSeconds: start, maxDriftSeconds: 45,
    liveEdgeSeconds: start + (edge - first) * TAKEOVER_SEGMENT_SECONDS,
    anchor: { mediaSequence: first, windowStartSeconds: start } };
}

async function serveTakeover(req: Request, resource: string): Promise<Response> {
  const { first, edge, start, second, handover } = takeoverState();
  if (resource === 'index.m3u8') {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${TAKEOVER_SEGMENT_SECONDS}`,
      `#EXT-X-MEDIA-SEQUENCE:${first}`, '#EXT-X-START:TIME-OFFSET=-8.000,PRECISE=NO',
      ...(second ? ['#EXT-X-DISCONTINUITY-SEQUENCE:0', '#EXT-X-DISCONTINUITY'] : []),
      `#EXT-X-MAP:URI="init${second ? '-2' : ''}.mp4"`];
    for (let seq = first; seq < edge; seq++) lines.push(`#EXTINF:${TAKEOVER_SEGMENT_SECONDS}.000,`, `segment-${seq}.m4s`);
    return new Response(lines.join('\n') + '\n', { headers: { ...headers,
      'X-Ether-Live-Media-Sequence': String(first), 'X-Ether-Live-Window-Start': String(start) } });
  }
  if (resource === 'init.mp4') return serveMedia(req, liveFile('v540/init.mp4'));
  if (resource === 'init-2.mp4') return serveMedia(req, liveFile('v360/init.mp4'));
  const seq = Number(/^segment-(\d+)\.m4s$/.exec(resource)?.[1]);
  if (!Number.isSafeInteger(seq) || seq >= edge) return new Response('Not published', { status: 404 });
  const bytes = seq >= handover ? await segmentBytes('v360', seq - handover, 0) : await segmentBytes('v540', seq, 0);
  return new Response(req.method === 'HEAD' ? null : bytes, {
    headers: { 'Content-Type': 'video/iso.segment', 'Cache-Control': 'no-store', 'Content-Length': String(bytes.byteLength) },
  });
}
