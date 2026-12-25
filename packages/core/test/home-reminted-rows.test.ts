// Ether re-mints Home's row ids when the feed recomputes after playback: the old id answers 409
// cursor_expired (some builds: 404). Home must take the server's rows after a re-read (ids, order,
// membership), and a See all opened on an old id finds the row again before showing an error.
import { expect, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { Home, initialHome } from '../src/store/home';
import { Rows } from '../src/store/rows';
import { StateBox, idle } from '../src/store/state';
import type { VelaState } from '../src/store';
import { Session } from '../src/store/session';
import type { Bootstrap, Row as WireRow } from '../src/wire';
import { libraryOrderKey, shownHeroCards, withoutHiddenLibraries } from '../src/library-order';
import { viewerLibraryOrder } from '../src/store/library-orders';

const title = (id: string, positionSeconds = 0, played = false) => ({
  id, kind: 'movie', name: id, summary: '', genres: [], durationSeconds: 100, artwork: [],
  watch: { positionSeconds, played, favorite: false, watchlisted: false },
});

/** A feed whose row ids carry the snapshot they were minted in, as Ether's do. */
class Feed {
  snapshot = 1;
  calls: string[] = [];
  /** What each row holds now; purpose, name and the shelf's titles. */
  shelves: { key: string; name: string; purpose: WireRow['purpose']; titles: ReturnType<typeof title>[] }[] = [];
  keys = false;
  /** 409 like Ether's release builds, or 404 like the lab build of the report. */
  stale: 404 | 409 = 409;
  /** Bootstrap reads still to refuse with 409 bootstrap_changed (Ether rebuilding its feed). */
  changing = 0;
  /**
   * Bootstrap reads that still answer the previous snapshot's body (Ether 0.3.21's two-minute
   * bootstrap response cache, honest 304s included) while /rows already refuses its ids.
   */
  lagging = 0;
  id(key: string, snapshot = this.snapshot) { return `${key}@${snapshot}`; }
  row(shelf: Feed['shelves'][number], from = 0, limit = 20, snapshot = this.snapshot): WireRow {
    const items = shelf.titles.slice(from, from + limit);
    const more = from + limit < shelf.titles.length;
    const id = this.id(shelf.key, snapshot);
    return { id, ...(this.keys ? { key: shelf.key } : {}), name: shelf.name, purpose: shelf.purpose, receiptToken: '',
      continuation: more ? 'more' : 'exhausted', ...(more ? { nextCursor: `${id}|${from + limit}` } : {}),
      items: items.map(value => ({ id: `${shelf.key}:${value.id}`, kind: 'title' as const, title: value as never, receiptToken: '' })) };
  }
  bootstrap(snapshot = this.snapshot): Bootstrap {
    return { viewer: { id: 'v', name: 'Viewer' }, heroes: [], defaultSkinId: 'cinematic', capabilities: { skins: [], features: {} },
      rows: this.shelves.filter(shelf => shelf.titles.length).map(shelf => this.row(shelf, 0, 20, snapshot)) } as unknown as Bootstrap;
  }
  /** Playback recomputes the feed: every row gets a new id. */
  played() { this.snapshot++; }
  readonly adapter = {
    home: async () => {
      this.calls.push('bootstrap');
      if (this.changing > 0) {
        this.changing--;
        throw new VelaError({ class: 'conflict', code: 'bootstrap_changed', message: 'Home changed while loading', retry: { allowed: true, afterSeconds: 1, maxAttempts: 3 } } as never, 409);
      }
      if (this.lagging > 0) {
        this.lagging--;
        return this.bootstrap(this.snapshot - 1);
      }
      return this.bootstrap();
    },
    row: async (id: string, cursor?: string, limit = 20) => {
      this.calls.push(`row ${id}${cursor ? ` ${cursor}` : ''}`);
      const [key, snapshot] = id.split('@');
      const shelf = this.shelves.find(value => value.key === key);
      if (!shelf || Number(snapshot) !== this.snapshot) {
        throw new VelaError({ class: this.stale === 409 ? 'conflict' : 'not-found', code: this.stale === 409 ? 'cursor_expired' : 'row_not_found', message: 'Refresh from first page', retry: { allowed: false } } as never, this.stale);
      }
      return this.row(shelf, cursor ? Number(cursor.split('|')[1]) : 0, limit);
    },
    rows: async (_query: unknown, fresh?: boolean) => {
      this.calls.push(`rows${fresh ? ' fresh' : ''}`);
      return { items: [], continuation: 'exhausted' as const };
    },
  };
}

function harness(feed: Feed, onWait: (ms: number) => void = () => {}) {
  const box = new StateBox({ home: initialHome, libraries: idle(), rows: {}, auth: {}, libraryOrders: {} } as unknown as VelaState);
  const session = { epoch: 0, adoptCapabilities: Session.prototype.adoptCapabilities, onReset() {}, negotiate: async () => {}, ready: async () => ({ adapter: feed.adapter, images: async () => undefined }), check() {} };
  const home = new Home(box, session as unknown as Session, () => 640, 7_000, 1, 0, async () => {});
  const waits: number[] = [];
  const rows = new Rows(box, session as unknown as Session, () => 640, row => home.resolveRow(row), async ms => { waits.push(ms); onWait(ms); });
  return { box, home, rows, waits, ids: () => box.get().home.value!.rows.map(row => row.id), names: () => box.get().home.value!.rows.map(row => row.name) };
}

const films = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => title(`${prefix}-${index}`));

for (const stale of [409, 404] as const) {
  test(`after playback Home takes the server's re-minted row ids, and See all on the old id re-resolves once (${stale})`, async () => {
    const feed = new Feed();
    feed.stale = stale;
    feed.shelves = [
      { key: 'continue', name: 'Continue Watching', purpose: 'continue', titles: [title('film', 10)] },
      { key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 70) },
      { key: 'top', name: 'Top 10 Today', purpose: 'recommendation', titles: films('top', 10) },
    ];
    const { box, home, rows, ids } = harness(feed);
    await home.ensure();
    const before = box.get().home.value!.rows;
    // A See all page opened before the title was played (its row seeded from Home).
    rows.seed(before[1]!);

    feed.shelves[0]!.titles = [title('film', 55)];
    feed.played();
    await home.reconcile({ titleId: 'film', positionSeconds: 55, finished: false });

    expect(ids()).toEqual(['continue@2', 'new@2', 'top@2']);
    // Unchanged rows keep what they draw as and their card objects: nothing is drawn again.
    const after = box.get().home.value!.rows;
    expect(after[1]!.drawnAs).toBe('new@1');
    expect(after[1]!.items[0]).toBe(before[1]!.items[0]!);
    expect(after[0]!.items[0]!.progressSeconds).toBe(55);

    // See all opened from Home now reads the fresh id directly.
    rows.seed(after[2]!);
    await rows.load('top@2');
    expect(box.get().rows['top@2']!.load).toBe('ready');

    // The page opened on the old id asks for more: 409/404, Home read afresh, the fresh id read.
    feed.calls = [];
    await rows.load('new@1', true);
    expect(box.get().rows['new@1']!.load).toBe('ready');
    expect(feed.calls).toEqual(['row new@1 new@1|20', 'bootstrap', 'row new@2']);
    expect(box.get().rows['new@1']!.value!.items).toHaveLength(60);
    // And pages on from the fresh row's cursor.
    feed.calls = [];
    await rows.load('new@1', true);
    expect(feed.calls).toEqual(['row new@2 new@2|60']);
    expect(box.get().rows['new@1']!.value!.items.map(card => card.id)).toEqual(films('new', 70).map(value => value.id));
  });
}

test('a See all opened on an old id with nothing shown yet is found again in Home read afresh', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 30) }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  feed.played();
  feed.calls = [];
  // Opened by its link (no seed): the row is known from Home as it was drawn.
  await rows.load('new@1');
  expect(feed.calls).toEqual(['row new@1', 'bootstrap', 'row new@2']);
  expect(box.get().rows['new@1']!.load).toBe('ready');
  expect(box.get().home.value!.rows[0]!.id).toBe('new@2');
});

test('a row the fresh Home no longer has is an error after one re-resolve, not a loop', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 30) }, { key: 'gone', name: 'Gone', purpose: 'collection', titles: films('gone', 30) }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[1]!);
  feed.shelves.pop();
  feed.played();
  feed.calls = [];
  await rows.load('gone@1', true);
  expect(feed.calls).toEqual(['row gone@1 gone@1|20', 'bootstrap']);
  expect(box.get().rows['gone@1']!.load).toBe('failed');
  expect(box.get().home.value!.rows.map(row => row.id)).toEqual(['new@2']);
});

test('a title played to its end: Up Next appears once, where the server puts it, and no old shelf stays', async () => {
  const feed = new Feed();
  feed.shelves = [
    { key: 'continue', name: 'Continue Watching', purpose: 'continue', titles: [title('moon', 60)] },
    { key: 'trending', name: 'Trending Now', purpose: 'recommendation', titles: films('trend', 12) },
    { key: 'top', name: 'Top 10 Today', purpose: 'recommendation', titles: films('top', 10) },
    { key: 'up-next', name: 'Up Next', purpose: 'nextUp', titles: [title('episode-2')] },
    { key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 12) },
  ];
  const { home, ids, names } = harness(feed);
  await home.ensure();
  // The title finishes: Continue Watching empties, Up Next gains its sequel, every id is re-minted.
  feed.shelves[0]!.titles = [];
  feed.shelves[3]!.titles = [title('moon-2'), title('episode-2')];
  feed.played();
  await home.reconcile({ titleId: 'moon', positionSeconds: 0, finished: true });
  expect(names()).toEqual(['Trending Now', 'Top 10 Today', 'Up Next', 'New & Noteworthy']);
  expect(ids()).toEqual(['trending@2', 'top@2', 'up-next@2', 'new@2']);
});

test('with keys on the wire, a renamed row is matched by its key and two rows that share a name are not confused', async () => {
  const feed = new Feed();
  feed.keys = true;
  feed.shelves = [
    { key: 'because-1', name: 'Because you watched Alpha', purpose: 'recommendation', titles: films('a', 5) },
    { key: 'top', name: 'Top Rated', purpose: 'recommendation', titles: films('top', 5) },
  ];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  const shown = box.get().home.value!.rows;
  rows.seed(shown[0]!);
  feed.shelves[0]!.name = 'Because you watched Beta';
  feed.played();
  await home.reconcile({ titleId: 'unrelated', positionSeconds: 30, finished: false });
  const after = box.get().home.value!.rows;
  expect(after.map(row => row.id)).toEqual(['because-1@2', 'top@2']);
  expect(after[0]!.key).toBe('because-1');
  expect(after[0]!.drawnAs).toBeUndefined();
  expect(after[0]!.items[0]).toBe(shown[0]!.items[0]!);
  feed.played();
  feed.calls = [];
  await rows.load('because-1@1');
  expect(feed.calls).toEqual(['row because-1@1', 'bootstrap', 'row because-1@3']);
  expect(box.get().rows['because-1@1']!.value!.name).toBe('Because you watched Alpha');
});

test('a Home row paged past its first page keeps its cards after the re-read, pages on past them, and a stale id pages from the fresh row', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'continue', name: 'Continue Watching', purpose: 'continue', titles: [title('film', 10)] },
    { key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 70) }];
  const { box, home } = harness(feed);
  await home.ensure();
  await home.rowItems('new@1');
  const paged = box.get().home.value!.rows[1]!;
  expect(paged.items).toHaveLength(40);
  feed.shelves[0]!.titles = [title('film', 55)];
  feed.played();
  await home.reconcile({ titleId: 'film', positionSeconds: 55, finished: false });
  const row = box.get().home.value!.rows[1]!;
  expect(row.id).toBe('new@2');
  // Focus on the 30th card stays: the row still holds it, as the same object.
  expect(row.items).toHaveLength(40);
  expect(row.items[29]).toBe(paged.items[29]!);
  feed.calls = [];
  await home.rowItems('new@2');
  // The fresh cursor's first page holds only cards already shown: it reads on.
  expect(feed.calls).toEqual(['row new@2 new@2|20', 'row new@2 new@2|40']);
  expect(box.get().home.value!.rows[1]!.items).toHaveLength(60);

  // Ids re-minted again with no Home read yet: paging the row finds it again, once.
  feed.played();
  feed.calls = [];
  await home.rowItems('new@2');
  expect(feed.calls).toEqual(['row new@2 new@2|60', 'bootstrap', 'row new@3 new@3|20', 'row new@3 new@3|40', 'row new@3 new@3|60']);
  expect(box.get().home.value!.rows.map(value => value.id)).toEqual(['continue@3', 'new@3']);
  expect(box.get().home.value!.rows[1]!.items).toHaveLength(70);
});

test('a See all whose re-resolve meets 409 bootstrap_changed reads Home again on the server\'s terms, not an error', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'popular', name: 'Popular', purpose: 'recommendation', titles: films('pop', 30) }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[0]!);
  feed.played();
  // The rc.9 lab: the old id answers 409 cursor_expired, then the re-read meets the feed mid-rebuild.
  feed.changing = 2;
  feed.calls = [];
  await rows.load('popular@1', true);
  expect(feed.calls).toEqual(['row popular@1 popular@1|20', 'bootstrap', 'bootstrap', 'bootstrap', 'row popular@2']);
  expect(box.get().rows['popular@1']!.load).toBe('ready');
});

test('a re-resolve the server keeps refusing ends in the error after its allowed attempts, not a loop', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'popular', name: 'Popular', purpose: 'recommendation', titles: films('pop', 30) }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[0]!);
  feed.played();
  feed.changing = 10;
  feed.calls = [];
  await rows.load('popular@1', true);
  expect(feed.calls).toEqual(['row popular@1 popular@1|20', 'bootstrap', 'bootstrap', 'bootstrap']);
  expect(box.get().rows['popular@1']!.load).toBe('failed');
});

// Ether 0.3.21 kept serving a bootstrap body (its own two-minute response cache) that still listed
// row ids /rows had already expired: a fresh, uncached read can bring back the very id that just
// answered 409. The page stays loading and reads Home again on a backoff until the server lists
// a new id; Try again never sends the expired id again.
for (const stale of [409, 404] as const) {
  test(`a See all whose fresh Home still lists the expired id keeps loading and reads Home again until a new id appears (${stale})`, async () => {
    const feed = new Feed();
    feed.stale = stale;
    feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 70) }];
    const states: string[] = [];
    const { box, home, rows, waits } = harness(feed, () => states.push(box.get().rows['new@1']!.load));
    await home.ensure();
    rows.seed(box.get().home.value!.rows[0]!);
    feed.played();
    feed.lagging = 2;
    feed.calls = [];
    await rows.load('new@1', true);
    expect(feed.calls).toEqual(['row new@1 new@1|20', 'bootstrap', 'bootstrap', 'bootstrap', 'row new@2']);
    expect(waits).toEqual([3_000, 10_000]);
    // Loading through every wait, never the error.
    expect(states).toEqual(['loading', 'loading']);
    expect(box.get().rows['new@1']!.load).toBe('ready');
    expect(box.get().rows['new@1']!.value!.items).toHaveLength(60);
    // Home adopted the new id as soon as the server listed it.
    expect(box.get().home.value!.rows[0]!.id).toBe('new@2');
  });
}

test('a server that keeps listing the expired id for about two minutes ends in the error; Try again re-resolves and never resends the expired id', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 70) }];
  const { box, home, rows, waits } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[0]!);
  feed.played();
  feed.lagging = 100;
  feed.calls = [];
  await rows.load('new@1', true);
  expect(waits).toEqual([3_000, 10_000, 30_000, 60_000]);
  expect(feed.calls).toEqual(['row new@1 new@1|20', 'bootstrap', 'bootstrap', 'bootstrap', 'bootstrap', 'bootstrap']);
  const failure = box.get().rows['new@1']!;
  expect(failure.load).toBe('failed');
  expect(failure.value!.items).toHaveLength(20);

  // Try again while the server still lists it: Home read afresh again, the expired id not sent.
  feed.calls = [];
  waits.length = 0;
  await rows.load('new@1', true);
  expect(feed.calls.filter(call => call.startsWith('row '))).toEqual([]);
  expect(feed.calls.every(call => call === 'bootstrap')).toBe(true);
  expect(box.get().rows['new@1']!.load).toBe('failed');

  // Try again once the server lists the new id: one fresh read, then the new id.
  feed.lagging = 0;
  feed.calls = [];
  waits.length = 0;
  await rows.load('new@1', true);
  expect(feed.calls).toEqual(['bootstrap', 'row new@2']);
  expect(waits).toEqual([]);
  expect(box.get().rows['new@1']!.load).toBe('ready');
  expect(box.get().rows['new@1']!.value!.items).toHaveLength(60);
});

test('a page whose first read failed on an expired id re-resolves on Try again even after Home dropped that id', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 30) },
    { key: 'top', name: 'Top 10 Today', purpose: 'recommendation', titles: films('top', 10) }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  feed.played();
  feed.lagging = 100;
  // Opened by its link: nothing shown yet, the row known from Home as drawn.
  await rows.load('new@1');
  expect(box.get().rows['new@1']!.load).toBe('failed');
  // Home read afresh elsewhere (a playback stop) once the server listed the new ids.
  feed.lagging = 0;
  await home.refreshProgress();
  expect(box.get().home.value!.rows.map(row => row.id)).toEqual(['new@2', 'top@2']);
  feed.calls = [];
  await rows.load('new@1');
  expect(feed.calls).toEqual(['bootstrap', 'row new@2']);
  expect(box.get().rows['new@1']!.load).toBe('ready');
});

test('Home read afresh reads its further pages of rows past every cache', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New & Noteworthy', purpose: 'recommendation', titles: films('new', 30) }];
  const { box, home } = harness(feed);
  await home.ensure();
  // Home shows more rows than the fresh first page lists, and the server has more pages.
  box.update('home', state => ({ ...state, value: { ...state.value!, nextCursor: 'page-2', rows: [...state.value!.rows, { ...state.value!.rows[0]!, id: 'other@1', name: 'Other' }] } }));
  const bootstrap = feed.bootstrap;
  feed.bootstrap = (snapshot?: number) => ({ ...bootstrap.call(feed, snapshot), nextCursor: 'page-2' }) as Bootstrap;
  feed.played();
  feed.calls = [];
  await home.refreshProgress();
  expect(feed.calls).toEqual(['bootstrap', 'rows fresh']);
});

test('an in-place Home refresh keeps paged cards after an insertion at the head of their row', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'watch', name: 'Watchlist', purpose: 'watchlist', titles: films('film', 60) }];
  const { box, home } = harness(feed);
  await home.ensure();
  await home.rowItems('watch@1');
  const focused = box.get().home.value!.rows[0]!.items[34];
  feed.shelves[0]!.titles.unshift(title('new'));
  feed.played();

  await home.refresh('mutation');
  const row = box.get().home.value!.rows[0]!;
  expect(row.drawnAs).toBe('watch@1');
  expect(row.items[0]!.id).toBe('new');
  expect(row.items[35]).toBe(focused);
  expect(row.nextCursor).toBe('watch@2|40');
});

test('a Home row reads on past a page whose titles are all in libraries the viewer hid', async () => {
  const feed = new Feed();
  const shelf = (prefix: string, count: number, libraryId: string) => films(prefix, count).map(value => ({ ...value, libraryId }));
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [...shelf('film', 20, 'movies'), ...shelf('kids', 20, 'kids'), ...shelf('more', 20, 'movies')] }];
  const { box, home } = harness(feed);
  box.update('auth', () => ({ serverId: 'srv', viewerId: 'viewer' }) as never);
  box.update('libraryOrders', () => ({ [libraryOrderKey('srv', 'viewer')]: { order: [], hidden: ['kids'] } }));
  await home.ensure();
  feed.calls = [];
  await home.rowItems('new@1');
  expect(feed.calls).toEqual(['row new@1 new@1|20', 'row new@1 new@1|40']);
  expect(box.get().home.value!.rows[0]!.items).toHaveLength(60);
});

test('a later page leaves out only the six heroes Home shows, not a candidate ranked after them', async () => {
  const feed = new Feed();
  const ranked = films('hero', 7);
  const heroes = ranked.map(value => ({ title: value, receiptToken: '', reason: 'featured', action: { kind: 'play', titleId: value.id } }));
  const bootstrap = feed.bootstrap.bind(feed);
  feed.bootstrap = snapshot => ({ ...bootstrap(snapshot), heroes }) as unknown as Bootstrap;
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [...films('film', 20), ranked[0]!, ranked[6]!, ...films('more', 5)] }];
  const { box, home } = harness(feed);
  await home.ensure();
  await home.rowItems('new@1');
  const ids = box.get().home.value!.rows[0]!.items.map(item => item.id);
  // The first hero is on screen as a hero; the seventh is not, so its card stays.
  expect(ids).not.toContain('hero-0');
  expect(ids).toContain('hero-6');
});

test('a library a server names after Home answered reaches the heroes, the shelves and a See all page already held', async () => {
  const feed = new Feed();
  const publish = namesLate(feed);
  const pilot = { ...title('pilot'), kind: 'episode', showId: 's1' };
  const named = { ...title('ronin'), libraryId: 'films' };
  const heroes = [pilot, title('heat')].map(value => ({ title: value, receiptToken: '', reason: 'featured', action: { kind: 'play', titleId: value.id } }));
  const bootstrap = feed.bootstrap.bind(feed);
  feed.bootstrap = snapshot => ({ ...bootstrap(snapshot), heroes }) as unknown as Bootstrap;
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [pilot, title('heat'), named, title('noir')] as never }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[0]!);
  const libraries = (cards: { id: string; libraryId?: string }[] | undefined) => cards?.map(card => `${card.id}@${card.libraryId ?? ''}`);
  expect(libraries(box.get().home.value!.hero)).toEqual(['pilot@', 'heat@']);
  // The lookups that missed Home's read answer: the episode by its series, the movie by itself.
  publish(new Map([['s1', 'shows'], ['heat', 'movies'], ['ronin', 'other']]));
  expect(libraries(box.get().home.value!.hero)).toEqual(['pilot@shows', 'heat@movies']);
  expect(libraries(box.get().home.value!.rows[0]!.items)).toEqual(['pilot@shows', 'heat@movies', 'ronin@films', 'noir@']);
  expect(libraries(box.get().rows['new@1']!.value!.items)).toEqual(['pilot@shows', 'heat@movies', 'ronin@films', 'noir@']);
  // Nothing new to take: the same Home.
  const value = box.get().home.value;
  publish(new Map([['heat', 'movies']]));
  expect(box.get().home.value).toBe(value);
});

/** Gives the Feed's adapter the libraries a server names after it answered, as Jellyfin's lookups
 * do: each one named is kept (namedLibraries) and published to whoever listens. */
test('a shelf the server re-mints while it reads on spends what is left of its read-on, not a new one', async () => {
  const feed = new Feed();
  feed.stale = 404;
  feed.keys = true;
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: films('kids', 200).map(film => ({ ...film, libraryId: 'kids' })) }];
  const { box, home } = harness(feed);
  box.update('auth', () => ({ serverId: 'srv', viewerId: 'viewer' }) as never);
  box.update('libraryOrders', () => ({ [libraryOrderKey('srv', 'viewer')]: { order: [], hidden: ['kids'] } }));
  const request = feed.adapter.row;
  let count = 0;
  // The fifth page is asked for after the feed recomputed: the old id answers 404.
  feed.adapter.row = (...args) => {
    if (++count === 5) feed.played();
    return request(...args);
  };
  await home.ensure();
  const deadline = performance.now() + 60_000;
  while (feed.calls.filter(call => call === 'bootstrap').length < 2 || box.get().home.rowsLoading.length) {
    if (performance.now() > deadline) throw new Error(JSON.stringify(feed.calls));
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(feed.calls).toEqual([
    'bootstrap',
    'row new@1 new@1|20', 'row new@1 new@1|40', 'row new@1 new@1|60', 'row new@1 new@1|80', 'row new@1 new@1|100',
    'bootstrap',
  ]);
  expect(box.get().home.value!.rows[0]!.id).toBe('new@2');
});

function namesLate(feed: Feed): (named: ReadonlyMap<string, string>) => void {
  const kept = new Map<string, string>();
  const listeners = new Set<(named: ReadonlyMap<string, string>) => void>();
  Object.assign(feed.adapter, {
    namedLibraries: () => kept,
    onLibrariesNamed: (listener: (named: ReadonlyMap<string, string>) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return named => {
    for (const [key, library] of named) kept.set(key, library);
    for (const listener of listeners) listener(named);
  };
}

/** A Feed whose adapter publishes late libraries (as Jellyfin's does), and whose next reads wait. */
function lateFeed() {
  const feed = new Feed();
  const late = { publish: namesLate(feed) };
  let open = () => {};
  const hold = () => new Promise<void>(resolve => { open = resolve; });
  return { feed, late, hold, open: () => open() };
}
const episodeOf = (id: string, showId: string) => ({ ...title(id), kind: 'episode', showId });
const libraries = (cards: { id: string; libraryId?: string }[] | undefined) => cards?.map(card => `${card.id}@${card.libraryId ?? ''}`);

test('a late library reaches a See all page while it reads on, the cards it adds, and stays when the read fails', async () => {
  const { feed, late, hold, open } = lateFeed();
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [episodeOf('p1', 's1'), ...films('film', 19), episodeOf('p2', 's1'), title('heat')] as never }];
  const { box, home, rows } = harness(feed);
  await home.ensure();
  rows.seed(box.get().home.value!.rows[0]!);
  const read = feed.adapter.row;
  let gate = hold();
  feed.adapter.row = async (...args: Parameters<typeof read>) => { await gate; return read(...args); };
  const paging = rows.load('new@1', true);
  await new Promise(resolve => setTimeout(resolve, 1));
  late.publish(new Map([['s1', 'shows']]));
  open();
  await paging;
  const page = () => libraries(box.get().rows['new@1']!.value!.items)!;
  expect(page().filter(card => card.startsWith('p'))).toEqual(['p1@shows', 'p2@shows']);
  // A read that fails keeps a library named while it ran.
  feed.adapter.row = async () => { await gate; throw new Error('offline'); };
  box.update('rows', value => ({ ...value, 'new@1': { ...value['new@1']!, value: { ...value['new@1']!.value!, continuation: 'more', nextCursor: 'new@1|22' } } }));
  gate = hold();
  const failing = rows.load('new@1', true);
  await new Promise(resolve => setTimeout(resolve, 1));
  late.publish(new Map([['film-0', 'films']]));
  open();
  await failing;
  expect(box.get().rows['new@1']!.load).toBe('failed');
  expect(page()).toContain('film-0@films');
});

test('a late library named while Home is read again stays on the Home that read brings', async () => {
  const { feed, late, hold, open } = lateFeed();
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [episodeOf('p1', 's1'), title('heat')] as never }];
  const { box, home } = harness(feed);
  await home.ensure();
  // The server's Home changes (a new title), and its read waits.
  feed.shelves[0]!.titles = [title('noir'), episodeOf('p1', 's1'), title('heat')] as never;
  const read = feed.adapter.home;
  const gate = hold();
  feed.adapter.home = async () => { await gate; return read(); };
  const refresh = home.refresh('mutation');
  await new Promise(resolve => setTimeout(resolve, 1));
  late.publish(new Map([['s1', 'shows']]));
  open();
  await refresh;
  expect(libraries(box.get().home.value!.rows[0]!.items)).toEqual(['noir@', 'p1@shows', 'heat@']);
});

/** Every title a viewer who hid `hidden` would see on Home (heroes and shelves), at each change of Home. */
function watchShown(box: StateBox<VelaState>, hidden: string[]) {
  const seen: string[][] = [];
  const record = () => {
    const value = box.get().home.value;
    if (!value) return;
    seen.push([...shownHeroCards(value.hero, hidden).map(card => `hero:${card.id}`), ...value.rows.flatMap(row => withoutHiddenLibraries(row.items, hidden).map(card => card.id))]);
  };
  const stop = box.subscribe(record);
  return { seen, stop, now: () => seen.at(-1) ?? [] };
}

test('while a library is hidden, a title still being placed stays off Home: it never shows and then goes, and shows once placed in a shown library', async () => {
  const { feed, late } = lateFeed();
  const pilot = episodeOf('pilot', 's1');
  const heroes = [pilot, title('heat')].map(value => ({ title: value, receiptToken: '', reason: 'featured', action: { kind: 'play', titleId: value.id } }));
  const bootstrap = feed.bootstrap.bind(feed);
  feed.bootstrap = snapshot => ({ ...bootstrap(snapshot), heroes }) as unknown as Bootstrap;
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [pilot, title('heat'), { ...title('ronin'), libraryId: 'films' }] as never }];
  const { box, home } = harness(feed);
  box.update('auth', () => ({ serverId: 'srv', viewerId: 'viewer' }) as never);
  box.update('libraryOrders', () => ({ [libraryOrderKey('srv', 'viewer')]: { order: [], hidden: ['kids'] } }));
  const watch = watchShown(box, ['kids']);
  try {
    await home.ensure();
    // Pending: only the title already placed shows.
    expect(watch.now()).toEqual(['ronin']);
    // The lookups answer: the episode's series is in Kids (hidden), Heat in Films (shown).
    late.publish(new Map([['s1', 'kids'], ['heat', 'films']]));
    expect(watch.now()).toEqual(['hero:heat', 'heat', 'ronin']);
    // At no point did the hidden library's title reach Home, and Heat never showed before it was placed.
    expect(watch.seen.some(ids => ids.some(id => id.endsWith('pilot')))).toBe(false);
    const placed = watch.seen.findIndex(ids => ids.includes('heat'));
    expect(watch.seen.slice(placed).every(ids => ids.includes('heat'))).toBe(true);
  } finally { watch.stop(); }
});

test('with nothing hidden, a title no library names shows on Home as before and Home reads nothing more for it', async () => {
  const feed = new Feed();
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: films('film', 60) }];
  const { box, home } = harness(feed);
  box.update('auth', () => ({ serverId: 'srv', viewerId: 'viewer' }) as never);
  await home.ensure();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(feed.calls).toEqual(['bootstrap']);
  expect(withoutHiddenLibraries(box.get().home.value!.rows[0]!.items, viewerLibraryOrder(box.get())?.hidden)).toHaveLength(20);
});

test('while a library is hidden, a shelf whose titles cannot be placed reads on to fill, a few pages per Home read and no further', async () => {
  const feed = new Feed();
  // 200 titles no library names, then one in a shown library past where the read-on stops.
  feed.shelves = [{ key: 'new', name: 'New', purpose: 'recommendation', titles: [...films('unplaced', 200), { ...title('heat'), libraryId: 'films' }] as never }];
  const { box, home } = harness(feed);
  box.update('auth', () => ({ serverId: 'srv', viewerId: 'viewer' }) as never);
  box.update('libraryOrders', () => ({ [libraryOrderKey('srv', 'viewer')]: { order: [], hidden: ['kids'] } }));
  await home.ensure();
  const deadline = performance.now() + 60_000;
  while (feed.calls.length < 6 || box.get().home.rowsLoading.length) {
    if (performance.now() > deadline) throw new Error(JSON.stringify(feed.calls));
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(feed.calls).toEqual(['bootstrap', 'row new@1 new@1|20', 'row new@1 new@1|40', 'row new@1 new@1|60', 'row new@1 new@1|80', 'row new@1 new@1|100']);
  expect(withoutHiddenLibraries(box.get().home.value!.rows[0]!.items, ['kids'])).toEqual([]);
});
