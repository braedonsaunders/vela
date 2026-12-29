// Playlist import follows what the server advertises: its link sources and file formats, a link
// that cannot come from one refused before sending, and every refusal of a link (at once with 400,
// or as a job that failed while reading) reaching the store the same way.
import { describe, expect, test } from 'bun:test';
import { importLinkFromSources, playlistImportSources } from '../src/adapter/capabilities';
import { VelaError } from '../src/adapter/errors';
import { initialMusic, Music } from '../src/store/music';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import type * as V from '../src/wire';

const deezerOnly = { available: true, links: ['deezer'], files: ['m3u', 'csv'], maxTracks: 500 } as const;

describe('playlistImportSources', () => {
  test('reads the advertised links, formats and track limit', () => {
    expect(playlistImportSources({ ...deezerOnly, links: [...deezerOnly.links], files: [...deezerOnly.files] })).toEqual({ links: ['deezer'], files: ['m3u', 'csv'], maxTracks: 500 });
  });

  test('accepts JSON alongside the older formats only when advertised', () => {
    expect(playlistImportSources({ ...lab, files: ['json', 'm3u', 'csv', 'json'] })?.files).toEqual(['m3u', 'csv', 'json']);
    expect(playlistImportSources(lab)?.files).toEqual(['m3u', 'csv']);
  });

  test('offers nothing the server does not list', () => {
    expect(playlistImportSources(undefined)).toBeNull();
    expect(playlistImportSources({ available: false, links: ['deezer'], files: ['m3u'], maxTracks: 500 })).toBeNull();
    const bare = playlistImportSources({ available: true } as V.ServerCapabilities['features']['playlistImport']);
    expect(bare).toEqual({ links: [], files: [], maxTracks: 0 });
    const odd = playlistImportSources({ available: true, links: [' Deezer ', 'deezer', ''], files: ['xspf', 'csv'] as V.PlaylistImportFormat[], maxTracks: -1 });
    expect(odd).toEqual({ links: ['deezer'], files: ['csv'], maxTracks: 0 });
  });
});

describe('importLinkFromSources', () => {
  test('accepts http(s) links whose host names an advertised source', () => {
    expect(importLinkFromSources('https://www.deezer.com/en/album/302127', ['deezer'])).toBe(true);
    expect(importLinkFromSources('  https://link.deezer.com/s/abc  ', ['deezer'])).toBe(true);
    expect(importLinkFromSources('https://open.spotify.com/playlist/37i9dQZF1DX4JAvHpjipBk', ['deezer', 'spotify'])).toBe(true);
  });

  test('rejects links from other hosts, other schemes, and text that is not a link', () => {
    expect(importLinkFromSources('https://open.spotify.com/playlist/37i9dQZF1DX4JAvHpjipBk', ['deezer'])).toBe(false);
    expect(importLinkFromSources('spotify:playlist:37i9dQZF1DX4JAvHpjipBk', ['spotify'])).toBe(false);
    expect(importLinkFromSources('ftp://deezer.com/playlist/1', ['deezer'])).toBe(false);
    expect(importLinkFromSources('my favourite playlist', ['deezer'])).toBe(false);
    expect(importLinkFromSources('https://www.deezer.com/album/1', [])).toBe(false);
  });
});

/** A music store over a server advertising `feature`, whose adapter answers starts with `start`. */
function harness(feature: V.ServerCapabilities['features']['playlistImport'], start: (request: V.PlaylistImportRequest) => Promise<V.PlaylistImportJobRef>, poll?: (id: string) => Promise<V.PlaylistImport>) {
  const calls: string[] = [];
  const adapter = {
    startPlaylistImport: async (request: V.PlaylistImportRequest) => {
      calls.push(`start:${request.url ?? request.file?.format}`);
      return start(request);
    },
    playlistImport: async (id: string) => {
      calls.push(`poll:${id}`);
      if (!poll) throw new Error('no poll');
      return poll(id);
    },
    savePlaylistImport: async () => { throw new Error('unused'); },
  };
  const box = new StateBox({ ownerFeatures: { favoritesAllowed: true, playlistsAvailable: true }, music: initialMusic } as unknown as VelaState);
  let keys = 0;
  const session = {
    features: { playlistImport: feature },
    onReset() {},
    key: () => `key-${++keys}`,
    ready: async () => ({ adapter, images: async () => undefined }),
  } as unknown as Session;
  return { music: new Music(box, session, () => 640), box, calls };
}

const refused = (code: string) => new VelaError({ class: 'request', code, message: code.replace(/_/g, ' '), retry: { allowed: false } }, 400);
const failedJob = (id: string, error: string): V.PlaylistImport => ({ id, state: 'failed', name: '', total: 0, done: 0, matched: [], unmatched: [], error });
const lab = { available: true, links: ['deezer'], files: ['m3u', 'csv'] as V.PlaylistImportFormat[], maxTracks: 500 };

describe('startPlaylistImport refusals', () => {
  test('a link no advertised source can serve is refused without a server round trip', async () => {
    const { music, box, calls } = harness(lab, async () => ({ id: 'never' }));
    expect(await music.startPlaylistImport('10', { url: 'https://open.spotify.com/playlist/37i9dQZF1DX4JAvHpjipBk' })).toBeNull();
    expect(calls).toEqual([]);
    const state = box.get().music.playlistImport;
    expect(state).toMatchObject({ load: 'failed', code: 'unsupported_link', value: null });
  });

  test('a format the server does not list is refused without a round trip', async () => {
    const { music, box, calls } = harness({ ...lab, files: ['csv'] }, async () => ({ id: 'never' }));
    await music.startPlaylistImport('10', { file: { name: 'Music.json', format: 'json', text: '{}' } });
    expect(calls).toEqual([]);
    expect(box.get().music.playlistImport).toMatchObject({ load: 'failed', code: 'unsupported_file' });
  });

  test('a 400 unsupported_link and a job that fails with unsupported_link leave the same state', async () => {
    const link = 'https://www.deezer.com/en/artist/27';
    const immediate = harness(lab, async () => { throw refused('unsupported_link'); });
    await immediate.music.startPlaylistImport('10', { url: link });
    const later = harness(lab, async () => ({ id: 'job-1' }), async id => failedJob(id, 'unsupported_link'));
    await later.music.startPlaylistImport('10', { url: link });

    expect(immediate.calls).toEqual([`start:${link}`]);
    expect(later.calls).toEqual([`start:${link}`, 'poll:job-1']);
    const a = immediate.box.get().music.playlistImport;
    const b = later.box.get().music.playlistImport;
    expect(a).toMatchObject({ load: 'failed', code: 'unsupported_link' });
    expect(b).toEqual(a);
    // The failed job does not stand in for results: the form comes back to try another link.
    expect(b.value).toBeFalsy();
  });

  test('a 400 unsupported_file keeps its code', async () => {
    const { music, box } = harness(lab, async () => { throw refused('unsupported_file'); });
    await music.startPlaylistImport('10', { file: { name: 'x.m3u', format: 'm3u', text: 'not a playlist' } });
    expect(box.get().music.playlistImport).toMatchObject({ load: 'failed', code: 'unsupported_file' });
  });

  test('a job that fails for another reason carries that reason, not a link refusal', async () => {
    const { music, box } = harness(lab, async () => ({ id: 'job-2' }), async id => failedJob(id, 'unavailable'));
    await music.startPlaylistImport('10', { url: 'https://www.deezer.com/playlist/908622995' });
    expect(box.get().music.playlistImport).toMatchObject({ load: 'failed', code: 'unavailable' });
  });
});

const picked = (name: string, text: string) => ({ name, size: 0, readText: async () => text });

test('the file limit counts UTF-8 bytes per file before POST', async () => {
  const { music, calls, box } = harness(lab, async () => ({ id: 'never' }));
  const text = 'é'.repeat(2 * 1024 * 1024 + 1);
  await music.importPlaylistFiles('music', [picked('Unicode.CSV', text)]);
  expect(calls).toEqual([]);
  expect(box.get().music.importBatch?.results[0]?.result).toMatchObject({ load: 'failed', code: 'file_too_large' });
});

test('serial file jobs preserve original filenames, applied 0, alternate albums and earlier results after a failure', async () => {
  const requests: V.PlaylistImportRequest[] = [];
  const firstMatching = Promise.withResolvers<void>();
  const miss: V.PlaylistImportUnmatched = {
    index: 1, source: { title: 'Unmapped Path', artist: 'Mock Meadow' }, reason: 'not_found',
  };
  const match: V.PlaylistImportMatch = {
    index: 0,
    by: 'another_album',
    source: { title: 'Lanterns', artist: 'Mock Meadow', album: 'Clouds' },
    matchedAlbum: 'Windows',
    title: { id: 'lanterns', kind: 'episode', name: 'Lanterns', summary: '', genres: [], artwork: [] },
  };
  const feature: V.ServerCapabilities['features']['playlistImport'] = { ...lab, files: ['json', 'csv'] };
  let firstPoll = true;
  const { music, calls, box } = harness(feature, async request => {
    requests.push(request);
    return { id: String(requests.length) };
  }, async id => {
    if (id === '1' && firstPoll) {
      firstPoll = false;
      firstMatching.resolve();
      return { id, state: 'matching', name: 'First', total: 2, done: 1, applied: 0, matched: [match], unmatched: [] };
    }
    if (id === '1') return {
      id, state: 'done', name: 'First', total: 2, done: 2, applied: 0, matched: [match], unmatched: [miss],
    };
    if (id === '2') return { ...failedJob(id, 'import_failed'), total: 100, done: 50, applied: 9 };
    return { id, state: 'done', name: 'Third', total: 1, done: 1, matched: [], unmatched: [miss] };
  });

  const files = [picked('Your Library.JSON', '{}\n'), picked('L’été.json', '{}'), picked('Review.csv', 'Track,Artist')];
  const run = music.importPlaylistFiles('selected-library', files);
  await firstMatching.promise;
  expect(requests).toHaveLength(1);
  await music.importPlaylistFiles('selected-library', [picked('Concurrent.json', '{}')]);
  expect(requests).toHaveLength(1);
  await run;

  expect(calls).toEqual(['start:json', 'poll:1', 'poll:1', 'start:json', 'poll:2', 'start:csv', 'poll:3']);
  expect(requests.map(({ library, file }) => ({ library, file }))).toEqual([
    { library: 'selected-library', file: { name: 'Your Library.JSON', format: 'json', text: '{}\n' } },
    { library: 'selected-library', file: { name: 'L’été.json', format: 'json', text: '{}' } },
    { library: 'selected-library', file: { name: 'Review.csv', format: 'csv', text: 'Track,Artist' } },
  ]);
  const batch = box.get().music.importBatch!;
  expect(batch.running).toBe(false);
  expect(batch.results).toMatchObject([
    { name: 'Your Library.JSON', result: { load: 'ready', value: {
      applied: 0, matched: [{ by: 'another_album', source: match.source, matchedAlbum: 'Windows' }], unmatched: [miss],
    } } },
    { name: 'L’été.json', result: { load: 'failed', value: { state: 'failed', done: 50, applied: 9 } } },
    { name: 'Review.csv', result: { load: 'ready', value: { state: 'done' } } },
  ]);
  expect(batch.results[2]?.result.value?.applied).toBeUndefined();
});
