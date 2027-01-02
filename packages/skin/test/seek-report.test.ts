import { expect, test } from 'bun:test';
import { seekReports } from '../src/widgets/player/seek-report';

const at = (position: number, state: 'playing' | 'buffering' | 'paused' = 'playing', seekTarget: number | null = null) =>
  ({ sessionId: 'session', position, state, seekTarget });

test('a jump says who asked for it, once', () => {
  const seeks = seekReports();
  seeks.see(at(5796), 0);
  seeks.ask('timeline-hold', 500);
  seeks.see(at(5796, 'buffering', 4027), 600);
  expect(seeks.take()).toBeUndefined();
  seeks.see(at(4027), 1600);
  expect(seeks.take()).toEqual({ reason: 'timeline-hold', fromSeconds: 5796, toSeconds: 4027 });
  expect(seeks.take()).toBeUndefined();
  seeks.see(at(4028), 2600);
  expect(seeks.take()).toBeUndefined();
});

test('a jump nobody asked for is the player\'s own', () => {
  const seeks = seekReports();
  seeks.see(at(100), 0);
  seeks.ask('step', 1);
  seeks.see(at(120), 20_000);
  expect(seeks.take()).toBeUndefined();
  seeks.see(at(20), 21_000);
  expect(seeks.take()).toMatchObject({ reason: 'player', toSeconds: 20 });
});

test('a landing in two steps keeps its reason, and a later jump has none of it', () => {
  const seeks = seekReports();
  seeks.see(at(3948), 0);
  seeks.ask('timeline', 100);
  seeks.see(at(340), 900);
  expect(seeks.take()).toMatchObject({ reason: 'timeline', fromSeconds: 3948 });
  seeks.see(at(360), 1400);
  expect(seeks.take()).toMatchObject({ reason: 'timeline', toSeconds: 360 });
  seeks.see(at(20), 6000);
  expect(seeks.take()).toMatchObject({ reason: 'player' });
});

test('a stream opened again says where it came back', () => {
  const seeks = seekReports();
  seeks.see(at(1000), 0);
  seeks.ask('reopen', 10_000);
  seeks.see({ ...at(1030), sessionId: 'again' }, 14_000);
  expect(seeks.take()).toEqual({ reason: 'reopen', fromSeconds: 1000, toSeconds: 1030 });
});

test('a new channel or a pause is no jump, and steps in a row are one way', () => {
  const seeks = seekReports();
  seeks.see(at(100), 0);
  seeks.see(at(100, 'paused'), 60_000);
  seeks.see({ ...at(5), sessionId: 'next' }, 61_000);
  expect(seeks.take()).toBeUndefined();
  seeks.see({ ...at(60), sessionId: 'next' }, 62_000);
  seeks.ask('step', 62_100);
  seeks.see({ ...at(50), sessionId: 'next' }, 62_500);
  expect(seeks.take()).toEqual({ reason: 'step', fromSeconds: 5, toSeconds: 50 });
});

test('a seek asked for before the first picture was told of keeps its reason', () => {
  const seeks = seekReports();
  seeks.ask('timeline', 0);
  seeks.see(at(3948), 100);
  seeks.see(at(360), 300);
  expect(seeks.take()).toMatchObject({ reason: 'timeline', fromSeconds: 3948, toSeconds: 360 });
});

test('a short step that buffers longer than it is keeps its reason', () => {
  const seeks = seekReports();
  seeks.see(at(100), 0);
  seeks.ask('step', 100);
  seeks.see(at(100, 'buffering', 110), 200);
  seeks.see(at(110), 12_000);
  expect(seeks.take()).toEqual({ reason: 'step', fromSeconds: 100, toSeconds: 110 });
  // Played up to the stall and on from it is no jump.
  seeks.see(at(114, 'buffering'), 16_000);
  seeks.see(at(114), 30_000);
  expect(seeks.take()).toBeUndefined();
});
