import { afterEach, describe, expect, test } from 'bun:test';
import { JellyfinAdapter } from '../src/adapter/jellyfin';
import { VelaError } from '../src/adapter/errors';
import { FakeCredentials, restoreFetch, routeFetch, tokens, type Seen } from './helpers';
import type * as V from '../src/wire';
import { withoutHiddenLibraries } from '../src/library-order';

afterEach(restoreFetch);

const BASE = 'https://media.example/jf';
const movie = {
  Id: 'm1', Name: 'Heat', Type: 'Movie', Overview: 'LA crime.', ProductionYear: 1995, Genres: ['Crime'], RunTimeTicks: 102_000_000_000,
  OfficialRating: 'R', CommunityRating: 8.3, CriticRating: 88, ImageTags: { Primary: 'p1', Logo: 'l1' }, BackdropImageTags: ['b1'],
  UserData: { PlaybackPositionTicks: 600_000_000, Played: false, IsFavorite: true },
};
const episode = { Id: 'e1', Name: 'Pilot', Type: 'Episode', SeriesId: 's1', SeasonId: 'se1', ParentIndexNumber: 1, IndexNumber: 2 };

describe('JellyfinAdapter addresses', () => {
  test('refuses credentials, queries and fragments in the server address', () => {
    for (const bad of ['https://u:p@media.example', 'https://media.example/?x=1', 'https://media.example/#a', 'file:///etc']) {
      expect(() => new JellyfinAdapter(bad, new FakeCredentials())).toThrow('Invalid server address');
    }
  });

  test('media URLs stay inside the bound base path and lose persistent credentials', () => {
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    expect(adapter.mediaURL('/jf/Videos/1/stream?api_key=secret&Static=true&X-Emby-Token=t')).toBe('https://media.example/jf/Videos/1/stream?Static=true');
    expect(() => adapter.mediaURL('https://elsewhere.example/jf/Videos/1')).toThrow('Media outside bound server');
    expect(adapter.mediaURL('/Videos/1/stream')).toBe('https://media.example/jf/Videos/1/stream');
    expect(adapter.mediaURL('Videos/1/stream')).toBe('https://media.example/jf/Videos/1/stream');
    expect(adapter.mediaURL('https://media.example/jf/Videos/1/stream')).toBe('https://media.example/jf/Videos/1/stream');
    for (const path of ['https://media.example/Videos/1', '//elsewhere.example/jf/Videos/1', '//media.example/Videos/1', '/jf/../Videos/1', '/../Videos/1']) {
      expect(() => adapter.mediaURL(path)).toThrow('Media outside bound server');
    }
  });

  test('native playback URLs carry the token only as a query the host strips again', async () => {
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials(tokens('abc')));
    expect(await adapter.nativePlaybackURL('/jf/Videos/1/stream')).toBe('https://media.example/jf/Videos/1/stream?api_key=abc&ApiKey=abc');
    expect(await adapter.mediaHeaders()).toEqual({ Authorization: 'MediaBrowser Token="abc"' });
  });
});

describe('JellyfinAdapter requests', () => {
  test('filmography is scoped to person and library', async () => {
    const seen = routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [movie], TotalRecordCount: 2 } });
    const result = await new JellyfinAdapter(BASE, new FakeCredentials()).personTitles('p1', 'l1');
    expect(seen[0]!.url.searchParams.get('PersonIds')).toBe('p1');
    expect(seen[0]!.url.searchParams.get('ParentId')).toBe('l1');
    expect(result).toMatchObject({ items: [{ id: 'm1' }], nextCursor: '1' });
  });
  test('library recommendations and latest are scoped to the chosen library', async () => {
    const seen = routeFetch({
      'GET /jf/Users/viewer-1/Items': { Items: [movie] },
      'GET /jf/Movies/Recommendations': [{ CategoryId: 'c1', BaselineItemName: 'Crime', Items: [movie] }],
    });
    const rows = await new JellyfinAdapter(BASE, new FakeCredentials()).libraryRows('l1', 'movies');
    expect(rows.map(row => [row.name, row.purpose, row.items[0]?.id])).toEqual([
      ['Recently Added', 'recentlyAdded', 'm1'], ['Crime', 'recommendation', 'm1'],
    ]);
    expect(seen.filter(call => !call.url.pathname.endsWith('/Users/Me')).map(call => call.url.searchParams.get('ParentId'))).toEqual(['l1', 'l1']);
  });

  test('show recommendations use library-scoped next up and latest', async () => {
    const seen = routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [episode] }, 'GET /jf/Shows/NextUp': { Items: [episode] } });
    const rows = await new JellyfinAdapter(BASE, new FakeCredentials()).libraryRows('l2', 'shows');
    expect(rows.map(row => row.purpose)).toEqual(['nextUp', 'recentlyAdded']);
    expect(seen.filter(call => !call.url.pathname.endsWith('/Users/Me')).map(call => call.url.searchParams.get('ParentId'))).toEqual(['l2', 'l2']);
  });

  test('collections and genres use the selected library as parent', async () => {
    const seen = routeFetch({
      'GET /jf/Users/viewer-1/Items': { Items: [{ Id: 'set', Name: 'Noir', Type: 'BoxSet' }], TotalRecordCount: 1 },
      'GET /jf/Genres': { Items: [{ Id: 'g', Name: 'Crime' }] },
    });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    expect((await adapter.libraryCollections('l1')).items[0]).toMatchObject({ kind: 'collection', targetId: 'set' });
    expect(await adapter.libraryGenres('l1')).toEqual([{ id: 'Crime', label: 'Crime' }]);
    expect(seen.every(call => call.url.searchParams.get('ParentId') === 'l1')).toBe(true);
  });
  test('signs in by name without a token and maps the user', async () => {
    const seen = routeFetch({ 'POST /jf/Users/AuthenticateByName': { AccessToken: 'tok', User: { Id: 'u1', Name: 'Ana', PrimaryImageTag: 'av' } } });
    const credentials = new FakeCredentials(null);
    const result = await new JellyfinAdapter(BASE, credentials).signInWithPassword({ username: 'ana', password: '', device: credentials.device, idempotencyKey: 'k' });
    expect(result).toMatchObject({ accessToken: 'tok', refreshToken: 'tok', expiresAt: '9999-12-31T23:59:59Z', viewer: { id: 'u1', name: 'Ana', policyRevision: 'jellyfin' } });
    expect(result.viewer.avatar?.sizes[0]?.url).toBe('https://media.example/jf/Items/u1/Images/Primary?tag=av');
    expect(seen[0]!.body).toEqual({ Username: 'ana', Pw: '' });
    const authorization = seen[0]!.headers.get('authorization')!;
    expect(authorization).toContain('Client="Vela"');
    expect(authorization).toContain('DeviceId="device-test"');
    expect(authorization).not.toContain('Token=');
    expect(seen[0]!.headers.has('x-emby-token')).toBe(false);
  });

  test('search maps catalogue items to titles and drops unsupported kinds', async () => {
    const seen = routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [movie, episode, { Id: 'f', Name: 'Folder', Type: 'Folder' }], TotalRecordCount: 10 } });
    const result = await new JellyfinAdapter(BASE, new FakeCredentials()).search({ query: 'heat', generation: 3, idempotencyKey: 'k', limit: 3 });
    expect(seen[0]!.url.searchParams.get('SearchTerm')).toBe('heat');
    expect(seen[0]!.url.searchParams.get('Limit')).toBe('3');
    expect(seen[0]!.headers.get('x-emby-token')).toBe('token-1');
    expect(result).toMatchObject({ query: 'heat', generation: 3, continuation: 'more', nextCursor: '3' });
    expect(result.items.map(t => t.id)).toEqual(['m1', 'e1']);
    const heat = result.items[0]!;
    expect(heat).toMatchObject({
      kind: 'movie', name: 'Heat', summary: 'LA crime.', year: 1995, genres: ['Crime'], durationSeconds: 10200, rating: 'R',
      ratings: [{ source: 'Community', kind: 'audience', value: 8.3, scale: 10 }, { source: 'Critic', kind: 'critic', value: 88, scale: 100 }],
      watch: { positionSeconds: 60, played: false, favorite: true, watchlisted: false },
    });
    expect(heat.artwork.map(a => [a.kind, a.sizes[0]!.url])).toEqual([
      ['poster', 'https://media.example/jf/Items/m1/Images/Primary?tag=p1'],
      ['logo', 'https://media.example/jf/Items/m1/Images/Logo?tag=l1'],
      ['backdrop', 'https://media.example/jf/Items/m1/Images/Backdrop/0?tag=b1'],
    ]);
    expect(result.items[1]).toMatchObject({ kind: 'episode', showId: 's1', seasonId: 'se1', seasonNumber: 1, episodeNumber: 2, summary: '', genres: [] });
  });

  test('detail summarises the played source and preserves its preferred audio and subtitle count', async () => {
    routeFetch({
      'GET /jf/Users/viewer-1/Items/m1': { ...movie, People: [{ Id: 'person-1', Name: 'Mara Vale', Type: 'Actor', Role: 'Commander' }], MediaSources: [{ Id: 'main', DefaultAudioStreamIndex: 2, MediaStreams: [
        { Index: 0, Type: 'Video', Width: 3840, Height: 2160, ColorTransfer: 'smpte2084', DvProfile: 8 },
        { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2, IsDefault: true },
        { Index: 2, Type: 'Audio', Codec: 'truehd', Channels: 8 },
        { Index: 3, Type: 'Subtitle' }, { Index: 4, Type: 'Subtitle' },
      ] }, { Id: 'alternate', MediaStreams: [{ Index: 0, Type: 'Subtitle' }] }] },
    });
    const result = await new JellyfinAdapter(BASE, new FakeCredentials()).detail('m1');
    expect(result.cast[0]).toMatchObject({ id: 'person-1', name: 'Mara Vale', role: 'Commander' });
    expect(result.mediaSummary).toMatchObject({
      video: [{ width: 3840, height: 2160, dolbyVisionProfile: 8 }],
      audio: [{ codec: 'aac' }, { codec: 'truehd', channels: 8, default: true }], subtitleCount: 2,
    });
    expect(result.mediaSummary!.audio[0]!.default).toBeUndefined();
  });

  test('continuation follows the record count', async () => {
    routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [movie], TotalRecordCount: 4 } });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    expect(await adapter.search({ query: 'h', generation: 1, idempotencyKey: 'k', cursor: '3', limit: 1 })).toMatchObject({ continuation: 'exhausted' });
    routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [movie] } });
    expect((await adapter.search({ query: 'h', generation: 1, idempotencyKey: 'k' })).continuation).toBe('unknown');
  });

  test.each(['-1', 'x', '1.5'])('refuses cursor %p before asking the server', async cursor => {
    const seen = routeFetch({});
    await expect(new JellyfinAdapter(BASE, new FakeCredentials()).search({ query: 'h', generation: 1, idempotencyKey: 'k', cursor })).rejects.toThrow('Invalid page');
    expect(seen).toHaveLength(0);
  });

  test('libraries map collection types and page locally', async () => {
    routeFetch({ 'GET /jf/Users/viewer-1/Views': { Items: [
      { Id: 'l1', Name: 'Films', CollectionType: 'movies' }, { Id: 'l2', Name: 'TV', CollectionType: 'tvshows' },
      { Id: 'l3', Name: 'Live', CollectionType: 'livetv' }, { Id: 'l4', Name: 'Other' },
    ] } });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    const first = await adapter.libraries({ limit: 3 });
    expect(first.items.map(l => [l.id, l.kind])).toEqual([['l1', 'movies'], ['l2', 'shows'], ['l3', 'live']]);
    expect(first).toMatchObject({ continuation: 'more', nextCursor: '3' });
    expect(first.items[0]!.browse.sorts.map(s => s.id)).toEqual(['title', 'added', 'released', 'year', 'rating', 'duration']);
    const rest = await adapter.libraries({ cursor: '3', limit: 3 });
    expect(rest.items.map(l => [l.id, l.kind])).toEqual([['l4', 'mixed']]);
    expect(rest.continuation).toBe('exhausted');
  });

  test('a rejected token ends the session', async () => {
    routeFetch({ 'GET /jf/Users/viewer-1/Views': new Response('', { status: 401 }) });
    const credentials = new FakeCredentials();
    let rejected = 0;
    const error = await new JellyfinAdapter(BASE, credentials, () => rejected++).libraries({}).catch(e => e);
    expect(error).toBeInstanceOf(VelaError);
    expect(error.status).toBe(401);
    expect(error.detail.class).toBe('auth');
    expect(credentials.current).toBeNull();
    expect(rejected).toBe(1);
  });

  test('other failures keep the session and classify the status', async () => {
    const credentials = new FakeCredentials();
    for (const [status, kind] of [[404, 'not-found'], [403, 'policy'], [500, 'request']] as const) {
      routeFetch({ 'GET /jf/Users/viewer-1/Views': new Response('', { status }) });
      const error = await new JellyfinAdapter(BASE, credentials).libraries({}).catch(e => e);
      expect(error.detail.class).toBe(kind);
    }
    expect(credentials.current).not.toBeNull();
  });

  test('signed-out catalogue reads fail without a request', async () => {
    const seen = routeFetch({});
    await expect(new JellyfinAdapter(BASE, new FakeCredentials(null)).libraries({})).rejects.toThrow('Sign in required');
    expect(seen).toHaveLength(0);
  });

  test('describe reports live TV only with a visible tuner or channels', async () => {
    const info = { Id: 'srv', ServerName: 'Home', Version: '10.9' };
    routeFetch({
      'GET /jf/System/Info/Public': info,
      'GET /jf/QuickConnect/Enabled': true,
      'GET /jf/LiveTv/Info': { IsEnabled: true, Services: [{ IsVisible: true, Tuners: ['t'] }] },
    });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    const described = await adapter.describe();
    expect(described.server).toEqual({ id: 'srv', name: 'Home', version: '10.9' });
    expect(described.features.liveTV).toEqual({ available: true });
    expect(described.features.quickConnect).toEqual({ available: true });

    routeFetch({
      'GET /jf/System/Info/Public': info,
      'GET /jf/QuickConnect/Enabled': false,
      'GET /jf/LiveTv/Info': { IsEnabled: true, Services: [] },
      'GET /jf/LiveTv/Channels': { Items: [] },
    });
    const none = await adapter.describe();
    expect(none.features.liveTV?.available).toBe(false);
    expect(none.features.quickConnect?.available).toBe(false);
  });

  test('guide maps programmes and drops entries without times or a channel', async () => {
    const seen = routeFetch({ 'GET /jf/LiveTv/Programs': { Items: [
      { Id: 'p1', Name: 'News', ChannelId: 'c1', StartDate: '2026-03-10T12:00:00Z', EndDate: '2026-03-10T13:00:00Z', EpisodeTitle: 'Noon', Genres: ['News'], OfficialRating: 'TV-G' },
      { Id: 'p2', Name: 'No end', ChannelId: 'c1', StartDate: '2026-03-10T12:00:00Z' },
      { Id: 'p3', Name: 'No channel', StartDate: '2026-03-10T12:00:00Z', EndDate: '2026-03-10T13:00:00Z' },
    ], TotalRecordCount: 3 } });
    const result = await new JellyfinAdapter(BASE, new FakeCredentials()).guide({ from: '2026-03-10T00:00:00Z', until: '2026-03-11T00:00:00Z', channelIds: ['c1', 'c2'] });
    expect(seen[0]!.url.searchParams.get('ChannelIds')).toBe('c1,c2');
    expect(seen[0]!.url.searchParams.get('MinEndDate')).toBe('2026-03-10T00:00:00Z');
    expect(result.items).toEqual([{ id: 'p1', channelId: 'c1', name: 'News', summary: '', start: '2026-03-10T12:00:00Z', end: '2026-03-10T13:00:00Z',
      episodeTitle: 'Noon', seasonNumber: undefined, episodeNumber: undefined, artwork: [], rating: 'TV-G', genres: ['News'] }]);
    expect(result.continuation).toBe('exhausted');
  });

  test('channels use the channel number and channel artwork', async () => {
    routeFetch({ 'GET /jf/LiveTv/Channels': { Items: [{ Id: 'c1', Name: 'One', ChannelNumber: '4.1', ImageTags: { Primary: 'x' }, UserData: { IsFavorite: true } }], TotalRecordCount: 1 } });
    const page = await new JellyfinAdapter(BASE, new FakeCredentials()).channels();
    expect(page.items[0]).toMatchObject({ id: 'c1', number: '4.1', name: 'One', kind: 'tv', favorite: true });
    expect(page.items[0]!.artwork.map(a => a.kind)).toEqual(['channel']);
  });
});

test('Jellyfin and Emby use episode primaries as stills and season primaries as posters', async () => {
  routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [
    { ...episode, SeriesName: 'Severance', SeriesPrimaryImageTag: 'series-p', ImageTags: { Primary: 'still' } },
    { Id: 'se1', Name: 'Season 1', Type: 'Season', SeriesId: 's1', SeriesName: 'Severance', SeriesPrimaryImageTag: 'series-p', IndexNumber: 1, ImageTags: { Primary: 'season-p' } },
    { ...episode, Id: 'e2', ImageTags: { Primary: 'still-only' } },
  ], TotalRecordCount: 3 } });
  const { items } = await new JellyfinAdapter(BASE, new FakeCredentials()).search({ query: 'show', generation: 1, idempotencyKey: 'art' });
  expect(items[0]).toMatchObject({ showName: 'Severance', seasonNumber: 1, episodeNumber: 2 });
  expect(items[0]!.artwork.map(a => [a.kind, a.sizes[0]!.url])).toEqual([
    ['poster', `${BASE}/Items/s1/Images/Primary?tag=series-p`], ['still', `${BASE}/Items/e1/Images/Primary?tag=still`],
  ]);
  expect(items[1]).toMatchObject({ showName: 'Severance', seasonNumber: 1, episodeNumber: undefined });
  expect(items[1]!.artwork[0]!.sizes[0]!.url).toBe(`${BASE}/Items/se1/Images/Primary?tag=season-p`);
  expect(items[2]!.artwork.map(a => a.kind)).toEqual(['still']);
});

test('Jellyfin and Emby search use Items sorting, direction and kind before paging', async () => {
  const seen = routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [], TotalRecordCount: 0 } });
  await new JellyfinAdapter(BASE, new FakeCredentials()).search({ query: 'heat', generation: 1, idempotencyKey: 'sort', sort: 'rating', direction: 'desc', kind: 'show', cursor: '40' });
  const q = seen[0]!.url.searchParams;
  expect(q.get('SortBy')).toBe('CommunityRating');
  expect(q.get('SortOrder')).toBe('Descending');
  expect(q.get('IncludeItemTypes')).toBe('Series');
  expect(q.get('StartIndex')).toBe('40');
});


test('Jellyfin/Emby search restricts Items to the selected library', async () => {
  const seen = routeFetch({ 'GET /jf/Users/viewer-1/Items': { Items: [movie] } });
  await new JellyfinAdapter(BASE, new FakeCredentials()).search({ query: 'heat', generation: 1, idempotencyKey: 'library', library: 'movies', kind: 'movie' });
  expect(seen[0]!.url.searchParams.get('ParentId')).toBe('movies');
  expect(seen[0]!.url.searchParams.get('SearchTerm')).toBe('heat');
});

test('latest and resume rows use pageable queries and forward scoped cursors', async () => {
  const seen = routeFetch({
    'GET /jf/Users/viewer-1/Items': { Items: [movie], TotalRecordCount: 100 },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [episode], TotalRecordCount: 100 },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  expect(await adapter.row('library:l1:latest', '20', 30)).toMatchObject({ continuation: 'more', nextCursor: '21' });
  expect(await adapter.row('resume', '40', 30)).toMatchObject({ continuation: 'more', nextCursor: '41' });
  // The resume row also asks for the libraries of its titles (not answered here).
  const reads = seen.filter(call => !call.url.pathname.endsWith('/Views'));
  expect(reads[0]!.url.searchParams.get('ParentId')).toBe('l1');
  expect(reads[0]!.url.searchParams.get('SortBy')).toBe('DateCreated');
  expect(reads.map(call => call.url.searchParams.get('StartIndex'))).toEqual(['20', '40']);
  expect(reads.every(call => call.url.searchParams.get('Limit') === '30')).toBe(true);
});

test('a library\'s own row names that library on its titles; a server-wide row names none when the libraries cannot be read', async () => {
  routeFetch({
    'GET /jf/Users/viewer-1/Items': { Items: [movie], TotalRecordCount: 1 },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [episode], TotalRecordCount: 1 },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const libraryOf = (row: V.Row) => row.items.map(item => item.kind === 'title' ? item.title.libraryId : 'not a title');
  expect(libraryOf(await adapter.row('library:l1:latest'))).toEqual(['l1']);
  expect(libraryOf(await adapter.row('latest'))).toEqual([undefined]);
  expect(libraryOf(await adapter.row('resume'))).toEqual([undefined]);
});

/** Items/{id}/Ancestors with a user, as Jellyfin answers it: an episode's season, series, library
 * (CollectionFolder, the view's id) and user root; a movie's folder, library and user root. */
const ancestors = (library: string, episode = false) => [
  ...(episode ? [{ Id: 'se1', Name: 'Season 1', Type: 'Season' }, { Id: 's1', Name: 'Severance', Type: 'Series' }] : [{ Id: 'folder', Name: 'Heat (1995)', Type: 'Folder' }]),
  { Id: library, Name: library, Type: 'CollectionFolder', CollectionType: library === 'shows' ? 'tvshows' : 'movies' },
  { Id: 'root', Name: 'Media Folders', Type: 'UserRootFolder' },
];

test('a mixed-library Home names the library of each server-wide title from its ancestors, once per movie or series', async () => {
  const art = { ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'] };
  const hiddenEpisode = { ...episode, ...art, UserData: { PlaybackPositionTicks: 600_000_000 } };
  const visibleMovie = { ...movie, ...art };
  const seen = routeFetch({
    'GET /jf/System/Info/Public': { Id: 'jellyfin', ServerName: 'Jellyfin', Version: '1' }, 'GET /jf/QuickConnect/Enabled': false, 'GET /jf/LiveTv/Info': {},
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }, { Id: 'shows', Name: 'Shows', CollectionType: 'tvshows' }, { Id: 'music', Name: 'Music', CollectionType: 'music' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [hiddenEpisode, visibleMovie], TotalRecordCount: 2 },
    'GET /jf/Shows/NextUp': { Items: [], TotalRecordCount: 0 },
    // As on Jellyfin 10.9+: a read by Ids answers every id, whatever ParentId says.
    'GET /jf/Users/viewer-1/Items': (r: { url: URL }) => {
      const ids = r.url.searchParams.get('Ids');
      if (!ids) return { Items: [visibleMovie], TotalRecordCount: 1 };
      return { Items: ids.split(',').map(Id => ({ Id, Name: Id })) };
    },
    'GET /jf/Items/s1/Ancestors': ancestors('shows'),
    'GET /jf/Items/m1/Ancestors': ancestors('movies'),
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const home = await adapter.home();
  const titles = (row: V.Row) => row.items.flatMap(item => item.kind === 'title' ? [`${item.title.id}@${item.title.libraryId}`] : []);
  expect(home.heroes!.map(hero => `${hero.title.id}@${hero.title.libraryId}`)).toEqual(['e1@shows', 'm1@movies']);
  expect((home.rows as V.Row[]).map(titles)).toEqual([['e1@shows', 'm1@movies'], [], ['m1@movies']]);
  // With Shows hidden, the resume episode leaves the heroes and the visible title stays.
  expect(withoutHiddenLibraries(home.heroes!.map(hero => hero.title), ['shows']).map(title => title.id)).toEqual(['m1']);
  // The episode is looked up through its series; one read of the libraries, one per movie or series; none the next time.
  const lookups = () => seen.filter(call => call.url.pathname.endsWith('/Views') || call.url.pathname.endsWith('/Ancestors'));
  expect(lookups().map(call => call.url.pathname.replace('/jf/', ''))).toEqual(['Users/viewer-1/Views', 'Items/s1/Ancestors', 'Items/m1/Ancestors']);
  expect(lookups()[1]!.url.searchParams.get('UserId')).toBe('viewer-1');
  // The next read reads the libraries again (they may have changed) and looks nothing up.
  await adapter.home();
  expect(lookups().slice(3).map(call => call.url.pathname.replace('/jf/', ''))).toEqual(['Users/viewer-1/Views']);
});

test('overlapping reads share the four lookups in flight and join a lookup already running', async () => {
  let open = 0, most = 0, release = () => {};
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const asked: string[] = [];
  const routes: Record<string, unknown> = {
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'].map(Id => ({ ...movie, Id })), TotalRecordCount: 6 },
    'GET /jf/Shows/NextUp': { Items: ['a0', 'b1', 'b2', 'b3', 'b4', 'b5'].map(Id => ({ ...movie, Id })), TotalRecordCount: 6 },
  };
  for (const id of ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'b3', 'b4', 'b5']) routes[`GET /jf/Items/${id}/Ancestors`] = async () => {
    asked.push(id);
    open++; most = Math.max(most, open);
    try { await stalled; return ancestors('movies'); } finally { open--; }
  };
  routeFetch(routes as never);
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 50;
  // Home's read gives up waiting after the deadline; a See all read starts while its lookups still run.
  await adapter.row('resume', undefined, 6);
  const second = adapter.row('nextup', undefined, 6);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(most).toBeLessThanOrEqual(4);
  release();
  const named = await second;
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(most).toBeLessThanOrEqual(4);
  // a0 was looked up once, for both reads.
  expect(asked.filter(id => id === 'a0')).toHaveLength(1);
  expect(asked).toHaveLength(11);
  expect(named.items.map(item => item.kind === 'title' ? item.title.libraryId : '')[0]).toBe('movies');
});

test('the library lookup is bounded and keeps every answer it has when one fails or stalls', async () => {
  const views = ['v1', 'v2', 'v3', 'v4', 'v5'];
  // 'grouped' answers with no library the views list names (a merged view), so it stays unnamed for good.
  const ids = ['grouped', ...Array.from({ length: 60 }, (_, n) => `m${n}`)];
  const libraryOfId = (id: string) => id === 'grouped' ? undefined : `v${(Number(id.slice(1)) % 5) + 1}`;
  let open = 0, most = 0, release = () => {};
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const asked: string[] = [];
  const routes: Record<string, unknown> = {
    'GET /jf/Users/viewer-1/Views': { Items: views.map(Id => ({ Id, Name: Id, CollectionType: 'movies' })) },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: ids.map(Id => ({ ...movie, Id })), TotalRecordCount: ids.length },
  };
  for (const id of ids) routes[`GET /jf/Items/${id}/Ancestors`] = async () => {
    asked.push(id);
    open++; most = Math.max(most, open);
    try {
      if (id === 'm8') await stalled;
      await new Promise(resolve => setTimeout(resolve, 1));
      if (id === 'm7') return new Response('forbidden', { status: 403 });
      return id === 'grouped' ? ancestors('merged-view') : ancestors(libraryOfId(id)!);
    } finally { open--; }
  };
  routeFetch(routes as never);
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 200;
  const started = Date.now();
  const row = await adapter.row('resume', undefined, ids.length);
  // Home does not wait past the deadline for the lookup that stalls, and starts at most 40 new lookups, 4 at a time.
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(asked).toEqual(ids.slice(0, 40));
  expect(most).toBeLessThanOrEqual(4);
  const named = (value: V.Row) => Object.fromEntries(value.items.flatMap(item => item.kind === 'title' ? [[item.title.id, item.title.libraryId]] : []));
  const first = named(row);
  // The answers that came are kept although one lookup failed and one stalled; the rest stay unnamed (shown).
  for (const id of ids.slice(1, 40)) expect(first[id]).toBe(id === 'm7' || id === 'm8' ? undefined : libraryOfId(id));
  for (const id of ['grouped', ...ids.slice(40)]) expect(first[id]).toBeUndefined();
  // The next read asks only about what is still unknown: the failed one, the stalled one if it has not answered, and those not yet asked.
  release();
  await new Promise(resolve => setTimeout(resolve, 10));
  asked.length = 0;
  const next = named(await adapter.row('resume', undefined, ids.length));
  expect(asked).toEqual(['m7', ...ids.slice(40)]);
  expect(next.m8).toBe(libraryOfId('m8'));
  expect(next.m45).toBe(libraryOfId('m45'));
  expect(next.grouped).toBeUndefined();
});

test('an ancestor library is matched to a view by its id in any case or dash form, never by its name', async () => {
  const views = [
    { Id: 'f00dcafe00000000000000000000000a', Name: 'Movies', CollectionType: 'movies' },
    { Id: 'v-shows', Name: 'Shows', CollectionType: 'tvshows' },
    { Id: 'v-films', Name: 'Films', CollectionType: 'movies' },
    { Id: 'v-films-4k', Name: 'Films', CollectionType: 'movies' },
    { Id: 'v-kids', Name: 'Kids', CollectionType: 'movies' },
  ];
  const folder = (Id: string, Name: string, CollectionType: string) => ({ Id, Name, Type: 'CollectionFolder', CollectionType });
  routeFetch({
    'GET /jf/Users/viewer-1/Views': { Items: views },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: ['cased', 'films', 'kids'].map(Id => ({ ...movie, Id })).concat([{ ...episode } as never]), TotalRecordCount: 4 },
    // The view's id, upper case and with dashes.
    'GET /jf/Items/cased/Ancestors': [folder('F00DCAFE-0000-0000-0000-00000000000A', 'Movies', 'movies'), { Id: 'root', Name: 'Media Folders', Type: 'UserRootFolder' }],
    // A library folder under an id the views do not list (a folder inside a grouped view, say): its
    // name may be another view's, so it names none, nor is the title's ParentId asked.
    'GET /jf/Items/s1/Ancestors': [{ Id: 's1', Name: 'Severance', Type: 'Series' }, folder('physical-shows', 'Shows', 'tvshows')],
    'GET /jf/Items/films/Ancestors': [folder('physical-films', 'Films', 'movies')],
    'GET /jf/Items/kids/Ancestors': [folder('physical-kids', 'Kids', '')],
    'GET /jf/Users/viewer-1/Items/s1': { Id: 's1', Name: 'Severance', Type: 'Series', ParentId: 'v-shows' },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const row = await adapter.row('resume', undefined, 4);
  expect(row.items.map(item => item.kind === 'title' ? `${item.title.id}@${item.title.libraryId}` : '')).toEqual(
    ['cased@f00dcafe00000000000000000000000a', 'films@undefined', 'kids@undefined', 'e1@undefined']);
});

test('an empty ancestors answer, as a server that lists no library folder gives, falls back to the title\'s own ParentId', async () => {
  const seen = routeFetch({
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }, { Id: 'shows', Name: 'Shows', CollectionType: 'tvshows' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [{ ...episode }, { ...movie }], TotalRecordCount: 2 },
    'GET /jf/Items/s1/Ancestors': [],
    'GET /jf/Items/m1/Ancestors': [],
    // A movie or series names the view that lists it as its parent.
    'GET /jf/Users/viewer-1/Items/s1': { Id: 's1', Name: 'Severance', Type: 'Series', ParentId: 'SHOWS' },
    'GET /jf/Users/viewer-1/Items/m1': { ...movie, ParentId: 'movies' },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const row = await adapter.row('resume', undefined, 2);
  expect(row.items.map(item => item.kind === 'title' ? `${item.title.id}@${item.title.libraryId}` : '')).toEqual(['e1@shows', 'm1@movies']);
  // Once named, a title is not looked up again.
  const count = seen.length;
  await adapter.row('resume', undefined, 2);
  expect(seen.slice(count).map(call => call.url.pathname)).toEqual(['/jf/Users/viewer-1/Items/Resume', '/jf/Users/viewer-1/Views']);
});

test('a title no library matched is asked about again after a short while, not kept unnamed for the adapter\'s life', async () => {
  let parent = 'elsewhere';
  const asked: string[] = [];
  routeFetch({
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [{ ...movie }], TotalRecordCount: 1 },
    'GET /jf/Items/m1/Ancestors': () => { asked.push('ancestors'); return []; },
    'GET /jf/Users/viewer-1/Items/m1': () => { asked.push('item'); return { ...movie, ParentId: parent }; },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  (adapter as unknown as { libraryMissMs: number }).libraryMissMs = 30;
  const libraryOf = async () => (await adapter.row('resume', undefined, 1)).items.map(item => item.kind === 'title' ? item.title.libraryId : '')[0];
  expect(await libraryOf()).toBeUndefined();
  expect(asked).toEqual(['ancestors', 'item']);
  // Straight after, the miss stands.
  expect(await libraryOf()).toBeUndefined();
  expect(asked).toHaveLength(2);
  // A while later the server names it, and the title is asked about again.
  parent = 'movies';
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(await libraryOf()).toBe('movies');
  expect(asked).toEqual(['ancestors', 'item', 'ancestors', 'item']);
});

test('every library a lookup first names is published to whoever listens, in time or after Home stopped waiting, and once', async () => {
  let release = () => {};
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const art = { ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'] };
  routeFetch({
    'GET /jf/System/Info/Public': { Id: 'jellyfin', ServerName: 'Jellyfin', Version: '1' }, 'GET /jf/QuickConnect/Enabled': false, 'GET /jf/LiveTv/Info': {},
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }, { Id: 'shows', Name: 'Shows', CollectionType: 'tvshows' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [{ ...episode, ...art }, { ...movie, ...art }], TotalRecordCount: 2 },
    'GET /jf/Shows/NextUp': { Items: [], TotalRecordCount: 0 },
    'GET /jf/Users/viewer-1/Items': { Items: [], TotalRecordCount: 0 },
    'GET /jf/Items/s1/Ancestors': ancestors('shows', true),
    'GET /jf/Items/m1/Ancestors': async () => { await stalled; return ancestors('movies'); },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 50;
  const published: string[] = [];
  const stop = adapter.onLibrariesNamed(named => { for (const [key, library] of named) published.push(`${key}@${library}`); });
  const home = await adapter.home();
  expect(home.heroes!.map(hero => `${hero.title.id}@${hero.title.libraryId}`)).toEqual(['m1@undefined', 'e1@shows']);
  expect(published).toEqual(['s1@shows']);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(published).toEqual(['s1@shows', 'm1@movies']);
  expect([...adapter.namedLibraries()]).toEqual([['s1', 'shows'], ['m1', 'movies']]);
  // A read that finds them known publishes nothing again.
  await adapter.home();
  expect(published).toHaveLength(2);
  stop();
});

test('library lookups that hang give up at their own deadline, and what waits for a slot stays bounded', async () => {
  const hung = ['h0', 'h1', 'h2', 'h3'];
  const ids = [...hung, ...Array.from({ length: 60 }, (_, n) => `m${n}`)];
  const asked: string[] = [];
  let viewReads = 0;
  const routes: Record<string, unknown> = {
    'GET /jf/Users/viewer-1/Views': async () => { viewReads++; await new Promise(resolve => setTimeout(resolve, 5)); return { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }] }; },
    'GET /jf/Users/viewer-1/Items/Resume': (r: { url: URL }) => {
      const limit = Number(r.url.searchParams.get('Limit'));
      return { Items: ids.slice(0, limit).map(Id => ({ ...movie, Id })), TotalRecordCount: limit };
    },
  };
  for (const id of ids) {
    routes[`GET /jf/Items/${id}/Ancestors`] = () => { asked.push(id); return hung.includes(id) ? [] : ancestors('movies'); };
    // The four hung titles' own reads never answer.
    if (hung.includes(id)) routes[`GET /jf/Users/viewer-1/Items/${id}`] = () => new Promise(() => {});
  }
  routeFetch(routes as never);
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const inner = adapter as unknown as { lookupDeadlineMs: number; lookupRequestMs: number; lookups?: { queue: unknown[] } };
  inner.lookupDeadlineMs = 20;
  inner.lookupRequestMs = 60;
  // Two reads at once share one Views read; the second adds only as many as the queue has room for.
  await Promise.all([adapter.row('resume', undefined, 44), adapter.row('resume', undefined, 64)]);
  expect(viewReads).toBe(1);
  expect(inner.lookups!.queue.length).toBeLessThanOrEqual(40);
  // The hung reads give up at their deadline; the titles behind them are looked up.
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(asked).toContain('m0');
  const named = await adapter.row('resume', undefined, 64);
  expect(named.items.map(item => item.kind === 'title' ? item.title.libraryId : '')[4]).toBe('movies');
});

/** A server whose Jellyfin interface answers as Ether's does: Ancestors is an empty list for a movie
 * or series, and the title's own ParentId, on the Home rows too, is the id of the view that lists it. */
function etherLike() {
  const views = [
    { Id: '00000000000000044a2a7255e986ab46', Name: 'Trending Now', CollectionType: 'movies' },
    { Id: '00000000000000040000000000000001', Name: 'Movies', CollectionType: 'movies' },
    { Id: '00000000000000040000000000000002', Name: 'TV Shows', CollectionType: 'tvshows' },
    { Id: '00000000000000042000000000000001', Name: 'Collections', CollectionType: 'boxsets' },
  ];
  const art = { ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'] };
  const film = { ...movie, ...art, Id: 'film-1', ParentId: views[1]!.Id };
  const show = { Id: 'show-1', Name: 'Severance', Type: 'Series', ...art, ParentId: views[2]!.Id };
  const asked: string[] = [];
  const seen = routeFetch({
    'GET /jf/System/Info/Public': { Id: 'ether', ServerName: 'Ether', Version: '10.10.0' }, 'GET /jf/QuickConnect/Enabled': false, 'GET /jf/LiveTv/Info': {},
    'GET /jf/Users/viewer-1/Views': { Items: views },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [film], TotalRecordCount: 1 },
    'GET /jf/Shows/NextUp': { Items: [], TotalRecordCount: 0 },
    'GET /jf/Users/viewer-1/Items': { Items: [film, show], TotalRecordCount: 2 },
    'GET /jf/Items/film-1/Ancestors': () => { asked.push('Items/film-1/Ancestors'); return []; },
    'GET /jf/Items/show-1/Ancestors': () => { asked.push('Items/show-1/Ancestors'); return []; },
    'GET /jf/Users/viewer-1/Items/film-1': () => { asked.push('Users/viewer-1/Items/film-1'); return film; },
    'GET /jf/Users/viewer-1/Items/show-1': () => { asked.push('Users/viewer-1/Items/show-1'); return show; },
  });
  return { seen, asked, views };
}

test('on a server whose rows carry the view as ParentId (Ether), a Home read makes zero lookup requests', async () => {
  const { seen, asked } = etherLike();
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const home = await adapter.home();
  const named = [...home.heroes!.map(hero => hero.title), ...(home.rows as V.Row[]).flatMap(row => row.items.flatMap(item => item.kind === 'title' ? [item.title] : []))];
  expect([...new Set(named.map(title => `${title.id}@${title.libraryId}`))].sort()).toEqual(['film-1@00000000000000040000000000000001', 'show-1@00000000000000040000000000000002']);
  expect(asked).toEqual([]);
  // Its libraries are read once a read, to know which the viewer has; nothing is asked per title.
  expect(seen.filter(call => call.url.pathname.endsWith('/Views'))).toHaveLength(1);
  await adapter.home();
  expect(asked).toEqual([]);
  // A hidden library hides its titles without a request.
  expect([...new Set(withoutHiddenLibraries(named, ['00000000000000040000000000000002']).map(title => title.id))]).toEqual(['film-1']);
});

test('the title\'s own read is asked only when its row had no ParentId and no library folder came back, and a failed read is asked again', async () => {
  let failing = true;
  const asked: string[] = [];
  routeFetch({
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }] },
    // m1 comes with a ParentId that is a folder, not a view (as on Jellyfin); m2 with none.
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [{ ...movie, ParentId: 'folder-1' }, { ...movie, Id: 'm2' }], TotalRecordCount: 2 },
    'GET /jf/Items/m1/Ancestors': () => { asked.push('m1 ancestors'); return []; },
    'GET /jf/Items/m2/Ancestors': () => { asked.push('m2 ancestors'); return []; },
    'GET /jf/Users/viewer-1/Items/m2': () => { asked.push('m2 item'); return failing ? new Response('busy', { status: 503 }) : { ...movie, Id: 'm2', ParentId: 'movies' }; },
  });
  const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
  const libraries = async () => (await adapter.row('resume', undefined, 2)).items.map(item => item.kind === 'title' ? `${item.title.id}@${item.title.libraryId}` : '');
  expect(await libraries()).toEqual(['m1@undefined', 'm2@undefined']);
  expect(asked).toEqual(['m1 ancestors', 'm2 ancestors', 'm2 item']);
  // m1 is a miss for a while; m2's failed read is not, so the next read asks about it again.
  failing = false;
  expect(await libraries()).toEqual(['m1@undefined', 'm2@movies']);
  expect(asked).toEqual(['m1 ancestors', 'm2 ancestors', 'm2 item', 'm2 ancestors', 'm2 item']);
});

for (const change of ['viewer', 'views'] as const) {
  for (const known of ['match', 'miss'] as const) {
    test(`a ${known} kept for one viewer and set of views is not used after the ${change} change${change === 'views' ? '' : 's'}`, async () => {
      let changed = false;
      let lookups = 0;
      const view = (Id: string) => ({ Id, Name: Id, Type: 'CollectionFolder', CollectionType: 'movies' });
      const first = known === 'match' ? 'old-library' : 'unrelated';
      routeFetch({
        'GET /jf/Users/A/Views': () => ({ Items: [view(changed && change === 'views' ? 'new-library' : first)] }),
        'GET /jf/Users/B/Views': { Items: [view('new-library')] },
        'GET /jf/Users/A/Items/Resume': { Items: [movie], TotalRecordCount: 1 },
        'GET /jf/Users/B/Items/Resume': { Items: [movie], TotalRecordCount: 1 },
        'GET /jf/Items/m1/Ancestors': ({ url }: Seen) => {
          lookups++;
          return [view(changed && (change === 'views' || url.searchParams.get('UserId') === 'B') ? 'new-library' : 'old-library')];
        },
      });
      const credentials = new FakeCredentials(tokens('token-A', 'A'));
      const adapter = new JellyfinAdapter(BASE, credentials);
      const library = async () => {
        const item = (await adapter.row('resume')).items[0];
        return item?.kind === 'title' ? item.title.libraryId : undefined;
      };
      expect(await library()).toBe(known === 'match' ? 'old-library' : undefined);
      changed = true;
      if (change === 'viewer') await credentials.set(tokens('token-B', 'B'));
      expect(await library()).toBe('new-library');
      expect(lookups).toBe(2);
    });
  }
}

describe('library lookups across a change of viewer', () => {
  const view = (Id: string) => ({ Id, Name: Id, Type: 'CollectionFolder', CollectionType: 'movies' });
  const film = (ParentId?: string) => ({ ...movie, ...(ParentId ? { ParentId } : {}) });
  const libraryOf = async (adapter: JellyfinAdapter) => {
    const item = (await adapter.row('resume')).items[0];
    return item?.kind === 'title' ? item.title.libraryId : undefined;
  };
  /** A signs out and B signs in on the same adapter. */
  const switchViewer = async (adapter: JellyfinAdapter, credentials: FakeCredentials) => {
    await adapter.revokeSession({ refreshToken: 'token-A', idempotencyKey: 'logout' });
    await credentials.set(null);
    await credentials.set(tokens('token-B', 'B'));
  };

  test('what A\'s lookups named is not given to B, even when B\'s libraries do not answer', async () => {
    routeFetch({
      'GET /jf/Users/A/Views': { Items: [view('lib-A')] },
      'GET /jf/Users/B/Views': new Response('busy', { status: 503 }),
      'GET /jf/Users/A/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Users/B/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Items/m1/Ancestors': [view('lib-A')],
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    expect(await libraryOf(adapter)).toBe('lib-A');
    await switchViewer(adapter, credentials);
    expect([...adapter.namedLibraries()]).toEqual([]);
    expect(await libraryOf(adapter)).toBeUndefined();
    expect([...adapter.namedLibraries()]).toEqual([]);
  });

  test('A\'s libraries answering after B\'s read neither replace B\'s lookups nor name anything for B', async () => {
    const stalled = Promise.withResolvers<void>();
    let bAncestors = 0;
    routeFetch({
      'GET /jf/Users/A/Views': async () => { await stalled.promise; return { Items: [view('lib-A')] }; },
      'GET /jf/Users/B/Views': { Items: [view('lib-A'), view('lib-B')] },
      'GET /jf/Users/A/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Users/B/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Items/m1/Ancestors': ({ url }: Seen) => {
        if (url.searchParams.get('UserId') === 'A') return [view('lib-A')];
        if (url.searchParams.get('UserId') === 'B') bAncestors++;
        return [view('lib-B')];
      },
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 30;
    const published: string[] = [];
    adapter.onLibrariesNamed(named => { for (const [key, library] of named) published.push(`${key}@${library}`); });
    // A's read gives up waiting for its libraries.
    expect(await libraryOf(adapter)).toBeUndefined();
    await switchViewer(adapter, credentials);
    expect(await libraryOf(adapter)).toBe('lib-B');
    stalled.resolve();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(published).toEqual(['m1@lib-B']);
    expect([...adapter.namedLibraries()]).toEqual([['m1', 'lib-B']]);
    // B's lookups are still B's: the next read asks nothing again.
    expect(await libraryOf(adapter)).toBe('lib-B');
    expect(bAncestors).toBe(1);
  });

  test('a row A read that answers after B signed in names nothing for B', async () => {
    const stalled = Promise.withResolvers<void>();
    routeFetch({
      'GET /jf/Users/A/Views': { Items: [view('view-A')] },
      'GET /jf/Users/B/Views': { Items: [view('view-A'), view('view-B')] },
      // As A sees it, the film is listed under A's view; as B sees it, under B's.
      'GET /jf/Users/A/Items/Resume': async () => { await stalled.promise; return { Items: [film('view-A')], TotalRecordCount: 1 }; },
      'GET /jf/Users/B/Items/Resume': { Items: [film('view-B')], TotalRecordCount: 1 },
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    const late = libraryOf(adapter);
    await new Promise(resolve => setTimeout(resolve, 5));
    await switchViewer(adapter, credentials);
    stalled.resolve();
    await late;
    expect([...adapter.namedLibraries()]).toEqual([]);
    expect(await libraryOf(adapter)).toBe('view-B');
  });

  test('a new sign-in of the same viewer starts its lookups afresh, even when its libraries do not answer', async () => {
    let refused = false;
    routeFetch({
      'GET /jf/Users/A/Views': () => refused ? new Response('busy', { status: 503 }) : { Items: [view('lib-A')] },
      'GET /jf/Users/A/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Items/m1/Ancestors': [view('lib-A')],
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    expect(await libraryOf(adapter)).toBe('lib-A');
    await adapter.revokeSession({ refreshToken: 'token-A', idempotencyKey: 'logout' });
    // A read while signing out still holds the old token: what it learns stays with that sign-in.
    expect(await libraryOf(adapter)).toBe('lib-A');
    await credentials.set(tokens('token-A2', 'A'));
    refused = true;
    expect(await libraryOf(adapter)).toBeUndefined();
  });

  test('Home\'s rows are not read once the viewer whose views it waited for has signed out', async () => {
    const stalled = Promise.withResolvers<void>();
    const seen = routeFetch({
      'GET /jf/Users/Me': { Configuration: { LatestItemsExcludes: ['excluded'] } },
      'GET /jf/DisplayPreferences/usersettings': { CustomPrefs: { homesection0: 'latestmedia' } },
      'GET /jf/Users/A/Views': async () => { await stalled.promise; return { Items: Array.from({ length: 9 }, (_, index) => view(`lib-${index}`)) }; },
      'GET /jf/Users/B/Views': { Items: [view('lib-B')] },
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    const home = adapter.rows({ placement: 'home' }).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 5));
    await switchViewer(adapter, credentials);
    stalled.resolve();
    await home;
    expect(seen.filter(call => /\/Users\/[^/]+\/Items$/.test(call.url.pathname))).toEqual([]);
  });

  test('a lookup that answers after sign-out asks nothing more', async () => {
    const stalled = Promise.withResolvers<void>();
    const seen = routeFetch({
      'GET /jf/Users/A/Views': { Items: [view('lib-A')] },
      'GET /jf/Users/A/Items/Resume': { Items: [film()], TotalRecordCount: 1 },
      'GET /jf/Items/m1/Ancestors': async () => { await stalled.promise; return []; },
      'GET /jf/Users/A/Items/m1': { ...movie, ParentId: 'lib-A' },
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
    });
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 30;
    expect(await libraryOf(adapter)).toBeUndefined();
    await adapter.revokeSession({ refreshToken: 'token-A', idempotencyKey: 'logout' });
    stalled.resolve();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(seen.filter(call => call.url.pathname === '/jf/Users/A/Items/m1')).toEqual([]);
  });

  test('the next viewer\'s lookups start at once, with slots of their own, and the last one\'s are stopped', async () => {
    const stalled = Promise.withResolvers<void>();
    const films = Array.from({ length: 44 }, (_, index) => ({ ...movie, Id: `a${index}` }));
    let bAncestors = 0;
    routeFetch({
      'GET /jf/Users/A/Views': { Items: [view('lib-A')] },
      'GET /jf/Users/B/Views': { Items: [view('lib-B')] },
      'GET /jf/Users/A/Items/Resume': { Items: films, TotalRecordCount: films.length },
      'GET /jf/Users/B/Items/Resume': { Items: [{ ...movie, Id: 'b1' }], TotalRecordCount: 1 },
      'GET /jf/Items/b1/Ancestors': () => { bAncestors++; return [view('lib-B')]; },
      'POST /jf/Sessions/Logout': new Response(null, { status: 204 }),
      ...Object.fromEntries(films.map(film => [`GET /jf/Items/${film.Id}/Ancestors`, async () => { await stalled.promise; return [view('lib-A')]; }])),
    });
    const routed = globalThis.fetch;
    const signals: AbortSignal[] = [];
    globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
      if (/\/Items\/a\d+\/Ancestors/.test(String(input)) && init?.signal) signals.push(init.signal);
      return routed(input, init);
    }, { preconnect: () => {} }) as typeof fetch;
    const credentials = new FakeCredentials(tokens('token-A', 'A'));
    const adapter = new JellyfinAdapter(BASE, credentials);
    (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 30;
    try {
      // Two reads: 4 lookups in flight and 40 waiting.
      await libraryOf(adapter);
      await libraryOf(adapter);
      expect(signals).toHaveLength(4);
      await switchViewer(adapter, credentials);
      expect(signals.every(signal => signal.aborted)).toBe(true);
      expect(await libraryOf(adapter)).toBe('lib-B');
      expect(bAncestors).toBe(1);
      expect(signals).toHaveLength(4);
    } finally { stalled.resolve(); }
  });

  test('a read labels its titles from what its sign-in knows when it ends, not from the views it started with', async () => {
    const stalled = Promise.withResolvers<void>();
    let viewsRead = 0;
    let resumeRead = 0;
    routeFetch({
      'GET /jf/Users/A/Views': () => ++viewsRead === 1 ? { Items: [view('visible')] } : { Items: [view('visible'), view('hidden')] },
      'GET /jf/Users/A/Items/Resume': () => ++resumeRead === 1
        ? { Items: [film('visible'), { ...movie, Id: 'm2' }], TotalRecordCount: 2 }
        : { Items: [film('hidden')], TotalRecordCount: 1 },
      'GET /jf/Items/m2/Ancestors': async () => { await stalled.promise; return []; },
    });
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials(tokens('token-A', 'A')));
    (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 1_000;
    const home = adapter.row('resume');
    await new Promise(resolve => setTimeout(resolve, 10));
    // A See all read meanwhile finds the views changed and the film in the hidden one.
    expect(await libraryOf(adapter)).toBe('hidden');
    stalled.resolve();
    const item = (await home).items[0];
    expect(item?.kind === 'title' ? item.title.libraryId : undefined).toBe('hidden');
  });
});

describe('whether a read waits for the library lookups', () => {
  const routes = (held: Promise<void>) => routeFetch({
    'GET /jf/Users/viewer-1/Views': { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }] },
    'GET /jf/Users/viewer-1/Items/Resume': { Items: [movie], TotalRecordCount: 1 },
    'GET /jf/Items/m1/Ancestors': async () => { await held; return ancestors('movies'); },
  });
  const libraryOf = (row: V.Row) => row.items.map(item => item.kind === 'title' ? item.title.libraryId : 'not a title');

  test('a read told not to wait answers before any Ancestors reply; the library found later is kept and published', async () => {
    const held = Promise.withResolvers<void>();
    routes(held.promise);
    const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
    (adapter as unknown as { lookupDeadlineMs: number }).lookupDeadlineMs = 600_000;
    (adapter as unknown as { waitForLibraries?(wait: () => boolean): void }).waitForLibraries?.(() => false);
    const published: string[] = [];
    adapter.onLibrariesNamed(named => { for (const [key, library] of named) published.push(`${key}@${library}`); });
    try {
      expect(libraryOf(await adapter.row('resume'))).toEqual([undefined]);
      held.resolve();
      for (let n = 0; n < 50 && !published.length; n++) await new Promise(resolve => setTimeout(resolve, 2));
      expect(published).toEqual(['m1@movies']);
      expect([...adapter.namedLibraries()]).toEqual([['m1', 'movies']]);
      // The next read names it from what is kept, asking nothing.
      expect(libraryOf(await adapter.row('resume'))).toEqual(['movies']);
    } finally { held.resolve(); }
  });

  test('a read told to wait, or told nothing, waits for the lookups as before', async () => {
    for (const wait of [undefined, () => true]) {
      const held = Promise.withResolvers<void>();
      routes(held.promise);
      const adapter = new JellyfinAdapter(BASE, new FakeCredentials());
      if (wait) (adapter as unknown as { waitForLibraries?(wait: () => boolean): void }).waitForLibraries?.(wait);
      const read = adapter.row('resume');
      setTimeout(() => held.resolve(), 10);
      expect(libraryOf(await read)).toEqual(['movies']);
    }
  });
});
