import { expect, test } from 'bun:test';
import { ParamWrites } from '../src/screen/param-writes';

test('two tab strips pinning their defaults in one commit keep both params', () => {
  const writes = new ParamWrites(), drawn = { day: '2026-12-28' };
  writes.drawn(drawn);
  expect(writes.next(drawn, 'standingsLeague', 'nfl')).toEqual({ day: '2026-12-28', standingsLeague: 'nfl' });
  expect(writes.next(drawn, 'teamsLeague', 'nhl')).toEqual({ day: '2026-12-28', standingsLeague: 'nfl', teamsLeague: 'nhl' });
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
