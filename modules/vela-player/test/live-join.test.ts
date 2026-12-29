import { expect, test } from 'bun:test';
import { liveJoinPosition, nativeLiveEdgeStart, nativeLiveStart, usesLivePlaylistStart } from '../web/engine/host/live-join';

const target = 12;
const opening = { live: true, liveWindowStart: 0, liveEdge: 8, seekGeneration: 1 };

test('a fresh tune at the live edge opens on the published pieces, not past them', () => {
  // Two pieces of four seconds, no rewind: start with both in hand.
  expect(liveJoinPosition(opening, 8, target, false)).toBe(0);
  expect(liveJoinPosition({ live: true, liveWindowStart: 100, liveEdge: 148 }, 148, target, false)).toBe(136);
  // The plan's edge can already be older than the viewer's own position.
  expect(liveJoinPosition({ live: true, liveWindowStart: 100, liveEdge: 148 }, 150, target, false)).toBe(136);
});

test('a position behind the edge is kept, with or without a seek', () => {
  const rewound = { live: true, liveWindowStart: 100, liveEdge: 400, seekGeneration: 2 };
  expect(liveJoinPosition({ ...rewound, seekGeneration: 1 }, 250, target, false)).toBe(388);
  expect(liveJoinPosition(rewound, 250, target, false)).toBe(250);
  expect(liveJoinPosition(rewound, 250, target, true)).toBe(250);
});

test('a sought position that slid out of the window joins the edge', () => {
  const window = { live: true, liveWindowStart: 100, liveEdge: 400, seekGeneration: 2 };
  expect(liveJoinPosition(window, 20, target, true)).toBe(388);
  expect(liveJoinPosition(window, 0, target, false)).toBe(0);
});

test('Start over and titles keep their position while a live plan without an edge uses its playlist', () => {
  expect(liveJoinPosition({ ...opening, startOver: true }, 8, target, false)).toBe(8);
  expect(liveJoinPosition({ live: true }, 8, target, false)).toBe(0);
  expect(liveJoinPosition({}, 95, target, false)).toBe(95);
});

test('live starts use the current playlist except for Start over and a confirmed rewind', () => {
  expect(usesLivePlaylistStart(opening, 5)).toBe(true);
  expect(usesLivePlaylistStart({ ...opening, seekGeneration: 2 }, 5)).toBe(false);
  expect(usesLivePlaylistStart({ ...opening, seekGeneration: 2 }, 8)).toBe(true);
  expect(usesLivePlaylistStart({ ...opening, seekGeneration: 2 }, 9)).toBe(true);
  expect(usesLivePlaylistStart({ ...opening, startOver: true }, 0)).toBe(false);
  expect(usesLivePlaylistStart({ live: true }, 8)).toBe(true);
});

test('Safari is sent to live only as far as it can seek', () => {
  const range = (...ends: [number, number][]) => ({ length: ends.length, start: (i: number) => ends[i]![0], end: (i: number) => ends[i]![1] });
  expect(nativeLiveStart(3.84, range())).toBeNull();
  expect(nativeLiveStart(3.84, range([0, 0]))).toBeNull();
  expect(nativeLiveStart(3588, range([4, 3592]))).toBe(3588);
  expect(nativeLiveStart(3598, range([4, 3592]))).toBe(3592);
  expect(nativeLiveStart(2, range([4, 40]))).toBe(4);
  expect(nativeLiveEdgeStart(range([0, 0]), 12)).toBeNull();
  expect(nativeLiveEdgeStart(range([4, 40], [40, 40]), 12)).toBe(28);
  expect(nativeLiveEdgeStart(range([4, 8]), 12)).toBe(4);
  // A range without an end takes the server's live position. Without one there is nothing to seek to yet.
  expect(nativeLiveEdgeStart(range([0, Infinity]), 12, 3588)).toBe(3588);
  expect(nativeLiveEdgeStart(range([0, Infinity]), 12)).toBeNull();
});

test('Safari joins the next playable range when the live target lies in a gap', () => {
  const starts = [0, 30, 40, 60], ends = [20, 30, 50, 60];
  const seekable = { length: starts.length, start: (i: number) => starts[i]!, end: (i: number) => ends[i]! };
  expect(nativeLiveStart(18, seekable)).toBe(18);
  expect(nativeLiveStart(38, seekable)).toBe(40);
  expect(nativeLiveStart(55, seekable)).toBe(50);
});

test('a handed-off cursor remains two minutes behind at generation one', () => {
  const paused = { live: true, liveWindowStart: 100, liveEdge: 240, seekGeneration: 1, sourceGeneration: 1 };
  expect(liveJoinPosition(paused, 120, target, false)).toBe(228);
  expect(liveJoinPosition({ ...paused, sourceGeneration: 2 }, 120, target, false)).toBe(120);
  expect(liveJoinPosition(paused, 120, target, false, false)).toBe(120);
  expect(liveJoinPosition({ ...paused, timeshiftRecoveryAtMs: 1000 }, 120, target, false)).toBe(120);
  expect(liveJoinPosition(paused, 240, target, false, false)).toBe(228);
});
