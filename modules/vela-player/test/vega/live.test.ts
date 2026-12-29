import { describe, expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/player-api';
import { parsePlaylist } from '../../web/engine/hls';
import {
  buildLiveSnapshot,
  buildLiveSnapshotFromSeekRange,
  catchUpTarget,
  createLiveWindowState,
  mergeLivePlaylist,
  planLiveSeek,
  playlistRefreshDelayMs,
  selectLiveStartIndex,
  shakaStartTime,
} from '../../src/vega/live';

function makePlan(overrides: Partial<PlaybackPlan> = {}): PlaybackPlan {
  return {
    sessionId: 'sess-live-1',
    revision: 1,
    sourceGeneration: 1,
    seekGeneration: 0,
    channelId: 'ch-1',
    state: 'playing',
    positionSeconds: 0,
    paths: [
      {
        id: 'hls-1',
        kind: 'remux',
        transport: 'hls',
        readiness: 'ready',
        url: 'http://10.77.0.1:32550/sessions/media/live/index.m3u8',
        mimeType: 'application/vnd.apple.mpegurl',
        qualities: [],
        boundaries: [],
      },
    ],
    selectedPathId: 'hls-1',
    audioTracks: [],
    subtitleTracks: [],
    selectedSubtitleTrackId: null,
    chapters: [],
    fallback: { state: 'idle' },
    live: {
      mode: 'adaptive',
      windowStartSeconds: 100,
      liveEdgeSeconds: 124,
      timeshift: { maxMinutes: 30 },
      anchor: { mediaSequence: 50, windowStartSeconds: 100 },
    },
    ...overrides,
  };
}

function makePlaylistText(mediaSequence: number, count: number, opts?: { ended?: boolean; gapIndex?: number }) {
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:4',
    `#EXT-X-MEDIA-SEQUENCE:${mediaSequence}`,
    '#EXT-X-MAP:URI="init.mp4"',
  ];
  for (let i = 0; i < count; i++) {
    if (opts?.gapIndex === i) lines.push('#EXT-X-GAP');
    lines.push('#EXTINF:4.000,');
    lines.push(`seg-${mediaSequence + i}.m4s`);
  }
  if (opts?.ended) lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

describe('Vega Live TV playlist refresh & DVR state', () => {
  const baseUrl = 'http://10.77.0.1:32550/sessions/media/live/index.m3u8';

  test('aligns sliding-window live playlists monotonically using server anchor and sequence numbers', () => {
    const plan = makePlan();
    const initial = createLiveWindowState(plan, 10_000);
    const p1 = parsePlaylist(makePlaylistText(50, 6), baseUrl);
    const m1 = mergeLivePlaylist(initial, p1, 10_500);
    expect(m1.state.windowStartSeconds).toBe(100);
    expect(m1.state.edgeSeconds).toBe(124);
    expect(m1.newSegments.map(s => s.sequence)).toEqual([50, 51, 52, 53, 54, 55]);

    const p2 = parsePlaylist(makePlaylistText(52, 6), baseUrl);
    const m2 = mergeLivePlaylist(m1.state, p2, 12_500, m1.segments, p1);
    expect(m2.changed).toBe(true);
    expect(m2.reset).toBe(false);
    expect(m2.state.windowStartSeconds).toBe(108);
    expect(m2.state.edgeSeconds).toBe(132);
    expect(m2.newSegments.map(s => s.sequence)).toEqual([56, 57]);
    expect(m2.newSegments[0]!.start).toBe(124);
    expect(m2.newSegments[1]!.start).toBe(128);
  });

  test('computes responsive refresh cadence with backoff on unchanged playlists', () => {
    expect(playlistRefreshDelayMs(4, 0)).toBe(2000);
    expect(playlistRefreshDelayMs(4, 2)).toBe(2000);
    expect(playlistRefreshDelayMs(4, 3)).toBe(4000);
    expect(playlistRefreshDelayMs(1, 0)).toBe(1000);
    expect(playlistRefreshDelayMs(20, 4)).toBe(6000);
  });

  test('joins live streams near the live edge and honors explicit DVR/timeshift positions', () => {
    const plan = makePlan();
    const initial = createLiveWindowState(plan, 10_000);
    const p1 = parsePlaylist(makePlaylistText(50, 6), baseUrl);
    const m1 = mergeLivePlaylist(initial, p1, 10_500);

    expect(selectLiveStartIndex(m1.segments, true, null, 10)).toBe(3);
    expect(selectLiveStartIndex(m1.segments, true, 106, 10)).toBe(1);
    expect(selectLiveStartIndex(m1.segments, false, null, 10)).toBe(0);
  });

  test('chooses null Shaka startTime for live-edge join and explicit offset for timeshift/VOD', () => {
    const live = makePlan();
    expect(shakaStartTime(live, 0, 100)).toBeNull();
    // Ether's fresh plan is generation 1 at the live edge (124): join, never wait past the last piece.
    expect(shakaStartTime(makePlan({ seekGeneration: 1, positionSeconds: 124 }), 124, 100)).toBeNull();
    expect(shakaStartTime(makePlan({ seekGeneration: 1, positionSeconds: 112 }), 112, 100)).toBeNull();
    expect(shakaStartTime(makePlan({ seekGeneration: 2, positionSeconds: 126 }), 126, 100)).toBeNull();
    expect(shakaStartTime(makePlan({ seekGeneration: 2, positionSeconds: 124 }), 124, 100)).toBeNull();
    expect(shakaStartTime(makePlan({ seekGeneration: 2, positionSeconds: 112 }), 112, 100)).toBe(12);
    expect(shakaStartTime(makePlan({ live: { mode: 'startOver', windowStartSeconds: 100, liveEdgeSeconds: 300 } }), 100, 100)).toBe(0);
    expect(shakaStartTime(makePlan({ live: undefined, channelId: undefined, positionSeconds: 45 }), 45, 0)).toBe(45);
  });

  test('a generation-one quality change or reload keeps the watched position', () => {
    const paused = makePlan({ seekGeneration: 1, sourceGeneration: 1, positionSeconds: 120,
      live: { mode: 'adaptive', liveEdgeSeconds: 240 } });
    expect(shakaStartTime(paused, 120, 0)).toBeNull();
    expect(shakaStartTime({ ...paused, sourceGeneration: 2 }, 120, 0)).toBe(120);
    expect(shakaStartTime(paused, 120, 0, false)).toBe(120);
    expect(shakaStartTime(paused, 240, 0, false)).toBeNull();
    // The local cursor is still behind the current playlist, despite exceeding the plan's old edge.
    expect(shakaStartTime(paused, 360, 100, false, true)).toBe(260);
  });

  test('builds LiveSnapshot from Shaka seekRange and falls back to server edge before metadata', () => {
    const plan = makePlan();
    const fromRange = buildLiveSnapshotFromSeekRange(plan, { start: 0, end: 60 }, 100, 130, 10_000, false, false);
    expect(fromRange).not.toBeNull();
    expect(fromRange!.edgeSource).toBe('seekable');
    expect(fromRange!.windowStartSeconds).toBe(100);
    expect(fromRange!.edgeSeconds).toBe(160);
    expect(fromRange!.driftSeconds).toBe(20);
    expect(fromRange!.canCatchUp).toBe(true);

    const fromServer = buildLiveSnapshotFromSeekRange(plan, undefined, 100, 114, 10_000, false, true);
    expect(fromServer!.edgeSource).toBe('server');
    expect(fromServer!.edgeSeconds).toBe(124);
    expect(fromServer!.reconnecting).toBe(true);

    expect(buildLiveSnapshotFromSeekRange(makePlan({ live: undefined }), { start: 0, end: 60 }, 0, 10, 10_000, false, false)).toBeNull();
  });

  test('a rewind window does not make a channel at live show a catch-up action', () => {
    const plan = makePlan();
    const range = { start: 0, end: 60 };
    const snapshotAt = (position: number, wasBehind: boolean, source = plan) =>
      buildLiveSnapshotFromSeekRange(source, range, 100, position, 10_000, wasBehind, false);
    expect(snapshotAt(150, false)?.canCatchUp).toBe(false);
    expect(snapshotAt(144, false)?.canCatchUp).toBe(false);
    expect(snapshotAt(138, false)?.canCatchUp).toBe(true);
    expect(snapshotAt(144, true)?.canCatchUp).toBe(true);
    expect(snapshotAt(147, true)?.canCatchUp).toBe(false);
    expect(snapshotAt(150, false, { ...plan, live: { ...plan.live!, mode: 'startOver' } })?.canCatchUp).toBe(true);
  });

  test('reports LiveSnapshot drift, gap delivery, delayed segments, and catchUp target', () => {
    const plan = makePlan();
    const initial = createLiveWindowState(plan, 10_000);
    const p1 = parsePlaylist(makePlaylistText(50, 6), baseUrl);
    const m1 = mergeLivePlaylist(initial, p1, 10_500);

    const liveSnap = buildLiveSnapshot(plan, m1.state, 102, 11_000, false);
    expect(liveSnap).not.toBeNull();
    expect(liveSnap!.windowStartSeconds).toBe(100);
    expect(liveSnap!.edgeSeconds).toBe(124);
    expect(liveSnap!.driftSeconds).toBe(12);
    expect(liveSnap!.delivery).toBe('available');
    expect(liveSnap!.canCatchUp).toBe(true);
    expect(catchUpTarget(m1.state)).toBe(116);

    const delayed = buildLiveSnapshot(plan, m1.state, 114, 30_000, false);
    expect(delayed!.delivery).toBe('segment-delayed');

    const pGap = parsePlaylist(makePlaylistText(51, 6, { gapIndex: 4 }), baseUrl);
    const mGap = mergeLivePlaylist(m1.state, pGap, 13_000, m1.segments, p1);
    const gapSnap = buildLiveSnapshot(plan, mGap.state, 114, 13_100, false);
    expect(gapSnap!.delivery).toBe('upstream-gap');
  });

  test('routes in-buffer timeshift seeks locally and out-of-buffer DVR seeks to the server', () => {
    const plan = makePlan();
    const initial = createLiveWindowState(plan, 10_000);
    const p1 = parsePlaylist(makePlaylistText(50, 6), baseUrl);
    const m1 = mergeLivePlaylist(initial, p1, 10_500);

    const local = planLiveSeek(114, m1.state, [{ start: 112, end: 120 }], true, true);
    expect(local).toEqual({ kind: 'local', mediaTime: 14, positionSeconds: 114 });

    const remote = planLiveSeek(102, m1.state, [{ start: 112, end: 120 }], true, true);
    expect(remote).toEqual({ kind: 'server', positionSeconds: 102 });

    const clamped = planLiveSeek(999, m1.state, [{ start: 112, end: 124 }], true, true);
    expect(clamped.positionSeconds).toBe(123.5);
  });
});
