import { expect, test } from 'bun:test';
import { VelaError } from '@vela/core';
import type { Snapshot } from '@vela/player-api';
import type { PlaybackPlan } from '@vela/protocol/types';
import { MultiviewController, type MultiviewSource, type MultiviewTileRequest } from '../src/widgets/multiview/controller';
import { connectionCap, refusalTitle, tileRefusal } from '../src/widgets/multiview/refusal';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const playing = (sessionId: string) => ({ sessionId, state: 'playing', waiting: false, totalFrames: 10 }) as unknown as Snapshot;
const capError = () => new VelaError({
  class: 'capacity', code: 'provider_connection_cap', message: 'Provider connection limit reached', retry: { allowed: false },
  details: { provider: 'Acme IPTV', max: 2, inUse: 2 },
} as never, 409);

function fakeSource(refuse: (channelId: string) => unknown = () => null) {
  const calls = { opened: 0, closed: [] as string[], tunes: [] as { channelId: string; request: MultiviewTileRequest }[], stopped: [] as string[] };
  let session = 0;
  const source: MultiviewSource = {
    open: async () => { calls.opened++; return { groupId: 'g1', maxTiles: 4 }; },
    close: async groupId => { calls.closed.push(groupId); },
    tune: async (channelId, request) => {
      calls.tunes.push({ channelId, request });
      const error = refuse(channelId);
      if (error) throw error;
      return { sessionId: `s${++session}-${channelId}`, channelId } as unknown as PlaybackPlan;
    },
    stop: async plan => { calls.stopped.push(plan.sessionId); },
  };
  return { source, calls };
}

test('opening asks for a group, then every tile plays in it with its index and drawn height', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  for (const id of ['a', 'b', 'c', 'd']) mv.add(id);
  for (const slot of [0, 1, 2, 3]) mv.setHeight(slot, 700);
  expect(calls.tunes).toHaveLength(0);
  mv.open();
  await settle();
  expect(calls.opened).toBe(1);
  expect(calls.tunes.map(t => [t.channelId, t.request])).toEqual([
    ['a', { groupId: 'g1', tile: 0, maxHeight: 720 }], ['b', { groupId: 'g1', tile: 1, maxHeight: 720 }],
    ['c', { groupId: 'g1', tile: 2, maxHeight: 720 }], ['d', { groupId: 'g1', tile: 3, maxHeight: 720 }],
  ]);
  expect(mv.view().tiles.every(tile => tile.plan !== null && tile.state === 'tuning')).toBe(true);
  mv.snapshot(0, playing(mv.view().tiles[0]!.plan!.sessionId));
  expect(mv.view().tiles[0]!.state).toBe('playing');
});

test('a tile whose height is not known yet leaves the cap to the server', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.open();
  await settle();
  expect(calls.tunes.map(t => t.request)).toEqual([{ groupId: 'g1', tile: 0 }, { groupId: 'g1', tile: 1 }]);
});

test('a tile that grows asks for its new height and switches once the new session plays', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.setHeight(0, 1000); mv.setHeight(1, 1000);
  mv.open();
  await settle();
  const first = mv.view().tiles[0]!.plan!.sessionId;
  mv.toggleFullscreen(0);
  mv.setHeight(0, 2160);
  await new Promise(resolve => setTimeout(resolve, 560));
  expect(calls.tunes.at(-1)).toEqual({ channelId: 'a', request: { groupId: 'g1', tile: 0, maxHeight: 2160 } });
  const next = mv.view().tiles[0]!.next!;
  expect(next.sessionId).not.toBe(first);
  // The current session keeps the picture until the new one shows a frame.
  expect(mv.view().tiles[0]!.plan!.sessionId).toBe(first);
  const command = mv.view().tiles[0]!.command!.id;
  mv.snapshot(0, playing(next.sessionId));
  const tile = mv.view().tiles[0]!;
  expect(tile.plan!.sessionId).toBe(next.sessionId);
  expect(tile.next).toBeNull();
  expect(calls.stopped).toEqual([first]);
  // The view that played muted underneath gets the tile's own audio state as a new command.
  expect(tile.command!.id).toBeGreaterThan(command);
  expect(tile.command).toMatchObject({ type: 'mute', muted: false });
});

test('a server that replans tiles keeps the session: the new plan replaces the old in place', async () => {
  const { source, calls } = fakeSource();
  const replans: { sessionId: string; maxHeight: number }[] = [];
  source.replan = async (plan, maxHeight) => {
    replans.push({ sessionId: plan.sessionId, maxHeight });
    return maxHeight > 1080 ? { ...plan, revision: (plan.revision ?? 1) + 1, maxHeight } as unknown as PlaybackPlan : plan;
  };
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.setHeight(0, 700);
  mv.open();
  await settle();
  const first = { ...mv.view().tiles[0]!.plan!, revision: 1 } as PlaybackPlan;
  mv.updatePlan(0, first);
  mv.toggleFullscreen(0);
  mv.setHeight(0, 2160);
  await new Promise(resolve => setTimeout(resolve, 560));
  expect(replans).toEqual([{ sessionId: first.sessionId, maxHeight: 2160 }]);
  expect(calls.tunes).toHaveLength(1);
  const tile = mv.view().tiles[0]!;
  expect(tile.plan!.sessionId).toBe(first.sessionId);
  expect(tile.plan!.revision).toBe(2);
  expect(tile.next).toBeNull();
  expect(calls.stopped).toEqual([]);
});

test('an unchanged replan answer (the source cannot go higher) leaves the playing plan alone', async () => {
  const { source } = fakeSource();
  source.replan = async plan => ({ ...plan }) as PlaybackPlan;
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.setHeight(0, 700);
  mv.open();
  await settle();
  mv.updatePlan(0, { ...mv.view().tiles[0]!.plan!, revision: 3 } as PlaybackPlan);
  const before = mv.view().tiles[0]!.plan;
  mv.setHeight(0, 1080);
  await new Promise(resolve => setTimeout(resolve, 560));
  expect(mv.view().tiles[0]!.plan).toBe(before);
});

test('Ether ending the old session as it starts the new-height one is a handover, not a failure', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.setHeight(0, 700);
  mv.open();
  await settle();
  const first = mv.view().tiles[0]!.plan!.sessionId;
  mv.setHeight(0, 2160);
  await new Promise(resolve => setTimeout(resolve, 560));
  const next = mv.view().tiles[0]!.next!.sessionId;
  mv.updatePlan(0, { sessionId: first, state: 'ended', revision: 99 } as unknown as PlaybackPlan);
  const tile = mv.view().tiles[0]!;
  expect(tile.state).not.toBe('failed');
  expect(tile.plan!.sessionId).toBe(next);
  expect(tile.next).toBeNull();
  // Ether ended it: there is nothing to stop.
  expect(calls.stopped).toEqual([]);
});

test('the old session ending while the new height is still being asked for waits for that answer', async () => {
  const { source } = fakeSource();
  let release: (plan: PlaybackPlan) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const tune = source.tune;
  let tunes = 0;
  source.tune = (channelId, request) => ++tunes === 1 ? tune(channelId, request) : new Promise((resolve, fail) => { release = resolve; reject = fail; });
  const mv = new MultiviewController({ source, startSettleMs: 0 });
  mv.add('a');
  mv.setHeight(0, 700);
  mv.open();
  await settle();
  const first = mv.view().tiles[0]!.plan!.sessionId;
  mv.setHeight(0, 2160);
  await new Promise(resolve => setTimeout(resolve, 560));
  mv.updatePlan(0, { sessionId: first, state: 'ended', revision: 99 } as unknown as PlaybackPlan);
  expect(mv.view().tiles[0]!.state).toBe('tuning');
  release({ sessionId: 'big', channelId: 'a' } as unknown as PlaybackPlan);
  await settle();
  expect(mv.view().tiles[0]!.plan!.sessionId).toBe('big');
  mv.snapshot(0, playing('big'));
  expect(mv.view().tiles[0]!.state).not.toBe('failed');

  // And when that answer is a refusal, the tile has nothing left to play: it fails.
  mv.setHeight(0, 700);
  await new Promise(resolve => setTimeout(resolve, 1600));
  mv.updatePlan(0, { sessionId: 'big', state: 'ended', revision: 99 } as unknown as PlaybackPlan);
  reject(new Error('cancelled'));
  await settle();
  expect(mv.view().tiles[0]!.state).toBe('failed');
});

test('a tile that shrinks only asks again after a while, and growing back first cancels it', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.setHeight(0, 2160);
  mv.open();
  await settle();
  mv.setHeight(0, 700);
  await new Promise(resolve => setTimeout(resolve, 600));
  mv.setHeight(0, 2160);
  await new Promise(resolve => setTimeout(resolve, 600));
  expect(calls.tunes).toHaveLength(1);
});

test('a new-height session that fails is dropped and the tile plays on', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.setHeight(0, 700);
  mv.open();
  await settle();
  const first = mv.view().tiles[0]!.plan!.sessionId;
  mv.setHeight(0, 2000);
  await new Promise(resolve => setTimeout(resolve, 560));
  const next = mv.view().tiles[0]!.next!.sessionId;
  mv.failed(0, next, 'no');
  expect(mv.view().tiles[0]!.next).toBeNull();
  expect(mv.view().tiles[0]!.plan!.sessionId).toBe(first);
  expect(calls.stopped).toEqual([next]);
});

test('audio follows focus: only the focused tile is unmuted, by commands with rising ids', async () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source });
  for (const id of ['a', 'b', 'c']) mv.add(id);
  const muted = () => mv.view().tiles.map(tile => tile.muted);
  expect(mv.view().focused).toBe(0);
  expect(muted()).toEqual([false, true, true]);
  const before = mv.view().tiles.map(tile => tile.command!.id);
  mv.focus(2);
  expect(muted()).toEqual([true, true, false]);
  const after = mv.view().tiles.map(tile => tile.command!);
  expect(after[0]).toMatchObject({ type: 'mute', muted: true });
  expect(after[0]!.id).toBeGreaterThan(before[0]!);
  // An unchanged tile keeps its last command, so its player sees nothing new.
  expect(after[1]!.id).toBe(before[1]!);
  expect(after[2]).toMatchObject({ type: 'mute', muted: false });
});

test('a silent start mutes every tile, the focused one too, until the viewer moves the focus', async () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source, startSilent: true });
  for (const id of ['a', 'b']) mv.add(id);
  mv.open();
  await settle();
  const muted = () => mv.view().tiles.map(tile => tile.muted);
  expect(muted()).toEqual([true, true]);
  expect(mv.view().tiles.every(tile => tile.command?.type === 'mute' && tile.command.muted)).toBe(true);
  mv.focus(1);
  expect(muted()).toEqual([true, false]);
});

test('a muted watch joins retained channels as the focused, muted third tile', async () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('chroma');
  const riot = mv.add('riot');
  const closeFirstView = mv.open();
  await settle();
  closeFirstView();

  const orbit = mv.add('orbit', true);
  const closeSecondView = mv.open();
  await settle();
  expect(mv.channels).toEqual(['chroma', 'riot', 'orbit']);
  expect(mv.view().focused).toBe(orbit);
  expect(mv.view().tiles[2]).toMatchObject({ muted: true, command: { type: 'mute', muted: true } });
  expect(mv.view().tiles.every(tile => tile.muted)).toBe(true);

  mv.focus(riot);
  expect(mv.view().tiles[1]!.muted).toBe(false);
  mv.add('orbit', true);
  expect(mv.view().focused).toBe(orbit);
  expect(mv.view().tiles.every(tile => tile.muted)).toBe(true);
  closeSecondView();
});

test('full screen takes the focus and the audio, and back returns to the grid', () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.toggleFullscreen(1);
  expect(mv.view().fullscreen).toBe(1);
  expect(mv.view().focused).toBe(1);
  expect(mv.view().tiles[1]!.muted).toBe(false);
  expect(mv.exitFullscreen()).toBe(true);
  expect(mv.view().fullscreen).toBe(-1);
  expect(mv.exitFullscreen()).toBe(false);
});

test('a provider cap fails only its own tile, in words naming the channel, and the others keep playing', async () => {
  const { source } = fakeSource(id => (id === 'espn' ? capError() : null));
  const mv = new MultiviewController({ source, channelName: id => (id === 'espn' ? 'ESPN' : id) });
  for (const id of ['a', 'b', 'espn']) mv.add(id);
  mv.open();
  await settle();
  const [a, b, espn] = mv.view().tiles;
  expect(a!.plan).not.toBeNull();
  expect(b!.plan).not.toBeNull();
  expect(espn!.state).toBe('failed');
  expect(espn!.refusal?.title).toBe("ESPN's provider allows 2 connections");
  expect(espn!.refusal?.detail).toContain('Acme IPTV: 2 of 2 in use');
  expect(espn!.refusal?.retry).toBe(false);
});

test('another channel on a playing tile is a handover: the old one plays until the new one shows', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.setHeight(1, 700);
  mv.open();
  await settle();
  const old = mv.view().tiles[1]!.plan!.sessionId;
  mv.swap(1, 'z');
  // The same tile index, so Ether ends the old session only once the new one is ready.
  expect(calls.tunes.at(-1)).toEqual({ channelId: 'z', request: { groupId: 'g1', tile: 1, maxHeight: 720 } });
  expect(mv.view().tiles[1]!.channelId).toBe('z');
  expect(mv.view().tiles[1]!.plan!.sessionId).toBe(old);
  expect(calls.stopped).toEqual([]);
  await settle();
  const next = mv.view().tiles[1]!.next!.sessionId;
  expect(mv.view().tiles[1]!.plan!.sessionId).toBe(old);
  mv.snapshot(1, playing(next));
  expect(mv.view().tiles[1]!.plan!.sessionId).toBe(next);
  expect(mv.view().tiles[1]!.next).toBeNull();
  expect(calls.stopped).toEqual([old]);
});

test('Ether ending the old session before the new channel answers hands the tile over, not fails it', async () => {
  const { source, calls } = fakeSource();
  let answer!: (plan: PlaybackPlan) => void;
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.open();
  await settle();
  const old = mv.view().tiles[0]!.plan!.sessionId;
  source.tune = (channelId, request) => { calls.tunes.push({ channelId, request }); return new Promise(resolve => { answer = resolve; }); };
  mv.swap(0, 'z');
  mv.updatePlan(0, { sessionId: old, state: 'ended', revision: 99 } as unknown as PlaybackPlan);
  mv.failed(0, old, 'Session ended');
  expect(mv.view().tiles[0]!.state).toBe('tuning');
  expect(mv.view().tiles[0]!.refusal).toBeNull();
  answer({ sessionId: 's9-z', channelId: 'z' } as unknown as PlaybackPlan);
  await settle();
  expect(mv.view().tiles[0]!.plan!.sessionId).toBe('s9-z');
  expect(mv.view().tiles[0]!.channelId).toBe('z');
});

test('a refused channel change leaves the old channel playing and says why on the tile for a moment', async () => {
  const { source, calls } = fakeSource(channelId => channelId === 'z' ? capError() : null);
  const mv = new MultiviewController({ source, channelName: id => id.toUpperCase() });
  mv.add('a');
  mv.open();
  await settle();
  const old = mv.view().tiles[0]!.plan!.sessionId;
  mv.snapshot(0, playing(old));
  mv.swap(0, 'z');
  await settle();
  const tile = mv.view().tiles[0]!;
  expect(tile.channelId).toBe('a');
  expect(tile.plan!.sessionId).toBe(old);
  expect(tile.state).toBe('playing');
  expect(tile.refusal).toBeNull();
  expect(tile.notice).toBe("Z's provider allows 2 connections");
  expect(calls.stopped).toEqual([]);
  // Another change clears it.
  mv.swap(0, 'y');
  expect(mv.view().tiles[0]!.notice).toBeNull();
});

test('scores follow channel sessions through layout, trade, replacement and removal', async () => {
  const { source } = fakeSource();
  const tune = source.tune;
  source.tune = async (...args) => {
    const { channelId: _channelId, ...plan } = await tune(...args);
    return plan;
  };
  const mv = new MultiviewController({ source });
  mv.add('football'); mv.add('hockey'); mv.add('news');
  const close = mv.open();
  await settle();
  const [football, hockey] = mv.view().tiles;
  const first = football!.plan!.sessionId, second = hockey!.plan!.sessionId;
  mv.snapshot(0, playing(first));
  mv.snapshot(1, playing(second));
  mv.setLiveEvent(first, { id: 'football-score', feed: 'sports' });
  mv.setLiveEvent(second, { id: 'hockey-score', feed: 'sports' });
  const scores = () => mv.view().tiles.map(tile => [tile.channelId, tile.liveEvent?.id ?? null]);
  mv.setLayout('feature');
  mv.swap(0, 'hockey');
  expect(scores()).toEqual([['hockey', 'hockey-score'], ['football', 'football-score'], ['news', null]]);
  mv.swap(1, 'weather');
  mv.setLiveEvent(second, { id: 'late-hockey-score', feed: 'sports' });
  expect(scores()).toEqual([['weather', null], ['football', 'football-score'], ['news', null]]);
  await settle();
  const replacement = mv.view().tiles[0]!.next!.sessionId;
  mv.snapshot(1, playing(replacement));
  mv.setLiveEvent(second, { id: 'late-hockey-score', feed: 'sports' });
  expect(scores()).toEqual([['weather', null], ['football', 'football-score'], ['news', null]]);
  mv.remove(0);
  mv.setLiveEvent(first, { id: 'late-football-score', feed: 'sports' });
  expect(scores()).toEqual([['weather', null], ['news', null]]);
  close();
});

test('a tile still tuning or failed changes channel with a fresh tune', async () => {
  const { source, calls } = fakeSource(channelId => channelId === 'a' ? new Error('gone') : null);
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.open();
  await settle();
  expect(mv.view().tiles[0]!.state).toBe('failed');
  mv.swap(0, 'z');
  await settle();
  expect(mv.view().tiles[0]!.channelId).toBe('z');
  expect(mv.view().tiles[0]!.plan!.sessionId).toContain('-z');
  expect(calls.tunes.map(t => t.channelId)).toEqual(['a', 'z']);
});

test('a tile measured while its plan was on its way asks for its drawn height once the plan arrives', async () => {
  const { source, calls } = fakeSource();
  const replans: number[] = [];
  const answers: ((given: number) => void)[] = [];
  source.tune = (channelId, request) => {
    calls.tunes.push({ channelId, request });
    return new Promise(resolve => answers.push(given => resolve({ sessionId: `s-${channelId}`, channelId, multiview: { ...request, maxHeight: given } } as unknown as PlaybackPlan)));
  };
  source.replan = async (plan, maxHeight) => { replans.push(maxHeight); return plan; };
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.open();
  await settle();
  expect(calls.tunes.map(t => t.request.maxHeight)).toEqual([undefined, undefined]);
  mv.setHeight(0, 1000); mv.setHeight(1, 1000);
  // The server chose 480 for tile 0, drawn at 1080: it grows soon after the plan arrives. Tile 1's
  // plan is already at its drawn height and asks for nothing.
  answers[0]!(480); answers[1]!(1080);
  await settle();
  await new Promise(resolve => setTimeout(resolve, 560));
  expect(replans).toEqual([1080]);
});

test('swapping to a channel already on another tile trades the two places', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  mv.open();
  await settle();
  mv.swap(0, 'b');
  expect(mv.view().tiles.map(tile => tile.channelId)).toEqual(['b', 'a']);
  expect(calls.stopped).toEqual([]);
});

test('adding beyond four replaces the focused tile; a channel already shown is focused instead', () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source });
  for (const id of ['a', 'b', 'c', 'd']) mv.add(id);
  mv.focus(2);
  expect(mv.add('e')).toBe(2);
  expect(mv.channels).toEqual(['a', 'b', 'e', 'd']);
  expect(mv.add('a')).toBe(0);
  expect(mv.view().focused).toBe(0);
});

test('removing a tile frees its index for the next channel and moves the focus on', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  for (const id of ['a', 'b', 'c']) mv.add(id);
  mv.open();
  await settle();
  mv.focus(1);
  mv.remove(1);
  expect(mv.view().tiles.map(tile => tile.slot)).toEqual([0, 2]);
  expect(mv.view().focused).toBe(2);
  mv.add('d');
  await settle();
  expect(calls.tunes.at(-1)?.request.tile).toBe(1);
});

test('leaving deletes the group and forgets the sessions; the channels stay for next time', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a'); mv.add('b');
  const close = mv.open();
  await settle();
  close();
  expect(calls.closed).toEqual(['g1']);
  expect(calls.stopped).toEqual([]);
  expect(mv.view().phase).toBe('closed');
  expect(mv.view().tiles.every(tile => tile.plan === null)).toBe(true);
  expect(mv.channels).toEqual(['a', 'b']);
});

test('a group that fails to delete has each tile stopped instead', async () => {
  const { source, calls } = fakeSource();
  source.close = async () => { throw new Error('gone'); };
  const mv = new MultiviewController({ source });
  mv.add('a');
  const close = mv.open();
  await settle();
  close();
  await settle();
  await settle();
  expect(calls.stopped).toHaveLength(1);
});

test('a plan that arrives after leaving is stopped, not shown', async () => {
  let release: (plan: PlaybackPlan) => void = () => {};
  const stopped: string[] = [];
  const source: MultiviewSource = {
    open: async () => ({ groupId: 'g', maxTiles: 4 }),
    close: async () => {},
    tune: () => new Promise(resolve => { release = resolve; }),
    stop: async plan => { stopped.push(plan.sessionId); },
  };
  const mv = new MultiviewController({ source });
  mv.add('a');
  const close = mv.open();
  await settle();
  close();
  release({ sessionId: 'late' } as PlaybackPlan);
  await settle();
  expect(stopped).toEqual(['late']);
  expect(mv.view().tiles[0]!.plan).toBeNull();
});

test('a superseded tune is asked once more before the tile gives up', async () => {
  let attempts = 0;
  const { source } = fakeSource(() => (++attempts === 1 ? new VelaError({ class: 'conflict', code: 'cancelled', message: 'cancelled', retry: { allowed: false } }, 409) : null));
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.open();
  await settle();
  await settle();
  expect(attempts).toBe(2);
  expect(mv.view().tiles[0]!.plan).not.toBeNull();
});

test('a tile follows its session stream for the live event on air, and stops when it leaves', async () => {
  const { source } = fakeSource();
  const followed: { sessionId: string; signal: AbortSignal; on: Parameters<NonNullable<MultiviewSource['follow']>>[1] }[] = [];
  source.follow = (sessionId, on, signal) => { followed.push({ sessionId, on, signal }); return new Promise(() => {}); };
  const mv = new MultiviewController({ source });
  mv.add('a');
  const close = mv.open();
  await settle();
  expect(followed).toHaveLength(1);
  followed[0]!.on.liveEvent({ id: 'sports:nfl:1', feed: 'sports' });
  expect(mv.view().tiles[0]!.liveEvent).toEqual({ id: 'sports:nfl:1', feed: 'sports' });
  followed[0]!.on.liveEvent(null);
  expect(mv.view().tiles[0]!.liveEvent).toBeNull();
  close();
  expect(followed[0]!.signal.aborted).toBe(true);
});

test('a player failure on a tile shows on that tile, and Try again tunes it afresh', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source, startSettleMs: 0 });
  mv.add('a');
  mv.open();
  await settle();
  const sessionId = mv.view().tiles[0]!.plan!.sessionId;
  mv.snapshot(0, playing(sessionId));
  mv.failed(0, sessionId, 'HLS manifest HTTP 404');
  expect(mv.view().tiles[0]!.state).toBe('failed');
  // The player's own words are not the viewer's.
  expect(mv.view().tiles[0]!.refusal).toMatchObject({ title: "This channel can't play here right now", retry: true });
  expect(calls.stopped).toEqual([sessionId]);
  mv.retry(0);
  await settle();
  expect(mv.view().tiles[0]!.state).toBe('tuning');
  expect(calls.tunes).toHaveLength(2);
});

test('a player that reports failed on its way into its own recovery keeps its tile; one that stays failed ends it', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source, failedGraceMs: 40, startSettleMs: 0 });
  mv.add('a'); mv.add('b');
  mv.open();
  await settle();
  const [a, b] = mv.view().tiles.map(tile => tile.plan!.sessionId);
  mv.snapshot(0, playing(a!)); mv.snapshot(1, playing(b!));
  mv.snapshot(0, { sessionId: a, state: 'failed', waiting: false, totalFrames: 0 } as unknown as Snapshot);
  mv.snapshot(0, { sessionId: a, state: 'recovering', waiting: true, totalFrames: 0 } as unknown as Snapshot);
  mv.snapshot(1, { sessionId: b, state: 'failed', waiting: false, totalFrames: 0 } as unknown as Snapshot);
  expect(mv.view().tiles[1]!.refusal).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(mv.view().tiles[0]!.plan!.sessionId).toBe(a);
  expect(mv.view().tiles[0]!.refusal).toBeNull();
  expect(mv.view().tiles[1]!.state).toBe('failed');
  expect(calls.stopped).toEqual([b]);
});

test('a player that gives up before its first picture is tuned again by itself, twice, before the tile fails', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source, startRetryMs: 10, startSettleMs: 50 });
  mv.add('a');
  mv.open();
  await settle();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const sessionId = mv.view().tiles[0]!.plan!.sessionId;
    mv.failed(0, sessionId, 'HLS manifest HTTP 503');
    expect(mv.view().tiles[0]!.state).toBe('tuning');
    expect(mv.view().tiles[0]!.refusal).toBeNull();
    expect(calls.stopped.at(-1)).toBe(sessionId);
    await new Promise(resolve => setTimeout(resolve, 10 * attempt + 15));
    expect(calls.tunes).toHaveLength(1 + attempt);
  }
  mv.failed(0, mv.view().tiles[0]!.plan!.sessionId, 'HLS manifest HTTP 503');
  expect(mv.view().tiles[0]!.state).toBe('failed');
  // Saying playing is not yet a start (the Apple player says so before its first segment)...
  mv.retry(0);
  await settle();
  mv.snapshot(0, playing(mv.view().tiles[0]!.plan!.sessionId));
  mv.failed(0, mv.view().tiles[0]!.plan!.sessionId, 'HLS manifest HTTP 503');
  expect(mv.view().tiles[0]!.state).toBe('tuning');
  await new Promise(resolve => setTimeout(resolve, 25));
  // ...playing a while is: a failure after that is the tile's.
  mv.snapshot(0, playing(mv.view().tiles[0]!.plan!.sessionId));
  await new Promise(resolve => setTimeout(resolve, 60));
  mv.failed(0, mv.view().tiles[0]!.plan!.sessionId, 'gone');
  expect(mv.view().tiles[0]!.state).toBe('failed');
});

test('picking a failed tile\'s own channel again tunes it afresh; on a playing tile it does nothing', async () => {
  const { source, calls } = fakeSource();
  const mv = new MultiviewController({ source, startSettleMs: 0 });
  mv.add('a');
  mv.open();
  await settle();
  mv.swap(0, 'a');
  expect(calls.tunes).toHaveLength(1);
  mv.snapshot(0, playing(mv.view().tiles[0]!.plan!.sessionId));
  mv.failed(0, mv.view().tiles[0]!.plan!.sessionId, 'decoder gave up');
  mv.swap(0, 'a');
  await settle();
  expect(calls.tunes).toHaveLength(2);
  expect(mv.view().tiles[0]!.state).not.toBe('failed');
});

test('the cap details are read only from the typed refusal', () => {
  expect(connectionCap(capError())).toEqual({ provider: 'Acme IPTV', max: 2, inUse: 2 });
  expect(connectionCap(new Error('x'))).toBeNull();
  const one = new VelaError({ class: 'capacity', code: 'provider_connection_cap', message: '', retry: { allowed: false }, details: { max: 1 } } as never, 409);
  expect(tileRefusal(one, 'ESPN').title).toBe("ESPN's provider allows 1 connection");
});

test('once a tile has shown a picture, waiting for media keeps it shown and says it is loading', async () => {
  const { source } = fakeSource();
  const mv = new MultiviewController({ source });
  mv.add('a');
  mv.open();
  await settle();
  const sessionId = mv.view().tiles[0]!.plan!.sessionId;
  mv.snapshot(0, playing(sessionId));
  mv.snapshot(0, { ...playing(sessionId), waiting: true } as Snapshot);
  expect(mv.view().tiles[0]).toMatchObject({ state: 'playing', buffering: true });
  mv.snapshot(0, playing(sessionId));
  expect(mv.view().tiles[0]).toMatchObject({ state: 'playing', buffering: false });
});

test('a cap refused before the lineup arrived names the channel once it is known', async () => {
  const { source } = fakeSource(() => capError());
  const mv = new MultiviewController({ source });
  mv.add('espn');
  mv.open();
  await settle();
  const refusal = mv.view().tiles[0]!.refusal!;
  expect(refusalTitle(refusal, '')).toBe('Acme IPTV allows 2 connections');
  expect(refusalTitle(refusal, 'ESPN')).toBe("ESPN's provider allows 2 connections");
});

test('a buffered multiview tile repairs in place, then queues a bounded retune of that tile', async () => {
  const { source, calls } = fakeSource();
  const tune = source.tune;
  source.tune = async (channel, request) => ({
    ...await tune(channel, request), live: { mode: 'adaptive' }, state: 'ready', revision: 1,
    sourceGeneration: 1, seekGeneration: 1,
  });
  const originalNow = Date.now;
  let now = 0;
  Date.now = () => now;
  const logs: string[] = [];
  const mv = new MultiviewController({ source, livePictureLog: message => logs.push(message) });
  try {
    mv.add('a');
    mv.add('b');
    mv.open();
    await settle();
    const first = mv.view().tiles[0]!.plan!.sessionId;
    const second = mv.view().tiles[1]!.plan!.sessionId;
    const report = (id: string, state: Snapshot['state'] = 'playing') => mv.snapshot(0, {
      ...playing(id), state, position: 40, bufferAheadSeconds: 10, sourceGeneration: 1, seekGeneration: 1,
    });
    report(first);
    now = 6000;
    report(first, 'buffering');
    expect(mv.view().tiles[0]!.command).toMatchObject({ type: 'seek', liveRecovery: true });
    mv.failed(0, first, 'Seek landed without media');
    expect(mv.view().tiles[0]!.plan?.sessionId).toBe(first);
    now = 12000;
    report(first, 'failed');
    expect(mv.view().tiles[0]!.command).toMatchObject({ type: 'retry', position: 40 });
    now = 18000;
    report(first, 'loading');
    expect(mv.view().tiles[0]!.reconnecting).toBe(true);
    await Bun.sleep(1005);
    await settle();
    const replacement = mv.view().tiles[0]!;
    expect(replacement.plan?.sessionId).not.toBe(first);
    expect(replacement.command?.type).toBe('mute');
    expect(mv.view().tiles[1]!.plan?.sessionId).toBe(second);
    expect(calls.stopped).toEqual([first]);
    report(replacement.plan!.sessionId, 'loading');
    now = 30000;
    report(replacement.plan!.sessionId, 'loading');
    expect(mv.view().tiles[0]!.reconnecting).toBe(true);
    expect(calls.tunes.map(ask => ask.channelId)).toEqual(['a', 'b', 'a']);
    expect(logs).toEqual([
      'Live picture seek, position=40.000s, still=6.0s, bufferedAhead=10.0',
      'Live picture reopen, position=40.000s, still=12.0s, bufferedAhead=10.0',
      'Live picture replace, position=40.000s, still=18.0s, bufferedAhead=10.0',
      'Live picture lost, position=40.000s, still=12.0s, bufferedAhead=10.0',
    ]);
  } finally {
    mv.dispose();
    Date.now = originalNow;
  }
});

test('a failed multiview player retunes if its host stops reporting during a repair', async () => {
  const { source, calls } = fakeSource();
  const tune = source.tune;
  source.tune = async (channel, request) => ({
    ...await tune(channel, request), live: { mode: 'adaptive' }, state: 'ready', revision: 1,
    sourceGeneration: 1, seekGeneration: 1,
  });
  const originalNow = Date.now;
  const { setTimeout: originalSet, clearTimeout: originalClear } = globalThis;
  let now = 0, sequence = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  Date.now = () => now;
  globalThis.setTimeout = ((run: () => void, delay: number) => {
    timers.set(++sequence, { at: now + delay, run });
    return sequence;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof clearTimeout;
  const advance = (to: number) => {
    for (const [id, timer] of timers) {
      if (timer.at > to) continue;
      now = timer.at;
      timers.delete(id);
      timer.run();
    }
    now = to;
  };

  const mv = new MultiviewController({ source });
  try {
    mv.add('a');
    mv.open();
    await new Promise(setImmediate);
    const first = mv.view().tiles[0]!.plan!.sessionId;
    const report = (state: Snapshot['state']) => mv.snapshot(0, {
      ...playing(first), state, position: 40, bufferAheadSeconds: 10, sourceGeneration: 1, seekGeneration: 1,
    });
    report('playing');
    advance(6000);
    report('buffering');
    expect(mv.view().tiles[0]!.command?.type).toBe('seek');
    advance(7000);
    report('failed');
    mv.failed(0, first, 'Read failed');
    advance(12000);
    expect(mv.view().tiles[0]!.command?.type).toBe('retry');
    advance(19000);
    await new Promise(setImmediate);
    expect(mv.view().tiles[0]!.plan?.sessionId).not.toBe(first);
    expect(calls.tunes).toHaveLength(2);
    expect(calls.stopped).toEqual([first]);
  } finally {
    mv.dispose();
    Date.now = originalNow;
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
});

test('a tile keeps seeking after exactly five replacements and closes the group on exit', async () => {
  const { source, calls } = fakeSource();
  const tune = source.tune;
  source.tune = async (channel, request) => ({
    ...await tune(channel, request), live: { mode: 'adaptive' }, state: 'ready', revision: 1,
    sourceGeneration: 1, seekGeneration: 1,
  });
  const originalNow = Date.now;
  const { setTimeout: originalSet, clearTimeout: originalClear } = globalThis;
  let now = 0, sequence = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  Date.now = () => now;
  globalThis.setTimeout = ((run: () => void, delay: number) => {
    timers.set(++sequence, { at: now + delay, run });
    return sequence;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof clearTimeout;
  const advance = async (to: number) => {
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > to) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].run();
      await new Promise(setImmediate);
    }
    now = to;
  };
  const mv = new MultiviewController({ source });
  try {
    mv.add('a');
    mv.add('b');
    mv.open();
    await new Promise(setImmediate);
    const other = mv.view().tiles[1]!.plan;
    let commandId = -1, reopens = 0, seeks = 0;
    for (let sec = 0; sec <= 3600; sec++) {
      await advance(sec * 1000);
      const sessionId = mv.view().tiles[0]!.plan?.sessionId;
      if (sessionId) mv.snapshot(0, {
        ...playing(sessionId), position: sec, bufferAheadSeconds: 10, receivedMediaBytes: sec * 4096,
        sourceGeneration: 1, seekGeneration: 1, presentedFrames: sec <= 5 ? sec * 60 : 0,
      });
      const command = mv.view().tiles[0]!.command;
      if (command && command.id !== commandId) {
        commandId = command.id;
        if (command.type === 'retry') reopens++;
        if (command.type === 'seek') seeks++;
      }
    }
    expect(calls.tunes.filter(request => request.channelId === 'a')).toHaveLength(6);
    expect(calls.stopped).toHaveLength(5);
    expect(reopens).toBe(1);
    expect(seeks).toBeGreaterThan(100);
    expect(mv.view().tiles[0]!.reconnecting).toBe(true);
    expect(mv.view().tiles[1]!.plan).toBe(other);
    mv.dispose();
    await advance(7200_000);
    expect(calls.tunes).toHaveLength(7);
    expect(calls.closed).toEqual(['g1']);
  } finally {
    mv.dispose();
    Date.now = originalNow;
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
});
