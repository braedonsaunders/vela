import { expect, test } from 'bun:test';
import { ParamWrites } from '../src/screen/param-writes';

test('two tab strips pinning their defaults in one commit keep both params', () => {
  const writes = new ParamWrites(), drawn = { day: '2026-12-28' };
  writes.drawn(drawn);
  expect(writes.pin(drawn, 'standingsLeague', 'nfl')).toEqual({ day: '2026-12-28', standingsLeague: 'nfl' });
  expect(writes.pin(drawn, 'teamsLeague', 'nhl')).toEqual({ day: '2026-12-28', standingsLeague: 'nfl', teamsLeague: 'nhl' });
});

test('a write still on its way survives another one landing first', () => {
  const writes = new ParamWrites();
  writes.next({}, 'a', '1');
  writes.next({}, 'b', '2');
  writes.drawn({ a: '1' });
  expect(writes.next({ a: '1' }, 'c', '3')).toEqual({ a: '1', b: '2', c: '3' });
});

test('landed writes are not repeated over a later change of the same param', () => {
  const writes = new ParamWrites();
  writes.next({}, 'league', 'nfl');
  writes.drawn({ league: 'nfl' });
  writes.drawn({ league: 'nhl' });
  expect(writes.next({ league: 'nhl' }, 'day', '1')).toEqual({ league: 'nhl', day: '1' });
});

test('params from elsewhere drop writes that never landed', () => {
  const writes = new ParamWrites();
  writes.next({ page: '1' }, 'league', 'nfl');
  writes.drawn({ page: '2' });
  expect(writes.next({ page: '2' }, 'day', '1')).toEqual({ page: '2', day: '1' });
});

test('an empty value and cleared names remove params', () => {
  const writes = new ParamWrites(), drawn = { league: 'nfl', team: '7', day: '1' };
  expect(writes.next(drawn, 'league', 'nhl', ['team'])).toEqual({ league: 'nhl', day: '1' });
  expect(writes.next(drawn, 'day', '')).toEqual({ league: 'nhl' });
});

test('a pin cannot replace a pending viewer write, even a clear', () => {
  const writes = new ParamWrites();
  writes.next({}, 'option', 'viewer');
  expect(writes.pin({}, 'option', 'default')).toBeUndefined();
  writes.next({}, 'other', '1', ['option']);
  expect(writes.pin({}, 'option', 'default')).toBeUndefined();
});

test('two quick taps replace a pin and the intermediate address does not undo the latest choice', () => {
  const writes = new ParamWrites();
  const pin = writes.pin({}, 'option', 'default')!;
  const first = writes.next({}, 'option', 'first');
  const second = writes.next({}, 'option', 'second');
  expect(writes.pinsFor(pin)).toEqual(['option']);
  expect(writes.pinsFor(first)).toEqual([]);
  writes.drawn(pin);
  writes.drawn(first);
  expect(second).toEqual({ option: 'second' });
  expect(writes.next(first, 'other', '1')).toEqual({ option: 'second', other: '1' });
});
