import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_GUIDE_VIEW,
  guideViewChoice,
  guideViewKey,
  guideViewOf,
  guideScaleOf,
  storedGuideViews,
  viewerGuideView,
} from '../src/store/guide-views';
import { GuideViews, removeServerGuideViews } from '../src/store/guide-views';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src';

describe('guide view choice', () => {
  test('only what differs from the defaults is kept, and the defaults keep nothing', () => {
    expect(DEFAULT_GUIDE_VIEW).toEqual({ zoom: 1, filter: 'all', tab: '' });
    expect(guideViewChoice({ zoom: 0, filter: 'favourites', tab: 'sports' })).toEqual({ zoom: 0, filter: 'favourites', tab: 'sports' });
    expect(guideViewChoice({ zoom: 1, filter: 'all', tab: '' })).toBeUndefined();
    expect(guideViewChoice({ zoom: 2 })).toEqual({ zoom: 2 });
    expect(guideViewChoice({ filter: 'group:News' })).toEqual({ filter: 'group:News' });
    expect(guideViewChoice({})).toBeUndefined();
    expect(guideViewOf({ zoom: 0 })).toEqual({ zoom: 0, filter: 'all', tab: '' });
    expect(guideViewOf(undefined)).toEqual(DEFAULT_GUIDE_VIEW);
  });

  test('stored data is read defensively: malformed keys, entries and older values are dropped', () => {
    const key = guideViewKey('srv-1', 'viewer-a');
    expect(storedGuideViews(null)).toEqual({});
    expect(storedGuideViews([key])).toEqual({});
    expect(storedGuideViews('nope')).toEqual({});
    expect(storedGuideViews({
      'not-a-key': { zoom: 0 },
      [JSON.stringify(['srv-1'])]: { zoom: 0 },
      [guideViewKey('srv-1', '')]: { zoom: 0 },
      [guideViewKey('srv-1', 'viewer-b')]: { zoom: 5, filter: 'bogus', tab: 7, extra: true },
      // A stored default zoom from an older build is not kept.
      [guideViewKey('srv-2', 'viewer-a')]: { zoom: 1, filter: 'all', tab: '' },
      [guideViewKey('srv-2', 'viewer-b')]: { filter: 'group:' },
      [key]: { zoom: 2, filter: 'listed', tab: 'films', extra: true },
    })).toEqual({ [key]: { zoom: 2, filter: 'listed', tab: 'films' } });
  });

  test('removing a server drops only its entries', () => {
    const map = {
      [guideViewKey('srv-1', 'viewer-a')]: { zoom: 0 as const },
      [guideViewKey('srv-2', 'viewer-a')]: { filter: 'favourites' },
    };
    expect(Object.keys(removeServerGuideViews(map, 'srv-1'))).toEqual([guideViewKey('srv-2', 'viewer-a')]);
    expect(removeServerGuideViews(map, 'srv-3')).toBe(map);
  });
});

describe('guide views store', () => {
  const setup = (serverId: string, viewerId: string, guideViews = {}) => {
    const box = new StateBox({ auth: { serverId, viewerId }, guideViews } as unknown as VelaState);
    let forget: (id: string) => void = () => {};
    const store = new GuideViews(box, { onForget: (listener: (id: string) => void) => { forget = listener; } } as never);
    return { box, store, forget: (id: string) => forget(id) };
  };

  test('two viewers and two servers keep their own choice', () => {
    const a = setup('srv-1', 'viewer-a');
    a.store.remember({ zoom: 0, filter: 'favourites', tab: 'sports' });
    expect(viewerGuideView(a.box.get())).toEqual({ zoom: 0, filter: 'favourites', tab: 'sports' });

    const b = setup('srv-1', 'viewer-b', a.box.get().guideViews);
    expect(viewerGuideView(b.box.get())).toBeUndefined();
    b.store.remember({ zoom: 2 });
    const other = setup('srv-2', 'viewer-a', b.box.get().guideViews);
    expect(viewerGuideView(other.box.get())).toBeUndefined();
    expect(other.box.get().guideViews[guideViewKey('srv-1', 'viewer-a')]).toEqual({ zoom: 0, filter: 'favourites', tab: 'sports' });
    expect(other.box.get().guideViews[guideViewKey('srv-1', 'viewer-b')]).toEqual({ zoom: 2 });
  });

  test('a change keeps the fields it does not name, and choosing defaults again clears the entry', () => {
    const { box, store } = setup('srv-1', 'viewer-a');
    store.remember({ zoom: 0 });
    store.remember({ filter: 'favourites' });
    expect(viewerGuideView(box.get())).toEqual({ zoom: 0, filter: 'favourites' });
    store.remember({ zoom: 1 });
    expect(viewerGuideView(box.get())).toEqual({ filter: 'favourites' });
    store.remember({ filter: 'all' });
    expect(viewerGuideView(box.get())).toBeUndefined();
    expect(box.get().guideViews).toEqual({});

    store.remember({ tab: 'sports' });
    store.remember({ tab: '' });
    expect(box.get().guideViews).toEqual({});
  });

  test('a press that changes nothing stores nothing; no viewer, nothing is kept', () => {
    const { box, store } = setup('srv-1', 'viewer-a');
    const before = box.get().guideViews;
    store.remember({ zoom: 1, filter: 'all', tab: '' });
    expect(box.get().guideViews).toBe(before);
    store.remember({ zoom: 0 });
    const held = box.get().guideViews;
    store.remember({ zoom: 0 });
    expect(box.get().guideViews).toBe(held);
    const anonymous = setup('srv-1', '');
    anonymous.store.remember({ zoom: 0 });
    expect(anonymous.box.get().guideViews).toEqual({});
  });

  test('malformed changes are ignored field by field', () => {
    const { box, store } = setup('srv-1', 'viewer-a');
    store.remember({ zoom: 9 as never, filter: 'bogus', tab: 'sports' });
    expect(viewerGuideView(box.get())).toEqual({ tab: 'sports' });
  });

  test('loads stored entries under changes made first, and forgets a removed server', () => {
    const { box, store, forget } = setup('srv-1', 'viewer-a');
    store.remember({ zoom: 0 });
    store.load({
      [guideViewKey('srv-1', 'viewer-a')]: { zoom: 2 },
      [guideViewKey('srv-1', 'viewer-b')]: { filter: 'favourites' },
      [guideViewKey('srv-2', 'viewer-a')]: { tab: 'gone' },
      bogus: { zoom: 0 },
    });
    expect(viewerGuideView(box.get())).toEqual({ zoom: 0 });
    forget('srv-2');
    expect(Object.keys(box.get().guideViews).sort()).toEqual(
      [guideViewKey('srv-1', 'viewer-a'), guideViewKey('srv-1', 'viewer-b')].sort());
    forget('srv-1');
    expect(box.get().guideViews).toEqual({});
  });
});

test('guide scale reads legacy zoom and prefers an explicit current choice', () => {
  expect(guideScaleOf()).toBe('automatic');
  expect(guideScaleOf({ zoom: 0 })).toBe('wider');
  expect(guideScaleOf({ zoom: 1 })).toBe('automatic');
  expect(guideScaleOf({ zoom: 2 })).toBe('closer');
  expect(guideScaleOf({ zoom: 2, scale: 'automatic' })).toBe('automatic');
  const key = guideViewKey('server', 'viewer');
  expect(storedGuideViews({ [key]: { scale: 'closer', tab: 'sports' } })[key])
    .toEqual({ scale: 'closer', tab: 'sports' });
});
