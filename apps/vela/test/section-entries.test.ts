import { expect, test } from 'bun:test';
import { SectionEntries } from '../src/section-entries';

test('a scene keeps its own entry control and tells listeners only about a change', () => {
  const entries = new SectionEntries<object>(), play = {}, grid = {};
  let changes = 0;
  const stop = entries.subscribe(() => { changes++; });
  entries.set('home:home', play);
  entries.set('home:home', play);
  entries.set('live:', grid);
  expect(entries.get('home:home')).toBe(play);
  expect(entries.get('live:')).toBe(grid);
  expect(entries.get('library:movies')).toBeNull();
  entries.set('home:home', null);
  expect(entries.get('home:home')).toBeNull();
  expect(changes).toBe(3);
  stop();
  entries.set('live:', null);
  expect(changes).toBe(3);
});
