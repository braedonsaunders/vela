import { describe, expect, test } from 'bun:test';
import { arrangeLibraries, type Destination, type ScreenNav } from '@vela/core';
import { withScreens } from '../src/plugin-screens';

const library = (id: string, kind = 'movies'): Destination => ({ id, kind, name: id, dateDisplay: 'year', backdrop: '' });
const screen = (id: string, library?: string): ScreenNav => ({
  id, library, title: id, page: 'index', icon: '', document: { href: '/screens', renderer: 19 },
});
const ids = (entries: Destination[]) => entries.map(entry => entry.id);
const published = [library('movies'), library('collection'), library('live', 'live'), library('series')];

describe('a plugin screen in a library navigation slot', () => {
  test('replaces the library while standalone screens retain their usual position', () => {
    expect(ids(withScreens(published, [screen('news'), screen('catalogue', 'collection')], published)))
      .toEqual(['movies', 'screen:catalogue', 'live', 'screen:news', 'series']);
    expect(ids(published)).toEqual(['movies', 'collection', 'live', 'series']);
  });

  test('inherits the viewer’s library order and hidden state', () => {
    const screens = [screen('catalogue', 'collection')];
    const order = ['series', 'live', 'collection', 'movies'];
    expect(ids(withScreens(arrangeLibraries(published, { order, hidden: [] }), screens, published)))
      .toEqual(['series', 'live', 'screen:catalogue', 'movies']);
    expect(ids(withScreens(arrangeLibraries(published, { order, hidden: ['collection'] }), screens, published)))
      .toEqual(['series', 'live', 'movies']);
  });

  test('falls back to the normal screen position when the library cannot be found', () => {
    expect(ids(withScreens(published, [screen('archive', 'missing')], published)))
      .toEqual(['movies', 'collection', 'live', 'screen:archive', 'series']);
  });

  test('preserves the existing behavior for navigation entries without a library', () => {
    expect(ids(withScreens(published, [screen('news')], published)))
      .toEqual(['movies', 'collection', 'live', 'screen:news', 'series']);
  });
});
