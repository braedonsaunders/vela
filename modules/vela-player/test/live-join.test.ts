import { expect, test } from 'bun:test';
import { joinsLiveEdge, liveJoinPosition, nativeLiveStart } from '../web/engine/host/live-join';

const target = 12;
const opening = { live: true, liveWindowStart: 0, liveEdge: 8 };

test('a fresh tune at the live edge opens on the published pieces, not past them', () => {
  // Two pieces of four seconds, no rewind: start with both in hand.
  expect(liveJoinPosition(opening, 8, target, false)).toBe(0);
  expect(liveJoinPosition({ live: true, liveWindowStart: 100, liveEdge: 148 }, 148, target, false)).toBe(136);
  // The plan's edge can already be older than the viewer's own position.
  expect(liveJoinPosition({ live: true, liveWindowStart: 100, liveEdge: 148 }, 150, target, false)).toBe(136);
});

test('a position behind the edge is kept, with or without a seek', () => {
  const rewound = { live: true, liveWindowStart: 100, liveEdge: 400 };
  expect(liveJoinPosition(rewound, 250, target, false)).toBe(250);
  expect(liveJoinPosition(rewound, 250, target, true)).toBe(250);
});

test('a sought position that slid out of the window joins the edge', () => {
  const window = { live: true, liveWindowStart: 100, liveEdge: 400 };
  expect(liveJoinPosition(window, 20, target, true)).toBe(388);
  expect(liveJoinPosition(window, 0, target, false)).toBe(0);
});

test('start over, titles and plans without an edge keep their position', () => {
  expect(liveJoinPosition({ ...opening, startOver: true }, 8, target, false)).toBe(8);
  expect(liveJoinPosition({ live: true }, 8, target, false)).toBe(8);
  expect(liveJoinPosition({}, 95, target, false)).toBe(95);
});

test('only a live plan at or past its edge joins the live edge', () => {
  expect(joinsLiveEdge(opening, 8)).toBe(true);
  expect(joinsLiveEdge(opening, 9)).toBe(true);
  expect(joinsLiveEdge(opening, 5)).toBe(false);
  expect(joinsLiveEdge({ ...opening, startOver: true }, 8)).toBe(false);
  expect(joinsLiveEdge({ live: true }, 8)).toBe(false);
});

test('Safari is sent to live only as far as it can seek', () => {
  const range = (...ends: [number, number][]) => ({ length: ends.length, start: (i: number) => ends[i]![0], end: (i: number) => ends[i]![1] });
  expect(nativeLiveStart(3.84, range())).toBeNull();
  expect(nativeLiveStart(3.84, range([0, 0]))).toBeNull();
  expect(nativeLiveStart(3588, range([4, 3592]))).toBe(3588);
  expect(nativeLiveStart(3598, range([4, 3592]))).toBe(3592);
  expect(nativeLiveStart(2, range([4, 40]))).toBe(4);
});
