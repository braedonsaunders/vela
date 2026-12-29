import { describe, expect, test } from 'bun:test';
import { homeModel, homeModelInSlices, viewerAvatar } from '../src/discovery/models';
import type { Bootstrap } from '../src/wire';

const feature = { available: false };
const row = (id: string, items: unknown[]) => ({ id, name: id, purpose: 'recentlyAdded', receiptToken: '', items, continuation: 'exhausted' });
const channel = (id: string) => ({ kind: 'channel', receiptToken: '', channel: { id, name: id, artwork: [] } });

const bootstrap = (rows: unknown[]) =>
  ({
    viewer: { id: 'v', name: 'Viewer' },
    defaultSkinId: 'cinematic',
    capabilities: { skins: [], features: { liveTV: feature, aiSearch: feature, descriptiveSearch: feature } },
    heroes: [],
    rows,
  }) as unknown as Bootstrap;

describe('homeModel', () => {
  test('the budgeted Home model yields while matching the complete shelf projection', async () => {
    const data = bootstrap([row('resume', [channel('a'), channel('b')]), row('next-up', []), row('latest', [channel('c')])]);
    const controller = new AbortController();
    let yielded = false;
    const reading = homeModelInSlices(data, undefined, 2560, 0, controller.signal);
    setTimeout(() => { yielded = true; }, 0);
    expect(await reading).toEqual(homeModel(data));
    expect(yielded).toBe(true);
  });

  test('an interrupted Home projection leaves the result unpublished', async () => {
    const data = bootstrap([row('resume', [channel('a'), channel('b')])]);
    const controller = new AbortController();
    const reading = homeModelInSlices(data, undefined, 2560, 0, controller.signal);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('leaves out a row with nothing in it', () => {
    const model = homeModel(bootstrap([row('resume', [channel('a')]), row('nextup', []), row('latest', [channel('b')])]));
    expect(model.rows.map(r => r.id)).toEqual(['resume', 'latest']);
  });

  test('turns a show hero into a next-up or resume episode action from Home rows', () => {
    const title = (id: string, kind: 'show' | 'episode', extra: object = {}) => ({
      id, kind, name: id, summary: '', genres: [], artwork: [], ...extra,
    });
    const show = title('show', 'show');
    const next = title('next', 'episode', { showId: 'show', seasonNumber: 3, episodeNumber: 7, durationSeconds: 1800,
      watch: { positionSeconds: 240, played: false, favorite: false, watchlisted: false } });
    const data = bootstrap([{ id: 'next-up', name: 'Next Up', purpose: 'nextUp', receiptToken: '', continuation: 'exhausted',
      items: [{ kind: 'title', receiptToken: '', title: next }] }]) as Bootstrap;
    data.heroes = [{ title: show, receiptToken: '', reason: 'featured', action: { kind: 'details', titleId: 'show' } }];
    const action = homeModel(data).heroActions[0]!;
    expect(action).toMatchObject({ action: 'resume', targetId: 'next', targetKind: 'episode', actionLabel: 'Resume S3 · E7' });
    expect(action.progress).toBeCloseTo(240 / 1800);
  });

  test('carries the viewer avatar from the server\'s own origin, and nothing otherwise', () => {
    const images = { origin: 'https://ether.example' };
    const avatar = (url: string) => ({ id: 'v', kind: 'person' as const, tag: '1', sizes: [{ width: 240, height: 240, url }] });
    const data = bootstrap([]);
    expect(homeModel(data, images).viewerAvatar).toBe('');
    data.viewer.avatar = avatar('/vela/v0/images/viewer-avatar-v');
    expect(homeModel(data, images).viewerAvatar).toBe('https://ether.example/vela/v0/images/viewer-avatar-v?w=96');
    expect(viewerAvatar(avatar('https://elsewhere.example/a.png'), images)).toBe('');
    expect(viewerAvatar({ ...avatar(''), sizes: [] }, images)).toBe('');
  });

  test('cards name the library their title is in, when the server says', () => {
    const title = (id: string, extra: object = {}) => ({ id, kind: 'movie' as const, name: id, summary: '', genres: [], artwork: [], ...extra });
    const data = bootstrap([row('recent', [{ kind: 'title', receiptToken: '', title: title('heat', { libraryId: '7' }) },
      { kind: 'title', receiptToken: '', title: title('noir') }])]);
    data.heroes = [{ title: title('heat', { libraryId: '7' }), receiptToken: '', reason: 'featured', action: { kind: 'play', titleId: 'heat' } }];
    const model = homeModel(data);
    expect(model.rows[0]!.items.map(card => card.libraryId)).toEqual(['7', undefined]);
    expect('libraryId' in model.rows[0]!.items[1]!).toBe(false);
    expect(model.hero[0]!.libraryId).toBe('7');
  });
});
