import { expect, test } from 'bun:test';
import { LivePace } from '../src/live/pace';

/** A channel published in 2 s pieces; the player holds everything up to the newest one (at most `hold` seconds). */
function channel({ distance = 9, hold = 50, honours = true, holdBack = 0 } = {}) {
  let held = 0;
  const pace = new LivePace();
  let now = 0, position = 100 - distance, lost = 0, rate = 1, top = 1, stalled = 0, room = Infinity;
  const rejoins: number[] = [];
  const edge = () => 100 + Math.floor(now / 2000) * 2 - held;
  const tick = (waiting = false) => {
    now += 250;
    if (!waiting) position += 0.25 * (honours ? rate : 1);
    const decision = pace.sample({ now, edge: edge() - holdBack, position, buffered: waiting ? 0 : Math.min(hold, edge() - position),
      playing: !waiting, waiting });
    rate = decision.rate;
    top = Math.max(top, rate);
    if (rate > 1) room = Math.min(room, edge() - holdBack - position);
    if (decision.rejoinAt !== undefined) { rejoins.push(decision.rejoinAt); position = decision.rejoinAt; }
    lost = 100 + now / 1000 - position;
  };
  return {
    pace, rejoins,
    play(seconds: number) { for (let i = 0; i < seconds * 4; i++) tick(); return this; },
    stall(seconds: number) { stalled += seconds; for (let i = 0; i < seconds * 4; i++) tick(true); return this; },
    jump(seconds: number) { position += seconds; return this; },
    /** Pieces a source kept back arrive one after the other while the channel plays on. */
    late(seconds: number) { held = seconds; position -= seconds; for (; held > 0; held = Math.max(0, held - 0.5)) tick(); return this; },
    /** The source publishes nothing while the channel plays on. */
    pause(seconds: number) { for (let i = 0; i < seconds * 4; i++) { held += 0.25; tick(); } return this; },
    /** How close to the newest place the engine offers it came while playing faster. */
    get room() { return room; },
    honour(value: boolean) { honours = value; return this; },
    get behind() { return lost; }, get rate() { return rate; }, get top() { return top; },
    resetTop() { top = 1; return this; },
  };
}

test('a steady channel is never sped up', () => {
  const live = channel().play(3600);
  expect(live.top).toBe(1);
  expect(live.behind).toBeCloseTo(9, 0);
});

test('time lost to stalls is made up, a little further back than before', () => {
  const live = channel().play(200);
  for (let i = 0; i < 6; i++) live.stall(4).play(120);
  expect(live.behind).toBeLessThan(25);
  live.play(1500);
  expect(live.behind).toBeGreaterThan(8.5);
  expect(live.behind).toBeLessThan(15);
  expect(live.top).toBeLessThanOrEqual(1.05);
});

test('the room added after a stall wears off', () => {
  const live = channel().play(200).stall(3).play(90);
  const after = live.pace.goal!;
  live.play(3600);
  expect(live.pace.goal!).toBeLessThan(after - 1.5);
});

test('a reserve built while the channel settles belongs to its distance', () => {
  const live = channel().play(20);
  live.jump(-4).play(80).resetTop().play(600);
  expect(live.top).toBe(1);
  expect(live.behind).toBeCloseTo(13, 0);
});

test('a stall while the channel settles does not count as its distance', () => {
  const live = channel().play(70).stall(20).play(1200);
  expect(live.behind).toBeLessThan(14);
});

test('a distance the viewer chose stays, and is what playback returns to', () => {
  const live = channel().play(200);
  live.pace.viewerMoved();
  live.jump(-60).resetTop().play(600);
  expect(live.top).toBe(1);
  expect(live.behind).toBeCloseTo(69, 0);
  live.stall(8).play(900);
  expect(live.behind).toBeLessThan(75);
  expect(live.behind).toBeGreaterThan(68);
});

test('a channel already far back from its preview is brought to a normal distance', () => {
  expect(channel({ distance: 40 }).play(1200).behind).toBeLessThan(23);
});

test('nothing is sped up while little is buffered', () => {
  const live = channel({ hold: 5 }).play(200).stall(20).resetTop().play(600);
  expect(live.top).toBe(1);
});

test('a player that cannot change speed gives up, and goes on from the usual distance at the next stall', () => {
  const live = channel({ honours: false }).play(200).stall(12).play(200);
  expect(live.rate).toBe(1);
  expect(live.rejoins).toHaveLength(0);
  live.stall(2);
  expect(live.rejoins).toHaveLength(1);
  live.play(30);
  expect(live.behind).toBeLessThan(18);
});

test('a channel whose late pieces still arrive is brought back too', () => {
  const live = channel().play(200).late(32);
  expect(live.behind).toBeGreaterThan(35);
  expect(live.play(900).behind).toBeLessThan(16);
});

test('faster playback that was not honoured is tried again later', () => {
  const live = channel({ honours: false }).play(200).stall(12).play(200);
  expect(live.behind).toBeGreaterThan(18);
  expect(live.honour(true).play(1200).behind).toBeLessThan(13);
});

test('an engine that leaves its hold-back out of the edge is brought back as well', () => {
  const live = channel({ distance: 12, holdBack: 12 }).play(200);
  expect(live.top).toBe(1);
  expect(live.stall(25).play(900).behind).toBeLessThan(17);
});

test('the newest place an engine offers is never reached at a faster speed', () => {
  // AVPlayer ends a channel that does so. The source pauses again while the first gap is still being made up.
  const live = channel({ distance: 11, holdBack: 12 }).play(200).stall(30).play(120);
  expect(live.rate).toBeGreaterThan(1);
  live.pause(32);
  expect(live.rate).toBe(1);
  expect(live.room).toBeGreaterThan(1.9);
  expect(channel({ distance: 11, holdBack: 12 }).play(200).stall(30).play(900).room).toBeGreaterThan(1.9);
});

test('a picture standing more than half a minute back rejoins instead of creeping', () => {
  const live = channel().play(200).stall(45);
  expect(live.rejoins.length).toBe(1);
});

test('readings that make no sense change nothing', () => {
  const pace = new LivePace();
  expect(pace.sample({ now: 0, edge: Number.NaN, position: 0, buffered: 9, playing: true, waiting: false })).toEqual({ rate: 1 });
  expect(pace.sample({ now: 1, edge: 5, position: 9, buffered: 9, playing: true, waiting: false })).toEqual({ rate: 1 });
});
