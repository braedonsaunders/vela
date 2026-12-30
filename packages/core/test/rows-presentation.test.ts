// Ether's Recommendations wire as core reads it: a row's layout, card, role, personal, library and
// experience; unknown values as a standard shelf; plugin surface rows kept in page order, read by
// their plugin, surface and library (never their id); the retired style ignored.
import { describe, expect, test } from 'bun:test';
import type * as V from '../src/wire';
import { freshRow, matchRows } from '../src/discovery/progress';
import { feedRow, homeModel, isSurfaceRow } from '../src/discovery/models';
import type { Row } from '../src/models';
import { mergeRow } from '../src/store/rows';

const title = (id: string): V.RowEntry => ({ id: `e-${id}`, kind: 'title', receiptToken: '', title: { id, kind: 'movie', name: id, artwork: [], genres: [] } as unknown as V.Title });
const row = (id: string, more: Partial<V.Row> & Record<string, unknown> = {}): V.Row =>
  ({ id, name: id, purpose: 'recommendation', receiptToken: id, continuation: 'exhausted', items: [title(`${id}-a`)], ...more }) as V.Row;

test('the presentation fields are read; only the ones sent are set', () => {
  const tracks = feedRow(row('quick', { layout: 'tracks', card: 'square', role: 'track', personal: true, library: 'music', experience: 'listen', presentation: 'ranked' }));
  expect(tracks).toMatchObject({ layout: 'tracks', card: 'square', role: 'track', personal: true, library: 'music', experience: 'listen', presentation: 'ranked' });
  const plain = feedRow(row('plain'));
  expect(plain).toMatchObject({ layout: 'standard', personal: false, presentation: '' });
  expect('card' in plain || 'role' in plain || 'library' in plain || 'experience' in plain).toBe(false);
  for (const layout of ['standard', 'hero', 'wide', 'tiles', 'tracks'] as const) expect(feedRow(row('r', { layout })).layout).toBe(layout);
  for (const card of ['poster', 'landscape', 'square', 'round'] as const) expect(feedRow(row('r', { card })).card).toBe(card);
});

test('unknown values draw as a standard shelf; the retired style is not read', () => {
  const odd = feedRow(row('odd', { layout: 'carousel', card: 'hexagon', experience: 'smell', role: 'hologram', purpose: 'mystery', presentation: 'stacked', style: 'landscape' } as never));
  expect(odd.layout).toBe('standard');
  expect(odd.card).toBeUndefined();
  expect(odd.experience).toBeUndefined();
  expect(odd.presentation).toBe('');
  // An unknown role is only information: kept, drawn as a standard shelf.
  expect(odd.role).toBe('hologram');
  expect(odd.purpose as string).toBe('mystery');
  expect('cardStyle' in odd).toBe(false);
});

test('surface rows keep their page order and are read by plugin, surface and library, never by their id', () => {
  const surface: V.SurfaceRow = { kind: 'surface', id: 'surface:sports:sports.tonight@movies', name: 'Sports Tonight', plugin: 'sports', surface: 'sports.tonight', library: 'movies' };
  expect(isSurfaceRow(surface)).toBe(true);
  expect(isSurfaceRow(row('x'))).toBe(false);
  expect(feedRow(surface)).toMatchObject({ id: 'surface:sports:sports.tonight@movies', name: 'Sports Tonight', plugin: 'sports', surface: 'sports.tonight', library: 'movies', items: [], layout: 'standard' });
  // An id that says something else is never taken over the fields.
  expect(feedRow({ ...surface, id: 'surface:other:other.row', library: undefined })).toMatchObject({ plugin: 'sports', surface: 'sports.tonight' });
  expect('library' in feedRow({ ...surface, library: undefined })).toBe(false);
  const home = homeModel({
    viewer: { id: 'v', name: 'V', policyRevision: '1' }, defaultSkinId: 'x',
    capabilities: { skins: [], features: { liveTV: { available: false }, aiSearch: { available: false }, descriptiveSearch: { available: false } } } as unknown as V.ServerCapabilities,
    rows: [row('continue', { purpose: 'continue' }), row('top10', { presentation: 'ranked' }), surface, row('empty', { items: [] }), row('drama')],
  });
  // In place, where the page put it; an empty feed row is still left out, the surface row is not.
  expect(home.rows.map(r => r.id)).toEqual(['continue', 'top10', 'surface:sports:sports.tonight@movies', 'drama']);
});

test('a legacy plugin label is readable while reminted rows match their original wire names', () => {
  const name = 'plugin:org.ether.english-dubs/dubbed';
  const first = feedRow(row('opaque-1', { name }));
  const reminted = feedRow(row('opaque-2', { name }));
  const other = feedRow(row('opaque-3', { name: 'plugin:org.other/dubbed' }));
  expect(first).toMatchObject({ id: 'opaque-1', name: 'Dubbed', sourceName: name });
  expect(matchRows([first], [other, reminted]).get(reminted)).toBe(first);
  expect(matchRows([first], [other]).size).toBe(0);
  expect(feedRow(row('opaque-4', { name: 'English Dubs' })).name).toBe('English Dubs');
});

describe('The picture of a wide row', () => {
  const image = (kind: V.ArtworkRef['kind'], name: string = kind): V.ArtworkRef =>
    ({ id: name, kind, tag: '', sizes: [{ width: 640, height: 360, url: `https://example.test/${name}.jpg` }] });
  const film = (id: string, ...kinds: V.ArtworkRef['kind'][]) => ({ id, kind: 'title' as const, receiptToken: '',
    title: { id, kind: 'movie' as const, name: id, summary: '', genres: [], artwork: kinds.map(kind => image(kind, `${id}-${kind}`)) } });
  const items = [film('both', 'poster', 'backdrop'), film('tall', 'poster'), film('titled', 'poster', 'backdrop', 'thumb')];
  const posters = (value: Row) => value.items.map(card => card.poster.split('/').pop());

  test('wide cards draw the wide picture, and the poster only when no wide one came', () => {
    for (const presentation of [undefined, 'ranked'] as const)
      expect(posters(feedRow(row('wide', { card: 'landscape', presentation, items })))).toEqual(['both-backdrop.jpg', 'tall-poster.jpg', 'titled-thumb.jpg']);
    for (const card of ['poster', 'square', undefined] as const)
      expect(posters(feedRow(row('other', { card, items })))).toEqual(['both-poster.jpg', 'tall-poster.jpg', 'titled-poster.jpg']);
  });

  test('a wide picture is known to have the title on it by its mark', () => {
    const marked = (tag: string) => { const item = film('marked', 'poster', 'backdrop'); item.title.artwork[1]!.tag = tag; return feedRow(row('wide', { card: 'landscape', items: [item] })).items[0]!; };
    expect(marked('widecard-v1:abc').backdropTitled).toBe(true);
    expect(marked('widecard-v2:abc').backdropTitled).toBe(true);
    expect('backdropTitled' in marked('abc')).toBe(false);
    const plain = marked('abc'), kept = freshRow({ ...feedRow(row('r', { card: 'landscape' })), items: [plain] }, { ...feedRow(row('r', { card: 'landscape' })), items: [marked('widecard-v1:abc')] }).items[0]!;
    expect([kept.backdrop, kept.backdropTitled]).toEqual([plain.backdrop, plain.backdropTitled]);
  });

  test('a wide row is wide even where its library has posters', () => {
    const wide = feedRow(row('wide', { layout: 'wide', card: 'poster', items }));
    expect(wide.card).toBe('landscape');
    expect(posters(wide)[0]).toBe('both-backdrop.jpg');
  });

  test('later cards of a wide row and a row given another shape take the matching picture', () => {
    const wide = feedRow(row('r', { card: 'landscape', items: items.slice(0, 1) }));
    const page = feedRow(row('r', { items: [film('later', 'poster', 'backdrop')] }));
    expect(posters(mergeRow(wide, page))).toEqual(['both-backdrop.jpg', 'later-backdrop.jpg']);
    const tall = feedRow(row('r', { card: 'poster', items: items.slice(0, 1) }));
    expect(posters(freshRow(tall, wide))).toEqual(['both-backdrop.jpg']);
    expect(posters(freshRow(wide, tall))).toEqual(['both-poster.jpg']);
  });
});
