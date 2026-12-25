// Scrub thumbnails: where a moment's frame sits in the sheets, the sheets as image URIs, the sheet
// cache's reads, and each adapter's offer and sheet read.
import { afterEach, describe, expect, test } from 'bun:test';
import { base64, jellyfinTrickplay, sameTrickplay, sheetURI, trickplayCell } from '../src/protocol/trickplay';
import { TrickplayCache, type SheetRead } from '../src/store/trickplay';
import { JellyfinAdapter } from '../src/adapter/jellyfin';
import { EtherAdapter } from '../src/adapter/ether';
import { Playback, initialPlayback } from '../src/store/playback';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type { TrickplaySheet } from '../src/adapter/capabilities';
import type * as V from '../src/wire';
import { FakeCredentials, device, restoreFetch, routeFetch } from './helpers';

afterEach(restoreFetch);

const offer: V.TrickplayMetadata = { width: 320, height: 180, intervalMs: 10_000, count: 250, cols: 10, rows: 10, coverageUntilMs: 2_500_000, revision: 1 };
const jpeg = (marker = 1) => new Uint8Array([0xff, 0xd8, 0xff, marker]);
/** An Ether offer of 5 by 2 sheets that names the slots it has. */
const sparse = (slots: number[], extra: Partial<V.TrickplayMetadata> = {}): V.TrickplayMetadata => {
  const bits = Buffer.alloc(Math.floor(Math.max(-1, ...slots) / 8) + 1);
  for (const slot of slots) bits[Math.floor(slot / 8)]! |= 1 << (slot % 8);
  return { ...offer, count: 720, cols: 5, rows: 2, coverageUntilMs: 0, ...(slots.length ? { slots: bits.toString('base64') } : {}), onDemand: true, ...extra };
};
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe('trickplayCell', () => {
  test('finds the slot, its sheet and its cell', () => {
    expect(trickplayCell(offer, 0)).toEqual({ sheet: 0, column: 0, row: 0 });
    expect(trickplayCell(offer, 9.99)).toEqual({ sheet: 0, column: 0, row: 0 });
    expect(trickplayCell(offer, 125)).toEqual({ sheet: 0, column: 2, row: 1 });
    // Slot 100 starts the second sheet; slot 123 is its fourth column, third row.
    expect(trickplayCell(offer, 1000)).toEqual({ sheet: 1, column: 0, row: 0 });
    expect(trickplayCell(offer, 1235)).toEqual({ sheet: 1, column: 3, row: 2 });
  });

  test('has no frame before zero, past the last slot or beyond contiguous coverage', () => {
    expect(trickplayCell(offer, -1)).toBeNull();
    expect(trickplayCell(offer, Number.NaN)).toBeNull();
    expect(trickplayCell(offer, 2500)).toBeNull();
    const growing = { ...offer, coverageUntilMs: 65_000 };
    expect(trickplayCell(growing, 60)).toEqual({ sheet: 0, column: 6, row: 0 });
    expect(trickplayCell(growing, 70)).toBeNull();
    expect(trickplayCell({ ...offer, coverageUntilMs: 0 }, 0)).toBeNull();
  });
});

describe('an offer that names its slots', () => {
  const at = (from: V.TrickplayMetadata, seconds: number) => {
    const cell = trickplayCell(from, seconds);
    return cell && cell.sheet * 10 + cell.row * 5 + cell.column;
  };

  test('finds every slot, at each place in the bytes', () => {
    for (let slot = 0; slot < 40; slot++) expect(at(sparse([slot]), slot * 10)).toBe(slot);
    // The same bits as the server writes for three slots.
    expect(sparse([0, 1, 2]).slots).toBe('Bw==');
  });

  test('shows the nearest frame before the moment, for less than a minute', () => {
    const resumed = sparse([240, 243]); // 40:00 and 40:30
    expect(at(resumed, 2399)).toBeNull();
    expect(at(resumed, 2400)).toBe(240);
    expect(at(resumed, 2429)).toBe(240);
    expect(at(resumed, 2430)).toBe(243);
    expect(at(resumed, 2489)).toBe(243);
    expect(at(resumed, 2490)).toBeNull();
    // The sheet is that of the frame, not of the moment.
    expect(trickplayCell(sparse([9]), 115)).toEqual({ sheet: 0, column: 4, row: 1 });
    expect(at(sparse([0, 6]), 119)).toBe(6);
  });

  test('shows one from as long before as the server says', () => {
    const film = sparse([0, 60], { reachMs: 600_000 }); // 0:00 and 10:00
    expect(at(film, 299)).toBe(0);
    expect(at(film, 599)).toBe(0);
    expect(at(film, 600)).toBe(60);
    expect(at(film, 1199)).toBe(60);
    expect(at(film, 1200)).toBeNull();
    expect(at(sparse([0, 60, 90], { reachMs: 600_000 }), 1000)).toBe(90);
    // It says nothing about an offer that does not name its slots.
    expect(trickplayCell({ ...offer, coverageUntilMs: 60_000, reachMs: 600_000 }, 70)).toBeNull();
  });

  test('has no frame past the last slot or without a name for it', () => {
    expect(at(sparse([719], { count: 719 }), 7190)).toBeNull();
    expect(at(sparse([], { coverageUntilMs: 0 }), 0)).toBeNull();
  });

  test('text that is not base64 as a whole names none', () => {
    const every = Array.from({ length: 40 }, (_, slot) => slot);
    for (const slots of ['', '=', '!!!!', 'not base64!', 'B!', 'Bw', 'Bw=', 'Bw==Bw==', 'Bw=\n', '\u00e4\u00e4\u00e4\u00e4', 7 as never, null as never]) {
      expect(every.filter(slot => trickplayCell(sparse([], { slots, coverageUntilMs: 400_000 }), slot * 10))).toEqual([]);
    }
    // Bits after the last byte belong to no slot.
    expect(every.filter(slot => trickplayCell(sparse([], { slots: 'Bz==' }), slot * 10 + 9) && slot < 3)).toEqual([0, 1, 2]);
    expect(trickplayCell(sparse([], { slots: 'AR==' }), 120)).toBeNull();
  });

  test('a change of its slots is another offer', () => {
    expect(sameTrickplay(sparse([1]), sparse([1]))).toBe(true);
    expect(sameTrickplay(sparse([1]), sparse([1, 2]))).toBe(false);
    expect(sameTrickplay(sparse([]), sparse([], { onDemand: undefined }))).toBe(false);
    expect(sameTrickplay(sparse([1]), sparse([1], { reachMs: 600_000 }))).toBe(false);
    expect(sameTrickplay(offer, { ...offer, coverageUntilMs: 10_000 })).toBe(false);
    expect(sameTrickplay(offer, undefined)).toBe(false);
    expect(sameTrickplay(undefined, undefined)).toBe(true);
  });
});

describe('sheet images', () => {
  test('base64 matches the platform encoder at every padding', () => {
    for (const text of ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar']) {
      const bytes = new TextEncoder().encode(text);
      expect(base64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(base64(all)).toBe(Buffer.from(all).toString('base64'));
  });

  test('only JPEG and PNG become images; an untyped sheet is known by its bytes', () => {
    expect(sheetURI(jpeg(), 'image/jpeg')).toBe(`data:image/jpeg;base64,${Buffer.from(jpeg()).toString('base64')}`);
    expect(sheetURI(jpeg(), '')).toStartWith('data:image/jpeg;base64,');
    expect(sheetURI(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'application/octet-stream')).toStartWith('data:image/png;base64,');
    expect(sheetURI(jpeg(), 'text/html')).toBeNull();
    expect(sheetURI(new Uint8Array([1, 2, 3]), '')).toBeNull();
    expect(sheetURI(new Uint8Array(), 'image/jpeg')).toBeNull();
  });
});

describe('jellyfinTrickplay', () => {
  const info = (Width: number) => ({ Width, Height: Width * 9 / 16, TileWidth: 10, TileHeight: 10, ThumbnailCount: 600, Interval: 10000, Bandwidth: 1 });

  test('reads Jellyfin\'s source-then-width manifest for the playing source, nearest 320 wide', () => {
    const manifest = { main: { 160: info(160), 320: info(320), 640: info(640) }, other: { 320: { ...info(320), Interval: 5000 } } };
    expect(jellyfinTrickplay(manifest, 'main')).toEqual({ sourceId: 'main', width: 320, height: 180, intervalMs: 10000, count: 600, cols: 10, rows: 10, coverageUntilMs: 6_000_000, revision: 0 });
    expect(jellyfinTrickplay(manifest, 'other')?.intervalMs).toBe(5000);
    expect(jellyfinTrickplay(manifest, 'missing')).toBeNull();
  });

  test('reads a width-first manifest too, and takes a single source as the playing one', () => {
    expect(jellyfinTrickplay({ 320: { 'item-guid': info(320) } }, 'source-id')).toMatchObject({ sourceId: 'item-guid', width: 320, count: 600 });
  });

  test('ignores empty, malformed or incomplete manifests', () => {
    expect(jellyfinTrickplay(undefined, 'main')).toBeNull();
    expect(jellyfinTrickplay({}, 'main')).toBeNull();
    expect(jellyfinTrickplay({ main: { 320: { ...info(320), Interval: 0 } } }, 'main')).toBeNull();
    expect(jellyfinTrickplay({ main: 'x' }, 'main')).toBeNull();
  });
});

describe('TrickplayCache', () => {
  function reader(answers: (index: number, etag?: string) => TrickplaySheet | null | Promise<TrickplaySheet | null>) {
    const reads: { index: number; etag?: string; made?: boolean }[] = [];
    const read: SheetRead = async (index, etag, _signal, made) => {
      reads.push({ index, ...(etag ? { etag } : {}), ...(made ? { made } : {}) });
      return answers(index, etag);
    };
    return { reads, read };
  }

  test('reads a sheet once, then draws every frame of it from the copy held', async () => {
    const cache = new TrickplayCache();
    let heard = 0;
    cache.subscribe(() => heard++);
    const { reads, read } = reader(index => ({ bytes: jpeg(index), mimeType: 'image/jpeg', etag: `"s${index}"` }));
    expect(cache.frame('s1', 1, offer, 125, read)).toBeNull();
    expect(cache.frame('s1', 1, offer, 135, read)).toBeNull();
    await settle();
    expect(heard).toBe(1);
    expect(cache.frame('s1', 1, offer, 125, read)).toEqual({
      sheet: 0, column: 2, row: 1, columns: 10, rows: 10, width: 320, height: 180, uri: sheetURI(jpeg(0), 'image/jpeg')!,
    });
    expect(cache.frame('s1', 1, offer, 990, read)?.column).toBe(9);
    expect(reads).toEqual([{ index: 0 }]);
  });

  test('a new revision is revalidated with the ETag while the held copy stays on screen', async () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    let release!: (value: TrickplaySheet) => void;
    const { reads, read } = reader((_, etag) => etag ? new Promise(resolve => { release = resolve; }) : { bytes: jpeg(1), mimeType: 'image/jpeg', etag: '"r1"' });
    cache.frame('s1', 1, offer, 0, read);
    await settle();
    const before = cache.frame('s1', 1, offer, 0, read)!.uri;
    const republished = { ...offer, revision: 2 };
    expect(cache.frame('s1', 1, republished, 0, read)?.uri).toBe(before);
    expect(reads).toEqual([{ index: 0 }, { index: 0, etag: '"r1"' }]);
    release('unchanged');
    await settle();
    expect(cache.frame('s1', 1, republished, 0, read)?.uri).toBe(before);
    expect(reads.length).toBe(2);
    // An aged sheet is revalidated too, and new bytes replace it.
    now += 61_000;
    cache.frame('s1', 1, republished, 0, read);
    release({ bytes: jpeg(9), mimeType: 'image/jpeg' });
    await settle();
    expect(cache.frame('s1', 1, republished, 0, read)?.uri).toBe(sheetURI(jpeg(9), 'image/jpeg')!);
  });

  test('a sheet the server lacks, or a failed read, is asked again only later', async () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    let fail = true;
    const { reads, read } = reader(() => { if (fail) throw new Error('offline'); return null; });
    cache.frame('s1', 1, offer, 0, read);
    await settle();
    cache.frame('s1', 1, offer, 0, read);
    expect(reads.length).toBe(1);
    now += 15_000;
    fail = false;
    cache.frame('s1', 1, offer, 0, read);
    await settle();
    expect(reads.length).toBe(2);
    expect(cache.frame('s1', 1, offer, 0, read)).toBeNull();
    expect(reads.length).toBe(2);
  });

  test('another session or source generation never sees the old sheets, nor a late answer for them', async () => {
    const cache = new TrickplayCache();
    let release!: (value: TrickplaySheet) => void;
    const slow: SheetRead = () => new Promise(resolve => { release = resolve; });
    cache.frame('s1', 1, offer, 0, slow);
    const { reads, read } = reader(() => ({ bytes: jpeg(2), mimeType: 'image/jpeg' }));
    expect(cache.frame('s1', 2, offer, 0, read)).toBeNull();
    release({ bytes: jpeg(1), mimeType: 'image/jpeg' });
    await settle();
    expect(cache.frame('s1', 2, offer, 0, read)?.uri).toBe(sheetURI(jpeg(2), 'image/jpeg')!);
    expect(cache.frame('s2', 2, offer, 0, read)).toBeNull();
    expect(reads.length).toBe(2);
  });

  test('holds a few sheets, letting the least recently used go', async () => {
    const cache = new TrickplayCache();
    const long = { ...offer, count: 1000, coverageUntilMs: 10_000_000 };
    const { reads, read } = reader(index => ({ bytes: jpeg(index), mimeType: 'image/jpeg' }));
    for (const sheet of [0, 1, 2, 3, 4]) { cache.frame('s1', 1, long, sheet * 1000, read); await settle(); }
    expect(reads.map(r => r.index)).toEqual([0, 1, 2, 3, 4]);
    cache.frame('s1', 1, long, 4000, read);
    cache.frame('s1', 1, long, 0, read);
    await settle();
    expect(reads.map(r => r.index)).toEqual([0, 1, 2, 3, 4, 0]);
  });
});

describe('TrickplayCache with named slots', () => {
  function server() {
    const reads: { index: number; etag?: string; made: boolean; slot?: number }[] = [];
    let release: ((value: TrickplaySheet | null) => void)[] = [];
    const read: SheetRead = (index, etag, _signal, made, slot) => {
      reads.push({ index, ...(etag ? { etag } : {}), made, ...(slot === undefined ? {} : { slot }) });
      return new Promise(resolve => release.push(resolve));
    };
    return { reads, read, async answer(value: TrickplaySheet | null) { release.shift()!(value); await settle(); } };
  }
  const sheet = (marker: number): TrickplaySheet => ({ bytes: jpeg(marker), mimeType: 'image/jpeg', etag: `"${marker}"` });

  test('drawing asks the server only for what it has', async () => {
    const cache = new TrickplayCache();
    const { reads, read, answer } = server();
    expect(cache.frame('s1', 1, sparse([240]), 2405, read)).toBeNull();
    await answer(sheet(1));
    expect(cache.frame('s1', 1, sparse([240]), 2455, read)).toMatchObject({ sheet: 24, column: 0, row: 0 });
    expect(cache.frame('s1', 1, sparse([240]), 100, read)).toBeNull();
    expect(reads).toEqual([{ index: 24, made: true }]);
    // An older server has no such word, and makes what is missing.
    cache.frame('s2', 1, offer, 0, read);
    expect(reads[1]).toEqual({ index: 0, made: false });
  });

  test('a slot named since the sheet was read is not drawn from the old copy', async () => {
    const cache = new TrickplayCache();
    const { reads, read, answer } = server();
    const first = sparse([242], { revision: 1 });
    cache.frame('s1', 1, first, 2420, read);
    await answer(sheet(1));
    const second = sparse([240, 242, 243], { revision: 2 });
    // No frame of the old copy is before 40:00. After 40:30 the one of 40:20 stays until then.
    expect(cache.frame('s1', 1, second, 2400, read)).toBeNull();
    expect(cache.frame('s1', 1, second, 2430, read)).toMatchObject({ column: 2, uri: sheetURI(jpeg(1), 'image/jpeg')! });
    expect(reads).toEqual([{ index: 24, made: true }, { index: 24, etag: '"1"', made: true }]);
    // A third offer comes while that read runs: its new slot is not in the answer.
    const third = sparse([240, 242, 243, 244], { revision: 3 });
    expect(cache.frame('s1', 1, third, 2440, read)).toMatchObject({ column: 2 });
    await answer(sheet(2));
    expect(cache.frame('s1', 1, third, 2440, read)).toMatchObject({ column: 3, uri: sheetURI(jpeg(2), 'image/jpeg')! });
    // The server had it painted already.
    await answer('unchanged');
    expect(cache.frame('s1', 1, third, 2440, read)).toMatchObject({ column: 4 });
    expect(reads.length).toBe(3);
  });

  // At 16:50 (slot 101, the second of sheet 10). The minute before it reaches back to slot 96 of sheet 9.
  const copies = { held: [96, 101], old: [95, 105], missing: [] };
  for (const [own, before, shown] of [
    ['held', 'held', 101], ['held', 'old', 101], ['held', 'missing', 101],
    ['old', 'held', 96], ['old', 'old', null], ['old', 'missing', null],
    ['missing', 'held', 96], ['missing', 'old', null], ['missing', 'missing', null],
  ] as const) {
    test(`own sheet ${own}, the one before ${before}: shows ${shown}`, async () => {
      const cache = new TrickplayCache();
      const { reads, read, answer } = server();
      const cell = (slot: number) => ({ sheet: Math.floor(slot / 10), column: slot % 5, row: Math.floor(slot / 5) % 2 });
      const has = [...copies[own].filter(slot => slot >= 100), ...copies[before].filter(slot => slot < 100)];
      for (const slot of has) { cache.frame('s1', 1, sparse(has), slot * 10, read); await answer(sheet(slot)); }
      reads.length = 0;
      const now = sparse([...new Set([95, 96, 101, 105, ...has])], { revision: own === 'held' && before === 'held' ? 1 : 2 });
      const frame = cache.frame('s1', 1, now, 1015, read);
      if (shown === null) expect(frame).toBeNull();
      else expect(frame).toMatchObject({ ...cell(shown), uri: sheetURI(jpeg(shown), 'image/jpeg')! });
      // Only the sheet of the nearest is read for it.
      expect(reads.map(r => r.index)).toEqual(own === 'held' && before === 'held' ? [] : [10]);
    });
  }

  test('the own place alone: which sheet, its picture once read, never an earlier one', async () => {
    const cache = new TrickplayCache();
    const { reads, read, answer } = server();
    const has = sparse([240]);
    expect(cache.exact('s1', 1, has, 2415, read)).toBeNull();
    expect(cache.exact('s1', 1, has, 2405, null)).toEqual({ sheet: 24, frame: null, reading: false });
    expect(reads).toEqual([]);
    expect(cache.exact('s1', 1, has, 2405, read)).toEqual({ sheet: 24, frame: null, reading: true });
    expect(cache.exact('s1', 1, has, 2405, null)).toEqual({ sheet: 24, frame: null, reading: true });
    await answer(sheet(1));
    expect(cache.exact('s1', 1, has, 2405, null)).toMatchObject({ sheet: 24, frame: { sheet: 24, column: 0, row: 0 }, reading: false });
    // Named since, so not in the copy held.
    expect(cache.exact('s1', 1, sparse([240, 241], { revision: 2 }), 2415, null)).toEqual({ sheet: 24, frame: null, reading: false });
  });

  test('the own place of a server that names none: not from a copy that was read before it was made', async () => {
    const cache = new TrickplayCache();
    const { reads, read, answer } = server();
    const early = { ...offer, coverageUntilMs: 10_000 }, late = { ...offer, coverageUntilMs: 100_000, revision: 2 };
    expect(cache.exact('s1', 1, early, 0, read)).toEqual({ sheet: 0, frame: null, reading: true });
    await answer(sheet(1));
    expect(cache.exact('s1', 1, early, 0, read)).toMatchObject({ frame: { column: 0 } });
    expect(cache.exact('s1', 1, late, 50, read)).toEqual({ sheet: 0, frame: null, reading: true });
    expect(reads).toHaveLength(2);
    // The timeline shows it meanwhile, as before.
    expect(cache.frame('s1', 1, late, 50, read)).toMatchObject({ column: 5 });
    await answer(sheet(2));
    expect(cache.exact('s1', 1, late, 50, read)).toMatchObject({ frame: { column: 5, uri: sheetURI(jpeg(2), 'image/jpeg')! } });
    expect(reads).toHaveLength(2);
  });

  test('text that is not base64 reads and asks for nothing', () => {
    const cache = new TrickplayCache();
    const { reads, read } = server();
    for (const slots of ['not base64!', 'Bw=']) {
      for (let slot = 0; slot < 40; slot++) {
        expect(cache.frame('s1', 1, sparse([], { slots }), slot * 10, read)).toBeNull();
        expect(cache.exact('s1', 1, sparse([], { slots }), slot * 10, read)).toBeNull();
        expect(cache.ask('s1', 1, sparse([], { slots }), slot * 10, read)).toBe(0);
      }
    }
    expect(reads).toEqual([]);
  });

  test('a copy that could not be read again is tried after 15 seconds, not a minute', async () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    const { reads, read, answer } = server();
    cache.frame('s1', 1, sparse([240]), 2400, read);
    await answer(sheet(1));
    const named = sparse([240, 248], { revision: 2 });
    cache.frame('s1', 1, named, 2480, read);
    await answer(null);
    now += 14_999;
    expect(cache.frame('s1', 1, named, 2480, read)).toBeNull();
    expect(reads.length).toBe(2);
    now++;
    cache.frame('s1', 1, named, 2480, read);
    expect(reads.length).toBe(3);
    await answer(sheet(2));
    expect(cache.frame('s1', 1, named, 2480, read)).toMatchObject({ column: 3, row: 1 });
    // Read, it has the minute again.
    now += 15_000;
    cache.frame('s1', 1, named, 2480, read);
    expect(reads.length).toBe(3);
  });

  test('five seconds lie between any two asks, and a rest that is too early hears how long it has to wait', () => {
    let now = 1000;
    const cache = new TrickplayCache(() => now);
    const { reads, read } = server();
    const has = sparse([240]);
    expect(cache.ask('s1', 1, has, 1000, read)).toBe(0);
    now += 2000;
    expect(cache.ask('s1', 1, has, 3000, read)).toBe(3000);
    expect(cache.ask('s1', 1, has, 2400, read)).toBe(0); // there is one
    expect(cache.ask('s1', 1, has, 1050, read)).toBe(13_000); // its sheet was asked for
    now += 2999;
    // Another title does not start it over.
    expect(cache.ask('s2', 1, has, 3000, read)).toBe(1);
    expect(reads.map(r => r.index)).toEqual([10]);
    now++;
    expect(cache.ask('s2', 1, has, 3000, read)).toBe(0);
    expect(reads.map(r => r.index)).toEqual([10, 30]);
  });

  test('a rest where there is none asks once for the sheet, and again only later', async () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    const { reads, read, answer } = server();
    const has = sparse([240]);
    cache.ask('s1', 1, has, 2400, read); // there is one
    cache.ask('s1', 1, { ...has, onDemand: undefined }, 1000, read);
    cache.ask('s1', 1, has, 7200, read); // past the end
    expect(reads).toEqual([]);
    cache.ask('s1', 1, has, 1000, read);
    cache.ask('s1', 1, has, 1090, read);
    expect(reads).toEqual([{ index: 10, made: false, slot: 100 }]);
    // What comes back is not drawn. The next offer names what was made.
    await answer(sheet(1));
    expect(cache.frame('s1', 1, has, 1000, read)).toBeNull();
    expect(reads.length).toBe(1);
    const made = sparse([102, 240], { revision: 2 });
    expect(cache.frame('s1', 1, made, 1020, read)).toBeNull();
    await answer(sheet(2));
    expect(cache.frame('s1', 1, made, 1020, read)).toMatchObject({ sheet: 10, column: 2, row: 0 });
    expect(reads.slice(1)).toEqual([{ index: 10, made: true }]);
    // The first place is still empty.
    now += 14_999;
    cache.ask('s1', 1, made, 1000, read);
    expect(reads.length).toBe(2);
    now++;
    cache.ask('s1', 1, made, 1000, read);
    expect(reads.slice(2)).toEqual([{ index: 10, etag: '"2"', made: false, slot: 100 }]);
    // Another release has not been asked.
    now += 5000;
    cache.ask('s1', 2, made, 1000, read);
    expect(reads.length).toBe(4);
  });

  test('a hole beside a frame that is there is asked for, and the frame shows meanwhile', async () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    const { reads, read, answer } = server();
    // Of sheet 10 only its first was made, then the viewer pointed at sheet 30.
    cache.ask('s1', 1, sparse([]), 1000, read);
    now += 6000;
    const left = sparse([100], { revision: 2 });
    cache.ask('s1', 1, left, 3000, read);
    cache.frame('s1', 1, left, 1050, read);
    expect(reads.map(r => [r.index, r.slot])).toEqual([[10, 100], [30, 300], [10, undefined]]);
    // Back at sheet 10, at another place of it.
    now += 5000;
    expect(cache.ask('s1', 1, left, 1050, read)).toBe(4000);
    now += 4000;
    expect(cache.ask('s1', 1, left, 1050, read)).toBe(0);
    expect(reads.slice(3)).toEqual([{ index: 10, made: false, slot: 105 }]);
    await answer(sheet(1));
    await answer(sheet(1));
    await answer(sheet(1));
    expect(cache.frame('s1', 1, left, 1050, read)).toMatchObject({ sheet: 10, column: 0, row: 0 });
  });

  test('a frame from minutes before stands in only until the place has its own', async () => {
    const cache = new TrickplayCache(() => 0);
    const { reads, read, answer } = server();
    const film = sparse([0, 60], { reachMs: 600_000 }); // 0:00 and 10:00
    cache.frame('s1', 1, film, 900, read);
    await answer(sheet(1));
    expect(cache.frame('s1', 1, film, 900, read)).toMatchObject({ sheet: 6, column: 0, row: 0 });
    expect(cache.exact('s1', 1, film, 900, read)).toBeNull(); // a chapter card shows no other place
    expect(cache.ask('s1', 1, film, 900, read)).toBe(0);
    expect(reads.map(r => [r.index, r.made, r.slot])).toEqual([[6, true, undefined], [9, false, 90]]);
    await answer(sheet(1));
    const made = sparse([0, 60, 90], { revision: 2, reachMs: 600_000 });
    expect(cache.frame('s1', 1, made, 900, read)).toMatchObject({ sheet: 6 }); // while its own is read
    await answer(sheet(2));
    expect(cache.frame('s1', 1, made, 900, read)).toMatchObject({ sheet: 9, column: 0, row: 0 });
  });

  test('a place that never gets one is asked for three times, one beside it still can be', () => {
    let now = 0;
    const cache = new TrickplayCache(() => now);
    const { reads, read } = server();
    for (let round = 0; round < 50; round++) {
      now += 60_000;
      expect(cache.ask('s1', 1, sparse([100], { revision: round }), 1050, read)).toBe(0);
    }
    expect(reads.map(r => r.slot)).toEqual([105, 105, 105]);
    expect(cache.ask('s1', 1, sparse([100], { revision: 50 }), 1060, read)).toBe(0);
    expect(reads.length).toBe(4);
    // Another release begins anew.
    now += 60_000;
    cache.ask('s1', 2, sparse([100]), 1050, read);
    expect(reads.length).toBe(5);
  });

  test('a refusal of the asked sheet is no error', async () => {
    const cache = new TrickplayCache();
    cache.ask('s1', 1, sparse([]), 0, async () => { throw new Error('trickplay_pending'); });
    await settle();
  });
});

describe('adapters', () => {
  const BASE = 'https://media.example/jf';
  const client: V.ClientCapabilities = { device, protocolVersions: [0], containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: ['vtt'], hls: true, mse: false };
  const manifest = { source: { 320: { Width: 320, Height: 136, TileWidth: 10, TileHeight: 10, ThumbnailCount: 60, Interval: 10000 } } };
  const jellyfinRoutes = (trickplay?: unknown) => ({
    'GET /jf/Users/viewer-1/Items/10': { Id: '10', Type: 'Movie', Name: 'Movie', RunTimeTicks: 6_000_000_000, ...(trickplay ? { Trickplay: trickplay } : {}) },
    'POST /jf/Items/10/PlaybackInfo': { PlaySessionId: 'jf-session', MediaSources: [{ Id: 'source', Container: 'mp4', SupportsDirectPlay: true, MediaStreams: [] }] },
  });

  test('Jellyfin offers the item\'s thumbnails on the plan and reads sheets with its own authorization', async () => {
    const seen = routeFetch({ ...jellyfinRoutes(manifest), 'GET /jf/Videos/10/Trickplay/320/0.jpg': () => new Response(jpeg(), { headers: { 'content-type': 'image/jpeg', etag: '"t0"' } }) });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    const plan = await adapter.startPlayback({ titleId: '10', client, idempotencyKey: 'start' });
    expect(plan.trickplay).toEqual({ width: 320, height: 136, intervalMs: 10000, count: 60, cols: 10, rows: 10, coverageUntilMs: 600_000, revision: 0 });
    const sheet = await adapter.trickplaySheet(plan.sessionId, plan.trickplay!, 0);
    expect(sheet).toEqual({ bytes: jpeg(), mimeType: 'image/jpeg', etag: '"t0"' });
    const request = seen.at(-1)!;
    expect(request.url.searchParams.get('MediaSourceId')).toBe('source');
    expect(request.headers.get('Authorization')).toContain('Token="token-1"');
    expect(request.url.search).not.toContain('api_key');
    expect(await adapter.trickplaySheet(plan.sessionId, plan.trickplay!, 1)).toBeNull();
  });

  test('Jellyfin reads an offer that appears once the session streams', async () => {
    let streaming = false;
    routeFetch({ ...jellyfinRoutes(), 'GET /jf/Users/viewer-1/Items/10': () => ({ Id: '10', Type: 'Movie', Name: 'Movie', RunTimeTicks: 6_000_000_000, ...(streaming ? { Trickplay: { 320: { 'item-guid': manifest.source[320] } } } : {}) }) });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    const plan = await adapter.startPlayback({ titleId: '10', client, idempotencyKey: 'start' });
    expect(plan.trickplay).toBeUndefined();
    expect(await adapter.trickplayOffer(plan.sessionId)).toBeNull();
    streaming = true;
    expect(await adapter.trickplayOffer(plan.sessionId)).toMatchObject({ width: 320, count: 60 });
  });

  test('Ether reads a session\'s sheet with bearer and device, revalidating by ETag', async () => {
    let calls = 0;
    const seen = routeFetch({ 'GET /vela/v0/sessions/s%201/trickplay/320/2.jpg': (request: { headers: Headers }) => {
      calls++;
      return request.headers.get('If-None-Match') === '"e2"' ? new Response(null, { status: 304 }) : new Response(jpeg(), { headers: { 'content-type': 'image/jpeg', etag: '"e2"' } });
    } });
    const ether = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web-1');
    expect(await ether.trickplaySheet('s 1', offer, 2)).toEqual({ bytes: jpeg(), mimeType: 'image/jpeg', etag: '"e2"' });
    expect(await ether.trickplaySheet('s 1', offer, 2, '"e2"')).toBe('unchanged');
    expect(seen[0]!.url.pathname).toBe('/vela/v0/sessions/s%201/trickplay/320/2.jpg');
    expect(seen[0]!.headers.get('Authorization')).toBe('Bearer token-1');
    expect(seen[0]!.headers.get('X-Vela-Device-Id')).toBe(device.id);
    expect(seen[0]!.url.search).toBe('');
    await ether.trickplaySheet('s 1', offer, 2, undefined, undefined, true);
    expect(seen.at(-1)!.url.search).toBe('?made=1');
    await ether.trickplaySheet('s 1', offer, 2, undefined, undefined, false, 0);
    expect(seen.at(-1)!.url.search).toBe('?slot=0');
    expect(await ether.trickplaySheet('s 1', offer, 3)).toBeNull();
    expect(await ether.trickplaySheet('s 1', offer, -1)).toBeNull();
    expect(calls).toBe(4);
  });
});

describe('Playback.trickplayFrame', () => {
  function harness(plan: V.PlaybackPlan, adapter: object) {
    const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (p: V.PlaybackPlan) => p }) };
    const box = new StateBox({ playback: { ...initialPlayback, plan, sessionId: plan.sessionId, phase: 'playing' }, auth: { phase: 'signed-in' } } as VelaState);
    return new Playback(box, session as unknown as Session, () => {}, () => {});
  }
  const plan = (extra: Partial<V.PlaybackPlan> = {}) => ({ sessionId: 's1', sourceGeneration: 1, seekGeneration: 1, ...extra } as V.PlaybackPlan);

  test('draws the plan\'s offer once its sheet arrives, and says so', async () => {
    const asked: number[] = [];
    const playback = harness(plan({ trickplay: offer }), { trickplaySheet: async (_s: string, _o: unknown, index: number) => { asked.push(index); return { bytes: jpeg(), mimeType: 'image/jpeg' }; } });
    let heard = 0;
    playback.onTrickplay(() => heard++);
    expect(playback.trickplayFrame('s1', 1100)).toBeNull();
    await settle();
    expect(heard).toBe(1);
    expect(playback.trickplayFrame('s1', 1100)).toMatchObject({ sheet: 1, column: 0, row: 1 });
    expect(playback.trickplayFrame('other', 1100)).toBeNull();
    expect(asked).toEqual([1]);
    expect(playback.ownTrickplay('s1', 0, false)).toEqual({ sheet: 0, frame: null, reading: false });
    expect(playback.ownTrickplay('s1', 0, true)).toEqual({ sheet: 0, frame: null, reading: true });
    await settle();
    expect(playback.ownTrickplay('s1', 0, false)).toMatchObject({ sheet: 0, frame: { column: 0, row: 0 }, reading: false });
    expect(playback.ownTrickplay('other', 0, true)).toBeNull();
    expect(asked).toEqual([1, 0]);
  });

  test('asks for missing frames and hears of a plan that names them', async () => {
    const asked: [number, boolean, number?][] = [];
    const playback = harness(plan({ trickplay: sparse([]) }), { trickplaySheet: async (_s: string, _o: unknown, index: number, _e: unknown, _a: unknown, made: boolean, slot?: number) => { asked.push(slot === undefined ? [index, made] : [index, made, slot]); return { bytes: jpeg(), mimeType: 'image/jpeg' }; } });
    let heard = 0;
    playback.onTrickplay(() => heard++);
    playback.askTrickplay('other', 0);
    playback.askTrickplay('s1', 35);
    await settle();
    expect(asked).toEqual([[0, false, 3]]);
    expect(heard).toBe(0);
    playback['patch']({ plan: plan({ trickplay: sparse([]) }) });
    playback['patch']({ paused: true } as never);
    expect(heard).toBe(0);
    playback['patch']({ plan: plan({ trickplay: sparse([0], { revision: 2 }) }) });
    expect(heard).toBe(1);
    expect(playback.trickplayFrame('s1', 0)).toBeNull();
    await settle();
    expect(playback.trickplayFrame('s1', 0)).toMatchObject({ sheet: 0, column: 0, row: 0 });
    expect(asked).toEqual([[0, false, 3], [0, true]]);
  });

  for (const [what, next] of [
    ['another release', { sourceGeneration: 2, trickplay: offer }], ['another session', { sessionId: 's2', trickplay: offer }], ['no offer any more', {}],
  ] as const) {
    test(`${what}: an open preview hears of it and the old pictures are gone`, async () => {
      const signals: AbortSignal[] = [];
      let reads = 0;
      const playback = harness(plan({ trickplay: offer }), { trickplaySheet: (_s: string, _o: unknown, index: number, _e: unknown, signal: AbortSignal) => {
        reads++;
        signals.push(signal);
        return index ? new Promise(() => {}) : Promise.resolve({ bytes: jpeg(), mimeType: 'image/jpeg' });
      } });
      playback.trickplayFrame('s1', 0);
      await settle();
      playback.trickplayFrame('s1', 1000);
      await settle();
      const shown: unknown[] = [];
      playback.onTrickplay(() => shown.push(playback.trickplayFrame('s1', 0)));
      playback['patch']({ plan: plan(next) });
      expect(shown).toEqual([null]);
      expect(signals[1]!.aborted).toBe(true);
      await settle();
      expect(reads).toBe(what === 'another release' ? 3 : 2);
      // Offered again, the same thumbnails are read again.
      if (what !== 'no offer any more') return;
      playback['patch']({ plan: plan({ trickplay: offer }) });
      expect(shown).toEqual([null, null]);
      await settle();
      expect(reads).toBe(3);
    });
  }

  test('live plans and servers without sheets show none; a late offer is read now and then', async () => {
    expect(harness(plan({ trickplay: offer, channelId: 'c' }), { trickplaySheet: async () => null }).trickplayFrame('s1', 0)).toBeNull();
    let offers = 0;
    const late = harness(plan(), {
      trickplayOffer: async () => { offers++; return offer; },
      trickplaySheet: async () => ({ bytes: jpeg(), mimeType: 'image/jpeg' }),
    });
    let heard = 0;
    late.onTrickplay(() => heard++);
    expect(late.trickplayFrame('s1', 0)).toBeNull();
    await settle();
    expect(offers).toBe(1);
    expect(heard).toBe(1);
    expect(late.trickplayFrame('s1', 0)).toBeNull();
    await settle();
    expect(late.trickplayFrame('s1', 0)).toMatchObject({ sheet: 0, column: 0, row: 0 });
    expect(offers).toBe(1);
    const none = harness(plan(), { startPlayback: async () => null });
    expect(none.trickplayFrame('s1', 0)).toBeNull();
  });
});
