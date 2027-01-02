import { adaptiveWarm } from './adaptive-rungs';
import { crewCredits, crewProfile } from './crew';
import { IMAGE_SUBTITLE_RESOURCE } from './image-subtitles';
import { mockJellyfin } from './jellyfin';
import { calendarFeature, calendarFlags, calendarResponse } from './calendar';
import { liveReminderFeature, liveReminderRoute, reminderAdmin, reminderFull } from './live-reminders';
import { liveRecordingFeature, liveRecordingRoute } from './live-recording';
import { closeViewerDiscs, discEndpoint, discFeaturePlan, discMedia, discMenusEnabled, discMenusFeature, discTitles, multiDiscVersions } from './disc';
import { applyOfflineWatch, downloadFeature, downloadOptions, downloadReads, issueDownload, prepareDownload, preparedDownload, preparedDownloadStates, serveDownload } from './downloads';
import { matchesLibrarySearch } from './library-search';
import { byTitle, JUMP_KEYS, jumpIndex, jumpStart } from './library-jump';
import { pluginLibraryEntries, pluginLibraryOverflow, pluginLibrarySearch, pluginPlatformDetail } from './plugin-library-search';
import { renderArtwork } from './artwork';
import { rasterArtworkCache } from './raster-artwork';
import { join } from 'node:path';
import { previewSessions, stopPreview, trailerPreview } from './previews';
import { libraries as fixtureLibraries, libraryEntries as fixtureLibraryEntries } from '@vela/protocol/fixtures/libraries';
import { createHmac } from 'node:crypto';
import type * as V from '@vela/protocol/types';
import { allTitles, artwork, channels as defaultChannels, detail, extras, featuredSources, featuredTitles, guide as defaultGuide, rows, titles } from '@vela/protocol/fixtures/catalogue';
import { faults, mediaRoot, fixtureDurationSeconds, serveMedia, originalFixture, originalFixtureName, probeOriginalFixture, formatsRoot } from './media';
import { serveLive, liveFaults } from './live';
import { trickplaySheet } from './trickplay';
import { audioShapingFixture, alternatePlayingVersion, applyCommand, createSession, events, failover, observationFloor, observe, originalLost, publish, publishRanges, requestedInit, sessions, sidecarFixture, snapshot, type Session } from './sessions';
import { cloneJson } from '@vela/protocol/clone-json';
import { appearance, packAsset, publishLineup, serverEvents, setAppearance } from './appearance';
import { audioSourceFor, enableGalleryFixtures, isMediaLibrary, isVideoChild, mediaArtwork, mediaChildren, mediaDetail, mediaGroups, mediaLibraries, mediaLibraryEntries, mediaLibraryPeople, mediaPerson, mediaPersonArtwork, mediaPersonTitles, mediaTitle } from '@vela/protocol/fixtures/media';
import { bookGenerator, createAudioSession, issueReadGrant, musicGenerator, readingState, readingWriteTime, serveAudioSession, serveReadTicket, setReadingState, withReading } from './media-kinds';
import { buildHistoryRecap, getPlaylistImport, isHiddenDuplicateTitle, isRecapPeriod, libraryDuplicateGroups, recordingReleasesForTitle, resolvePlaylistImportSave, setDuplicatePreference, startPlaylistImport } from './music-library';
import { renderCover } from './covers';
import { downloadSubtitle, foundSubtitleVtt, searchSubtitles, subtitleLanguages } from './subtitle-search';

import { beginTypeAheadUpdates, getTypeAheadUpdates, leanCard, typeAheadFeature, typeAheadIds, typeAheadQuery } from './typeahead-search';
import { seedGalleryParity } from './gallery-parity';
import { scaleGuide } from './guide-fixture';
import { archivePlan, archiveRange, catchUpFeature, checkTimeshiftCommand, eventProgramme, flagProgramme, goLive, withArchives } from './catch-up';
import { admitTile, createGroup, endGroup, initSports, liveEventOnChannel, placeTile, capTileHeight, replanTile, setWatchProgramme, sportsAdmin, sportsEnabled, sportsLogo } from './sports';
import { screensAdmin, screensApi, screensBootstrap } from './screens';
import { embedStub, servedExtras, trailerEmbed, trailerEmbedAdmin, trailerEmbedFeature } from './trailer-embed';
import { counterRetryRefusal, counterTitle, counterTitleFor, launchCounter, mockCounterResource, resetCounter, type CounterSource } from './client-launch';

const sessionOutages = new WeakMap<Session, { until: number; media: boolean }>();

function duringSessionOutage(session: Session, media = false): boolean {
  const outage = sessionOutages.get(session);
  return !!outage && Date.now() < outage.until && (!media || outage.media);
}

const scaleCount = Number(process.env.VELA_MOCK_GUIDE_SCALE);
const scaleFixture = Number.isInteger(scaleCount) && scaleCount >= 100 && scaleCount <= 50000
  ? scaleGuide(scaleCount, Math.max(1, Number(process.env.VELA_MOCK_GUIDE_GROUPS) || 1), Number(process.env.VELA_MOCK_GUIDE_SHORTEST) || 5) : undefined;
const logoFallbackChannel: V.Channel = {
  id: 'channel-logo-fallback', number: '3000', name: 'Signal Network', kind: 'tv', favorite: false,
  artwork: [{
    ...artwork('channel-logo-fallback', 'backdrop'),
    fit: 'contain',
    sizes: [{ width: 640, height: 160, url: '/vela/v0/artwork/channel-logo-fallback?kind=backdrop&width=640' }],
  }],
};
const includeLogoFallback = !scaleFixture && !process.env.VELA_MOCK_CHANNELS;
const initialChannels = scaleFixture?.channels ?? (includeLogoFallback ? [...defaultChannels, logoFallbackChannel] : defaultChannels);
let channels = initialChannels;
const listingNames = new Map<string, string>();
const onNowRows: V.Row[] = includeLogoFallback ? [{
  id: 'on-now', name: 'On Now', purpose: 'live', card: 'landscape', receiptToken: '', continuation: 'exhausted',
  items: [{ id: 'on-now:channel-logo-fallback', kind: 'channel', channel: logoFallbackChannel, receiptToken: '' }],
}] : [];
withArchives(channels);
const channelById = new Map(channels.map(c => [c.id, c]));
initSports(channels);
// Guide programmes carry the catch-up flags their channel's archive implies, computed as they are read.
const fixtureEpoch = Date.now();
const archiveFixture: V.Programme[] = [
  { name: 'Archive Match', offset: -45, end: -15 },
  { name: 'Live Match', offset: -15, end: 120 },
].map(({ name, offset, end }) => {
  const start = fixtureEpoch + offset * 60_000;
  return { id: `catchup:channel-1:${start}`, channelId: 'channel-1', name, summary: '', artwork: [],
    start: new Date(start).toISOString(), end: new Date(fixtureEpoch + end * 60_000).toISOString() };
});
const sportsArchiveFixture = ['channel-7', 'channel-29', ...(process.env.VELA_MOCK_DELAYED_SCORE === '1' ? ['channel-56'] : [])].map(channelId => {
  const start = channelId === 'channel-56' ? fixtureEpoch - 826_000 : Date.parse(archiveFixture[1]!.start);
  return { ...archiveFixture[1]!, id: `catchup:${channelId}:${start}`, channelId, start: new Date(start).toISOString() };
});
const catchUpProgrammes = [...archiveFixture, ...sportsArchiveFixture];
const catchUpChannels = new Set(catchUpProgrammes.map(p => p.channelId));
const fixtureGuide = (from: number, until: number, ids: string[]) => {
  let programmes = (scaleFixture?.guide ?? defaultGuide)(from, until, ids);
  if (faults.catchUpFixture) {
    programmes = programmes.filter(p => !catchUpChannels.has(p.channelId));
    programmes.push(...catchUpProgrammes.filter(p => (!ids.length || ids.includes(p.channelId))
      && Date.parse(p.start) < until && Date.parse(p.end) > from));
  }
  if (faults.guideMidnightEpochMinute) {
    const midnight = faults.guideMidnightEpochMinute * 60_000;
    const markerChannels = ['channel-1', 'channel-2'];
    programmes = programmes.filter(p => !markerChannels.includes(p.channelId));
    for (const [index, channelId] of markerChannels.entries()) {
      if (ids.length && !ids.includes(channelId)) continue;
      for (const [name, begin, finish] of [
        [`Late programme ${index + 1}`, -60, 0],
        [`Midnight programme ${index + 1}`, 0, 140],
      ] as const) {
        const start = midnight + begin * 60_000;
        const end = midnight + finish * 60_000;
        if (start < until && end > from) programmes.push({
          id: `${channelId}:${start}`, channelId, name, summary: '', artwork: [],
          start: new Date(start).toISOString(), end: new Date(end).toISOString(),
        });
      }
    }
  }
  if (faults.guideFirstChannelGap) programmes = programmes.filter(p => p.channelId !== 'channel-1');
  const recordingV2 = (liveRecordingFeature()?.version ?? 0) >= 2;
  if (channels !== initialChannels) programmes = programmes.filter(p => channelById.has(p.channelId));
  return programmes.map(p => flagProgramme({
    ...p,
    name: listingNames.get(p.id) ?? p.name,
    ...(faults.guideProgrammeArtwork ? { artwork: [artwork('guide-preview', 'still')] } : {}),
    ...(recordingV2 ? { seriesEligible: p.seriesEligible ?? !p.genres?.some(genre => /^(movie|movies|film)$/i.test(genre.trim())) } : {}),
  }, channelById.get(p.channelId)));
};
setWatchProgramme((channelId, eventStart) => {
  const channel = channelById.get(channelId);
  const fixture = faults.catchUpFixture && sportsArchiveFixture.find(p => p.channelId === channelId);
  if (fixture) return eventProgramme(channel, [fixture], Date.parse(fixture.start));
  return eventProgramme(channel, fixtureGuide(eventStart - 6 * 3600_000, eventStart + 3600_000, [channelId]), eventStart);
});
const mockSeasonCount = Math.max(0, Math.floor(Number(process.env.VELA_MOCK_SEASONS) || 0));
const gapChannels = new Set((process.env.VELA_MOCK_GUIDE_GAPS ?? '').split(','));
const gapHour = Math.floor(Date.now() / 3600000) * 3600000;
const guide = (from: number, until: number, ids: string[]) => fixtureGuide(from, until, ids).filter(programme =>
  !gapChannels.has(programme.channelId) || Date.parse(programme.end) <= gapHour - 3 * 3600000 || Date.parse(programme.start) >= gapHour + 5 * 3600000);

/** A guide programme by id: fixture ids end in the channel and the start (`channel-1:1767225600000`). */
function guideProgramme(id: string): V.Programme | undefined {
  const parts = /^(?:catchup:)?(.+):(\d+)$/.exec(id);
  if (!parts) return undefined;
  const start = Number(parts[2]);
  return guide(start, start + 60000, [parts[1]!]).find(programme => programme.id === id);
}

const port = Number(process.env.PORT ?? 7777), origin = process.env.DEV_ORIGIN ?? 'http://localhost:3000';
// VELA_MOCK_LONG_HEROES=1: featured titles with names long enough to take two lines in the hero.
const longHeroes = process.env.VELA_MOCK_LONG_HEROES === '1';
const bootstrapDelayMs = Math.min(120_000, Math.max(0, Number(process.env.VELA_MOCK_BOOTSTRAP_DELAY_MS) || 0));
// VELA_MOCK_COLLECTIONS_DELAY_MS=35000: every /libraries/:id/collections read answers that late (up
// to two minutes), as a production library's collections route did (26-40 s), while the rest stays fast.
const collectionsDelayMs = Math.min(120_000, Math.max(0, Number(process.env.VELA_MOCK_COLLECTIONS_DELAY_MS) || 0));
const secret = crypto.randomUUID();
// The demo viewer is Plex-linked: bootstrap carries its avatar as a session-length image address.
const viewer: V.Viewer = { id: 'viewer-demo', name: 'Demo Viewer', policyRevision: 'mock-1',
  avatar: { id: 'viewer-demo', kind: 'person', tag: '1', sizes: [{ width: 240, height: 240, url: '/vela/v0/images/plexavatar-viewer-demo' }] } };
let viewerRevision = 1;
const yes = { available: true }, no = { available: false, reason: 'Not implemented by this mock' };
const ownerSwitches = {
  favorites: process.env.VELA_MOCK_FAVORITES !== '0',
  playlists: process.env.VELA_MOCK_PLAYLISTS !== '0',
};
let capabilitiesRevision = 0;
const disabledByOwner = { available: false, reason: 'disabled_by_owner' } as const;
const capabilities: V.ServerCapabilities = { searchLibraries: true, searchKinds: [{ id: 'movie', label: 'Movies' }, { id: 'show', label: 'Shows' }, { id: 'game', label: 'Video games' }], searchSorts: [{ id: 'relevance', directions: [] }, ...(['title', 'released'] as const).map(id => ({ id, directions: ['asc', 'desc'] as V.SearchDirection[] }))], get revision() { return capabilitiesRevision; }, protocolVersion: 0, compatibleClientBuilds: { minInclusive: '0.1.0', maxExclusive: '0.3.0' }, server: { id: 'ether-mock', name: 'Demo Server', version: 'mock-v0' }, plexAccountSignIn: process.env.VELA_MOCK_NO_PLEX !== '1', get plexHomeProfiles() { return faults.plexHomeProfiles || ['1', 'large'].includes(process.env.VELA_MOCK_PLEX_HOME ?? ''); }, features: {
  get calendar() { return calendarFeature(); },
  get favorites() { return ownerSwitches.favorites ? yes : disabledByOwner; },
  get playlists() {
    if (!ownerSwitches.playlists) return disabledByOwner;
    if (process.env.VELA_MOCK_OLD !== '1') return { available: true, maxEntries: 5000 };
  },
  get typeAheadSearch() { return faults.typeAheadSearch ? typeAheadFeature : undefined; }, passwordSignIn: yes, deviceGrant: yes, quickConnect: yes, descriptiveSearch: yes, ...(process.env.VELA_MOCK_UNIFIED_SEARCH === '1' ? { unifiedSearch: yes } : {}), aiSearch: no, proactiveFallback: no, liveTV: yes, ...(process.env.VELA_MOCK_OLD !== '1' ? { libraryLive: yes, libraryJump: yes, watchlist: yes, removeFromContinue: yes, versions: yes, notInterested: { available: process.env.VELA_MOCK_NOT_INTERESTED !== '0', thumbsUp: process.env.VELA_MOCK_THUMBS_UP !== '0' } } : {}), extras: yes, trailerPreview: yes, initialTrackSelection: no, sessionTrackChanges: no, extraPlayback: yes, get adaptiveHLS() { return faults.serverHandoffObservations > 0 ? { ...yes, serverHandoff: true } : yes; } }, skins: [{ id: 'cinematic', name: 'Cinematic' }, { id: 'editorial', name: 'Editorial' }], defaultSkinId: 'cinematic' };
if (discMenusEnabled) {
  capabilities.features.discMenus = discMenusFeature;
  allTitles.push(...discTitles);
  titles.push(...discTitles);
}
// Movies also holds a ligature title (Ether folds Æ to "ae", so it files under A) and a non-Latin
// one (after "z", the jump index's "…" bucket).
const foldedTitles: V.Title[] = [['title-aeon', 'Æon of the Lighthouse'], ['title-yoru', '夜の港']].map(([id, name], n) => ({
  ...titles[n]!, id: id!, name: name!, artwork: [artwork(titles[n]!.id), artwork(titles[n]!.id, 'backdrop')],
  watch: { positionSeconds: 0, played: false, favorite: false, watchlisted: false },
}));
allTitles.push(...foldedTitles);
const foldedEntries = foldedTitles.map(title => ({ kind: 'title' as const, id: `movies:${title.id}`, receiptToken: title.id, title }));
const discEntries = discTitles.map(title => ({ kind: 'title' as const, id: title.id, receiptToken: title.id, title }));
const discRows: V.Row[] = discMenusEnabled ? [{
  id: 'disc-fixtures', name: 'Disc Menu Fixtures', purpose: 'collection',
  receiptToken: 'disc-fixtures', continuation: 'exhausted', items: discEntries,
}] : [];

// Music, books and audiobooks (docs/media-kinds.md). VELA_MOCK_OLD=1 is a server from before them,
// and the VELA_MOCK_LAB=1 preset mirrors a lab server's video-only libraries.
const mediaEnabled = process.env.VELA_MOCK_OLD !== '1' && process.env.VELA_MOCK_LAB !== '1';
const rasterArtwork = process.env.VELA_MOCK_RASTER_ART === '1'
  ? rasterArtworkCache(process.env.VELA_MOCK_RASTER_ART_ROOT ?? join(mediaRoot, 'raster-artwork'))
  : undefined;
// Sports: its plugin screens and surfaces (screens.ts) and multiview.
const remindersFeature = liveReminderFeature();
if (remindersFeature) capabilities.features.liveReminders = remindersFeature;
if (sportsEnabled) Object.assign(capabilities.features, { multiview: { available: true, maxTiles: 4 } });
Object.assign(capabilities.features, catchUpFeature());
const liveRecording = liveRecordingFeature();
if (liveRecording) capabilities.features.liveRecording = liveRecording;
if (mediaEnabled) Object.assign(capabilities.features, {
  mediaClasses: { available: true, classes: ['video', 'music', 'book', 'audiobook', 'podcast', 'photo'] },
  reading: { available: true, formats: ['epub', 'pdf', 'cbz'] },
  audioPlayback: yes,
  historyRecap: { available: true, periods: ['week', 'month', 'year', 'all'] },
  playlistImport: { available: true, links: ['deezer', 'spotify'], files: ['m3u', 'csv', 'json'], maxTracks: 500 },
  duplicates: yes,
} satisfies Partial<V.ServerCapabilities['features']>);
// Every library names how it opens (protocol README, Library experience): music, audiobooks and
// podcasts listen, books read, photos are a gallery, Live TV is live, the rest watch.
// VELA_MOCK_NO_EXPERIENCES=1 is a server without it (Vela chooses by media class).
// VELA_MOCK_LIKED=<title id>,…: titles the viewer has already liked (parity captures of Liked Songs).
for (const id of (process.env.VELA_MOCK_LIKED ?? '').split(',').filter(Boolean)) {
  const title = mediaTitle(id);
  if (title) title.watch = { ...(title.watch ?? { positionSeconds: 0, played: false, watchlisted: false }), favorite: true };
}
// VELA_MOCK_FAVORITES_LIST=1: Ether's liked lists by role (GET /favorites/titles), as Liked Songs reads them.
if (mediaEnabled && process.env.VELA_MOCK_FAVORITES_LIST === '1') capabilities.features.favoritesList = { available: true };
// VELA_MOCK_LYRICS=1: GET /titles/:id/lyrics, timed lines for the music tracks (a fictional verse
// every five seconds, so a paused position lights a known line), plain text for none, instrumental
// for the test signals.
if (mediaEnabled && process.env.VELA_MOCK_LYRICS === '1') capabilities.features.lyrics = { available: true };
function advertiseAudioShaping() {
  if (audioShapingFixture.enabled) capabilities.features.audioShaping = { available: true };
  else delete capabilities.features.audioShaping;
}
advertiseAudioShaping();
const experiencesEnabled = mediaEnabled && process.env.VELA_MOCK_NO_EXPERIENCES !== '1';
// Loudness levelling and AutoMix markers on music tracks; VELA_MOCK_NO_LOUDNESS=1 is an Ether without them.
if (mediaEnabled && process.env.VELA_MOCK_NO_LOUDNESS !== '1') capabilities.features.loudness = { available: true, album: true, fades: true };
// YouTube trailers in the client embed (trailer-embed.ts): VELA_MOCK_TRAILER_EMBED, POST /__admin/trailer-embed.
function advertiseTrailerEmbed() {
  const feature = trailerEmbedFeature();
  if (feature) capabilities.features.trailerEmbed = feature;
  else delete capabilities.features.trailerEmbed;
}
advertiseTrailerEmbed();
if (experiencesEnabled) capabilities.features.libraryExperiences = { available: true, experiences: ['watch', 'listen', 'read', 'gallery', 'live'] };
// Plugin levels (concerts under music artists, rows per recommended tab). VELA_MOCK_NO_LEVELS=1 is
// a server from before them: no capability, no Concerts tab, no childCounts and no video children.
const levelsEnabled = mediaEnabled && process.env.VELA_MOCK_NO_LEVELS !== '1';
if (levelsEnabled) capabilities.features.pluginLevels = { available: true, tabRows: true, childRoles: true };
// Subtitle search, as a newer Ether advertises it; VELA_MOCK_OLD or VELA_MOCK_NO_SUBTITLE_SEARCH=1 is an Ether without it.
const subtitleSearchEnabled = process.env.VELA_MOCK_OLD !== '1' && process.env.VELA_MOCK_NO_SUBTITLE_SEARCH !== '1';
if (subtitleSearchEnabled) capabilities.features.subtitleSearch = { available: true, languages: subtitleLanguages };
if (process.env.VELA_MOCK_GUIDE_WINDOW === '1') capabilities.liveGuideWindow = { maxChannels: 128, maxWindowMinutes: 180 };
capabilities.features.watchOrderNextUp = { available: true };
if (process.env.VELA_MOCK_LIVE_LINEUP_BATCH === '1') capabilities.features.liveLineupBatch = { available: true, maxLimit: 2048 };
const labPreset = process.env.VELA_MOCK_LAB === '1';
const videoLibraries: V.Library[] = labPreset ? [
  { ...fixtureLibraries[0]!, id: '1', browse: { ...fixtureLibraries[0]!.browse, filters: { ...fixtureLibraries[0]!.browse.filters, genres: undefined } } },
  { ...fixtureLibraries[1]!, id: '2', browse: { ...fixtureLibraries[1]!.browse, filters: { ...fixtureLibraries[1]!.browse.filters, genres: undefined } } },
  { ...fixtureLibraries[1]!, id: '4', name: 'Anime Shows', browse: { ...fixtureLibraries[1]!.browse, filters: { ...fixtureLibraries[1]!.browse.filters, genres: undefined } } },
] : fixtureLibraries;
// Parity captures retain the original catalogue and can seed its recommended rows.
if (mediaEnabled && process.env.VELA_MOCK_GALLERY_PARITY === '1') {
  seedGalleryParity(process.env.VELA_MOCK_GALLERY_ROWS === '1');
} else if (mediaEnabled && process.env.VELA_MOCK_GALLERY_FEATURES !== '0') {
  enableGalleryFixtures(Number(process.env.VELA_MOCK_GALLERY_SCALE));
}
let gamesFixture: typeof pluginLibrarySearch | typeof pluginLibraryOverflow | undefined;
const baseLibraries: V.Library[] = [...videoLibraries.map(library => experiencesEnabled ? { ...library, experience: library.kind === 'live' ? 'live' : 'watch' } : library),
  ...(mediaEnabled ? mediaLibraries.map(({ experience, ...library }) => experiencesEnabled ? { ...library, experience } : library).map(library => levelsEnabled ? library
    : { ...library, tabs: library.tabs?.filter(tab => !(tab.kind === 'recommended' && tab.card)) }) : [])];
let counterEnabled = false;
let counterResume = false;
let refuseCounterLaunch = false;
let prepareCounterLaunch = false;
let counterSource: CounterSource = 'local';
const isMedia = (libraryId: string) => mediaEnabled && isMediaLibrary(libraryId);
/** A library's entries; media libraries list the root level, or `level` when a tab names one. */
/** Opt-in: a movie library as large as a big server's, made from the fixture titles. */
const libraryScale = Math.min(50000, Math.max(0, Number(process.env.VELA_MOCK_LIBRARY_SCALE) || 0));
const scaledTitles: V.Title[] = Array.from({ length: libraryScale }, (_, index) => {
  const source = titles[index % titles.length]!;
  return { ...source, id: `scaled-${index}`, name: `${source.name} ${index + 1}` };
});
const scaledEntries: V.RowEntry[] = scaledTitles.map(title => ({ id: title.id, kind: 'title', title, receiptToken: '' }));
const libraryEntries = (id: string, level?: string): V.RowEntry[] => {
  if (gamesFixture?.id === id) return pluginLibraryEntries(level);
  if (isMedia(id)) return mediaLibraryEntries(id, level) ?? [];
  return [
    ...fixtureLibraryEntries(labPreset ? id === '1' ? 'movies' : id === '2' || id === '4' ? 'shows' : id : id),
    ...((labPreset ? id === '1' : id === 'movies') ? [...discEntries, ...foldedEntries, ...scaledEntries] : []),
  ];
};
const fixtureCollectionId = '00000000000000010011c37937e08001';
const fixtureCollectionOrder = [titles[2]!.id, titles[0]!.id, titles[1]!.id];
const findMediaTitle = (id: string) => mediaEnabled ? mediaTitle(id) : undefined;
const findTitle = (id: string): V.Title | undefined => allTitles.find(title => title.id === id) ?? findMediaTitle(id) ?? (id.startsWith('scaled-') ? scaledTitles[Number(id.slice(7))] : undefined);
const libraryLiveItems = Array.from({ length: 75 }, (_, index): V.LibraryLiveItem => ({
  id: `stream-${index + 1}`, title: ['Conference keynote', 'City harbour camera', 'Creator Q&A'][index % 3]!,
  subtitle: ['Main stage', 'Waterfront', 'Community stream'][index % 3]!, badge: index % 2 ? 'Public webcam' : 'LIVE',
  viewers: 320 + index * 137, tags: [index % 2 ? 'Travel' : 'Technology'], live: true, artwork: [],
}));
const baseVisibleLibraries: V.Library[] = process.env.VELA_MOCK_OLD === '1' ? baseLibraries.map(library => {
  const { dateDisplay: _dateDisplay, ...legacy } = library;
  const { collectionId: _collectionId, ...filters } = library.browse.filters;
  return { ...legacy, tabs: undefined, presentation: undefined, browse: { ...library.browse, filters: { ...filters, facets: undefined } } };
}) : baseLibraries;
const withPluginLibrarySearch = (list: V.Library[]): V.Library[] => gamesFixture ? [gamesFixture, ...list] : list;

interface Grant { anchor?: string; id: string; device: V.Device; access: string; refresh: string; expires: number; revoked: boolean; viewer: { id: string; name: string }; client?: V.ClientCapabilities }
const grants = new Map<string, Grant>(), access = new Map<string, Grant>(), refresh = new Map<string, Grant>();
function issue(device: V.Device, profile: { id: string; name: string } = { id: viewer.id, name: viewer.name }, anchor?: string): V.Tokens {
  if (!device?.id) fail('request', 'device_required', 'A device id is required');
  const g: Grant = { id: crypto.randomUUID(), device, access: crypto.randomUUID(), refresh: crypto.randomUUID(), expires: Date.now() + 3600000, revoked: false, viewer: profile, anchor };
  grants.set(g.id, g); access.set(g.access, g); refresh.set(g.refresh, g);
  return tokens(g);
}
function tokens(g: Grant): V.Tokens { return { accessToken: g.access, refreshToken: g.refresh, expiresAt: new Date(g.expires).toISOString(), viewer: { ...g.viewer, policyRevision: viewer.policyRevision } }; }
if (process.env.VELA_MOCK_TOKEN) { const t = issue({ id: 'vela-dev', name: 'Development', platform: 'web', appVersion: '0.1' }); const g = access.get(t.accessToken)!; access.delete(g.access); g.access = process.env.VELA_MOCK_TOKEN; access.set(g.access, g); }
function authenticate(req: Request): Grant {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  const deviceId = req.headers.get('x-vela-device-id');
  // VELA_MOCK_KEEP_SESSIONS=1: a device stays signed in when the mock restarts with other settings.
  if (process.env.VELA_MOCK_KEEP_SESSIONS === '1' && bearer && deviceId && !access.has(bearer)) {
    const kept = access.get(issue({ id: deviceId, name: 'Kept device', platform: 'web', appVersion: '0.1' }).accessToken)!;
    access.delete(kept.access); kept.access = bearer; access.set(bearer, kept);
  }
  const g = access.get(bearer);
  if (!g || g.revoked || g.expires <= Date.now() || req.headers.get('x-vela-device-id') !== g.device.id) fail('auth', 'unauthorized', 'Valid bearer and X-Vela-Device-Id required');
  return g;
}
/** Until when session refresh fails (POST /__admin/faults refreshFailSeconds re-arms it from now). */
let refreshFailureUntil = 0;
/** A transient refresh failure as the lab gave one: 500 with no retry ("database is locked"), or 503 with Retry-After. 401 refuses the
 * token for good, as after the server ended the sign-in. */
function refreshFailure(): never {
  if (faults.refreshFailStatus === 401) fail('auth', 'invalid_refresh', 'Refresh invalid');
  const busy = faults.refreshFailStatus === 503;
  const error: V.ProtocolError = busy
    ? { class: 'transient', code: 'unavailable', message: 'Sign-in is briefly unavailable', retry: { allowed: true, afterSeconds: 2 } }
    : { class: 'transient', code: 'internal', message: 'database is locked', retry: { allowed: false } };
  throw Response.json({ error } satisfies V.ErrorResponse, { status: busy ? 503 : 500, headers: { 'Cache-Control': 'no-store', ...(busy ? { 'Retry-After': '2' } : {}) } });
}
/**
 * Refresh keys the mock abandoned the way the lab's Ether did: the replay key was stored, the
 * rotation never committed, and the key now answers 409 mutation_outcome_unknown. Setting
 * refreshAbandonMs arms one abandonment (the next refresh key seen) and forgets earlier ones.
 */
const abandonedRefreshKeys = new Set<string>();
let refreshAbandonArmed = false;
async function abandonedRefresh(key: string): Promise<void> {
  const unknown = () => fail('conflict', 'mutation_outcome_unknown', 'The outcome of an earlier request with this idempotency key is unknown');
  if (abandonedRefreshKeys.has(key)) unknown();
  if (!refreshAbandonArmed || faults.refreshAbandonMs <= 0) return;
  refreshAbandonArmed = false;
  abandonedRefreshKeys.add(key);
  await Bun.sleep(Math.min(faults.refreshAbandonMs, 600_000));
  unknown();
}
/** Each viewer's most recently stopped session (the `startStoppedSession` fault answers a start with it). */
const lastStopped = new Map<string, string>();

// Only record while the music release test has armed the probe. Retain each
// session separately so a retry or stop cannot overwrite a handoff observation.
let audioHandoff: {
  starts: { titleId: string; prepared: boolean; status: number; sessionId?: string }[];
  observations: Record<string, V.PlayerObservation['state'][]>;
} | undefined;
// Scoped to one title and one test. Count starts before asynchronous session
// creation so even a start whose response was lost or is still pending is visible.
let videoPlaybackTrace: {
  titleId: string;
  starts: { sessionId?: string; sourceGeneration?: number; selectedVersionId?: string }[];
  observations: Record<string, number[]>;
  slowStartup?: { dropEvents: boolean; releaseAt: number };
  stallFixedQuality?: boolean;
  stops: { sessionId: string; sourceGeneration: number }[];
} | undefined;
/**
 * The playback start faults (Faults in media.ts), for a start that is not queued: a one-shot 503
 * `network` retry for a video start, a 503 `preparation_pending` while `pending` names a count left,
 * else the viewer's last stopped session shown as `ready`. Undefined when no fault applies.
 */
function startFault(g: Grant, body: V.PlaybackRequest, pending: 'audioStartPending' | 'videoStartPending'): V.PlaybackPlan | undefined {
  if (body.queued) return undefined;
  if (pending === 'videoStartPending' && faults.videoStartPreparing > 0) {
    const ahead = --faults.videoStartPreparing;
    const message = ahead > 0 ? `Waiting for the source (queued at the provider behind ${ahead} active downloads)…` : 'Finding a source…';
    throw Response.json({ error: { class: 'source', code: 'preparing', message, retry: { allowed: true, afterSeconds: 1, maxAttempts: 40 } } } satisfies V.ErrorResponse,
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '1', 'X-Ether-Media-Error': 'preparing' } });
  }
  if (pending === 'videoStartPending' && faults.videoStartBusyOnce) {
    faults.videoStartBusyOnce = false;
    throw Response.json({ error: { class: 'transient', code: 'network', message: 'The server is busy.', retry: { allowed: true, afterSeconds: 3 } } } satisfies V.ErrorResponse,
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3' } });
  }
  if (faults[pending] > 0) {
    faults[pending]--;
    if (pending === 'audioStartPending' && body.titleId) {
      audioHandoff?.starts.push({ titleId: body.titleId, prepared: false, status: 503 });
    }
    throw Response.json({ error: { class: 'transient', code: 'preparation_pending', message: 'Playback is being prepared', retry: { allowed: true, afterSeconds: 1 } } } satisfies V.ErrorResponse,
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '1' } });
  }
  const stopped = sessions.get(lastStopped.get(g.id) ?? '');
  if (faults.startStoppedSession > 0 && stopped) {
    faults.startStoppedSession--;
    return { ...stopped.plan, state: 'ready' };
  }
  return undefined;
}
function fail(cls: V.ProtocolError['class'], code: string, message: string, extra: Partial<V.ProtocolError> = {}, statusOverride?: number): never {
  const status = statusOverride ?? { auth: 401, policy: 403, 'not-found': 404, source: 502, decoder: 422, playback: 422, capacity: 503, transient: 503, request: 400, conflict: 409 }[cls];
  throw Response.json({ error: { class: cls, code, message, retry: { allowed: ['capacity', 'transient'].includes(cls), ...(cls === 'capacity' ? { afterSeconds: 3, maxAttempts: 3 } : {}) }, ...extra } } satisfies V.ErrorResponse, { status, headers: { 'Cache-Control': 'no-store', ...(cls === 'capacity' ? { 'Retry-After': '3' } : {}) } });
}
const switchBeforeSeek = new WeakSet<Session>();
function checkGenerations(body: { sourceGeneration?: unknown; seekGeneration?: unknown }, currentGenerations: V.Generations): void {
  const source = body.sourceGeneration ?? 0;
  const seek = body.seekGeneration ?? 0;
  if (typeof source !== 'number' || !Number.isInteger(source) || source < 0
    || typeof seek !== 'number' || !Number.isInteger(seek) || seek < 0) fail('request', 'invalid_request', 'Invalid generations');
  if (source !== currentGenerations.sourceGeneration || seek !== currentGenerations.seekGeneration)
    fail('conflict', 'stale_generation', 'stale generation', { currentGenerations });
}
const mac = (value: string) => createHmac('sha256', secret).update(value).digest('base64url');
function signedArtwork(g: Grant, id: string, kind: V.ArtworkRef['kind']): V.ArtworkRef {
  const ref = artwork(id, kind);
  const token = `${g.id}.${mac(`${g.id}|${kind}|${id}`)}`;
  return { ...ref, sizes: ref.sizes.map(size => ({ ...size, url: `${size.url}&grant=${token}` })) };
}
const personArtwork = (g: Grant) => signedArtwork(g, 'mara-vale', 'person');
function receipt(g: Grant, value: string) { const p = Buffer.from(`${g.id}|${value}`).toString('base64url'); return `${p}.${mac(p)}`; }
function validReceipt(g: Grant, value: string) { if (typeof value !== 'string') return false; const [p, s] = value.split('.'); try { return s === mac(p) && Buffer.from(p, 'base64url').toString().startsWith(`${g.id}|`); } catch { return false; } }
function boundRow(g: Grant, row: V.Row): V.Row {
  const items = row.items.filter(item => item.kind !== 'title' || !notInterested(g, item.title.id));
  return { ...row, receiptToken: receipt(g, row.id), items: items.map(item => ({ ...presentEntry(g, item), receiptToken: receipt(g, item.id) })) };
}
function page<T>(items: T[], url: URL, g: Grant, scope: string, defaultLimit = 50, maxLimit = 100): V.Page<T> {
  const n = Number(url.searchParams.get('limit') ?? defaultLimit); if (!Number.isInteger(n) || n < 1 || n > maxLimit) fail('request', 'invalid_limit', `Limit must be 1–${maxLimit}`);
  let offset = 0, expires = Date.now() + 3600000; const cursor = url.searchParams.get('cursor');
  if (cursor) {
    const [p, signature] = cursor.split('.');
    try { const c = JSON.parse(Buffer.from(p, 'base64url').toString()); if (signature !== mac(p) || c.owner !== g.id || c.scope !== scope || !Number.isInteger(c.offset) || c.offset < 0 || c.offset > items.length || !Number.isFinite(c.expires) || c.expires <= Date.now()) throw 0; offset = c.offset; expires = c.expires; } catch { fail('conflict', 'cursor_expired', 'Refresh from first page'); }
  }
  const more = offset + n < items.length;
  const p = Buffer.from(JSON.stringify({ owner: g.id, scope, offset: offset + n, expires })).toString('base64url');
  return { items: items.slice(offset, offset + n), continuation: more ? 'more' : 'exhausted', ...(more ? { nextCursor: `${p}.${mac(p)}` } : {}) };
}
const removedContinue = new Set<string>();
// This fixture puts a later Meridian episode in Next Up while The Night Watch is in Continue.
const overlapNextEpisode = allTitles.find(title => title.id === 'episode-2-3')!;
function progressRows(): V.Row[] {
  const continuing = allTitles.filter(title => (title.kind === 'movie' || title.kind === 'episode') && !title.watch?.played && (title.watch?.positionSeconds ?? 0) > 0 && !removedContinue.has(title.id));
  const next = faults.overlappingHomeProgress ? [overlapNextEpisode]
    : episodesByShow().map(items => items.find(title => !title.watch?.played)).filter((title): title is V.Title => !!title);
  const resume = faults.overlappingHomeProgress ? continuing.filter(title => title.kind !== 'episode' || title.id === 'episode-1-2') : continuing;
  const row = (id: string, name: string, purpose: V.Row['purpose'], items: V.Title[]): V.Row => ({
    id, name, purpose, receiptToken: '', continuation: 'exhausted',
    items: items.map(title => ({ id: `${id}:${title.id}`, kind: 'title', title, receiptToken: '' })),
  });
  return [
    ...(resume.length ? [row('progress-continue', 'Continue Watching', 'continue', resume)] : []),
    ...(next.length ? [row('progress-next-up', 'Next Up', 'nextUp', next)] : []),
  ];
}
function episodesByShow(): V.Title[][] {
  const grouped = new Map<string, V.Title[]>();
  for (const title of allTitles) if (title.kind === 'episode') {
    const items = grouped.get(title.showId ?? '') ?? [];
    items.push(title); grouped.set(title.showId ?? '', items);
  }
  return [...grouped.values()];
}
/** Signs a media person portrait the same way as video person artwork. */
function signedMediaPortrait(g: Grant, personId: string): V.ArtworkRef {
  const ref = mediaPersonArtwork(personId), token = `${g.id}.${mac(`${g.id}|${ref.kind}|${personId}`)}`;
  return { ...ref, sizes: ref.sizes.map(size => ({ ...size, url: `${size.url}&grant=${token}` })) };
}
/** A title as this viewer sees it (books carry the viewer's reading progress). A server without
 * plugin levels counts an artist's albums alone and sends no per-level counts. */
const feedback = new Map<string, Map<string, { notInterested: boolean; thumbsUp: boolean }>>();
const titleFeedback = (g: Grant, id: string) => feedback.get(g.viewer.id)?.get(id) ?? { notInterested: false, thumbsUp: false };
const notInterested = (g: Grant, id: string) => titleFeedback(g, id).notInterested;
function updateFeedback(g: Grant, id: string, body: Partial<V.WatchRequest>) {
  if (body.notInterested === undefined && body.thumbsUp === undefined) return;
  if (body.notInterested === true && body.thumbsUp === true) fail('request', 'invalid_request', 'Choose one title reaction');
  const feature = capabilities.features.notInterested;
  if (!feature?.available || body.thumbsUp !== undefined && !feature.thumbsUp) fail('request', 'feedback_unavailable', 'Title feedback is unavailable');
  const previous = titleFeedback(g, id);
  const hidden = body.notInterested === true || (body.notInterested !== false && body.thumbsUp !== true && previous.notInterested);
  const up = body.notInterested !== true && (body.thumbsUp ?? previous.thumbsUp);
  const titles = feedback.get(g.viewer.id) ?? new Map();
  if (hidden || up) titles.set(id, { notInterested: hidden, thumbsUp: up });
  else titles.delete(id);
  feedback.set(g.viewer.id, titles);
  feedChanged();
}
const titleRatings: Partial<Record<string, V.TitleRating[]>> = {
  'disc-dvd': [
    { source: 'tomatoes', kind: 'critic', value: 91, scale: 100, state: 'fresh' },
    { source: 'popcorn', kind: 'audience', value: 88, scale: 100, state: 'upright' },
    { source: 'imdb', kind: 'audience', value: 7.6, scale: 10 },
  ],
  // All 6 sources intentionally out of canonical order: verifies sorting + TMDB hiding (>=2 others).
  'title-1-1': [
    { source: 'tmdb', kind: 'audience', value: 8.1, scale: 10 },
    { source: 'letterboxd', kind: 'audience', value: 4.2, scale: 5 },
    { source: 'metacritic', kind: 'critic', value: 83, scale: 100 },
    { source: 'imdb', kind: 'audience', value: 7.8, scale: 10 },
    { source: 'popcorn', kind: 'audience', value: 87, scale: 100, state: 'upright' },
    { source: 'tomatoes', kind: 'critic', value: 92, scale: 100, state: 'fresh' },
  ],
  // Rotten tomato + TMDB (1 other source -> TMDB remains visible).
  'title-1-2': [
    { source: 'tomatoes', kind: 'critic', value: 35, scale: 100, state: 'rotten' },
    { source: 'tmdb', kind: 'audience', value: 6.3, scale: 10 },
  ],
  // Certified Fresh + spilled popcorn + yellow Metacritic (40-60) + Letterboxd.
  'title-1-3': [
    { source: 'tomatoes', kind: 'critic', value: 96, scale: 100, state: 'certified' },
    { source: 'popcorn', kind: 'audience', value: 42, scale: 100, state: 'spilled' },
    { source: 'metacritic', kind: 'critic', value: 54, scale: 100 },
    { source: 'letterboxd', kind: 'audience', value: 3.9, scale: 5 },
  ],
  // Rotten + spilled + low IMDb + red Metacritic (<=39) + hidden TMDB.
  'title-1-5': [
    { source: 'tomatoes', kind: 'critic', value: 24, scale: 100, state: 'rotten' },
    { source: 'popcorn', kind: 'audience', value: 31, scale: 100, state: 'spilled' },
    { source: 'imdb', kind: 'audience', value: 4.6, scale: 10 },
    { source: 'metacritic', kind: 'critic', value: 28, scale: 100 },
    { source: 'tmdb', kind: 'audience', value: 4.9, scale: 10 },
  ],
  // Single-source TMDB only (must show cleanly).
  'title-1-6': [
    { source: 'tmdb', kind: 'audience', value: 7.3, scale: 10 },
  ],
  // TV show with critics, audience, IMDb and green Metacritic.
  'show-meridian': [
    { source: 'tomatoes', kind: 'critic', value: 94, scale: 100, state: 'fresh' },
    { source: 'popcorn', kind: 'audience', value: 89, scale: 100, state: 'upright' },
    { source: 'imdb', kind: 'audience', value: 8.4, scale: 10 },
    { source: 'metacritic', kind: 'critic', value: 79, scale: 100 },
  ],
};
const secondViewerWatch = new Map<string, NonNullable<V.Title['watch']>>();
const secondViewerDefaultWatch = { positionSeconds: 0, played: false, favorite: false, watchlisted: false };
const present = (g: Grant, title: V.Title): V.Title => {
  if (g.viewer.id === 'viewer-second') title = { ...title, watch: secondViewerWatch.get(title.id) ?? secondViewerDefaultWatch };
  const ratings = titleRatings[title.id];
  if (ratings) title = { ...title, ratings };
  const value = title.media ? withReading(g.viewer.id, levelsEnabled || !title.media.childCounts ? title : withoutLevels(title)) : title;
  return capabilities.features.notInterested?.available ? { ...value, watch: {
    positionSeconds: 0, played: false, favorite: false, watchlisted: false, ...value.watch, ...titleFeedback(g, value.id),
  } } : value;
};
function withoutLevels(title: V.Title): V.Title {
  const { childCounts, ...media } = title.media!;
  return { ...title, media: { ...media, childCount: childCounts?.album ?? 0 } };
}
/** A title's children as this server reads them: one child level (`role`, or `level` for a level key), or all of them. */
function childrenFor(id: string, url: URL): V.Title[] {
  const role = url.searchParams.get('role') ?? url.searchParams.get('level') ?? undefined;
  if (!levelsEnabled) return mediaChildren(id).filter(child => !isVideoChild(child));
  return mediaChildren(id, role || undefined);
}
const presentEntry = (g: Grant, entry: V.RowEntry): V.RowEntry => entry.kind === 'title' ? { ...entry, title: present(g, entry.title) } : entry;
/** A row's items' media role, as Ether reads it: the declared role, else the title's kind. */
const roleOf = (title: V.Title) => title.media?.role && title.media.role !== 'item' ? title.media.role : title.kind;
/** A row of titles with Ether's Recommendations presentation (card, role, and any layout, personal, library, experience). */
const titleRow = (id: string, name: string, purpose: V.Row['purpose'], card: V.RowCard, items: V.Title[], more: Pick<V.Row, 'layout' | 'personal' | 'library' | 'experience'> = {}): V.Row[] => items.length ? [{
  id, name, purpose, card, role: roleOf(items[0]!), ...more, receiptToken: '', continuation: 'exhausted', items: items.map(title => ({ id: `${id}:${title.id}`, kind: 'title', title, receiptToken: '' })) }] : [];
const recentFirst = (a: V.Title, b: V.Title) => (b.watch?.lastViewedAt ?? '').localeCompare(a.watch?.lastViewedAt ?? '');
const continueReading = (g: Grant) => mediaGroups.books.map(title => present(g, title))
  .filter(title => !!title.watch?.reading && !title.watch.played && !removedContinue.has(title.id)).sort(recentFirst);
// Audiobooks, their parts and podcast episodes resume; music never enters Continue.
const continueListening = (only?: 'audiobook' | 'podcast') => [...mediaGroups.audiobooks, ...mediaGroups.parts, ...mediaGroups.episodes]
  .filter(title => (!only || title.media?.class === only) && (title.watch?.positionSeconds ?? 0) > 0 && !title.watch?.played && !removedContinue.has(title.id)).sort(recentFirst);
/** Each show's newest episode the viewer has not heard, newest first. */
const newEpisodes = () => mediaGroups.shows.flatMap(show => mediaChildren(show.id).filter(episode => !episode.watch?.played && !(episode.watch?.positionSeconds)).slice(0, 1))
  .sort((a, b) => (b.airDate ?? '').localeCompare(a.airDate ?? ''));
const recentAlbums = () => [...mediaGroups.albums].sort((a, b) => (b.airDate ?? '').localeCompare(a.airDate ?? ''));
function mediaHomeRows(g: Grant): V.Row[] {
  if (!mediaEnabled || labPreset) return [];
  return [...titleRow('media-recent-albums', 'Recently added albums', 'recentlyAdded', 'square', recentAlbums().slice(0, 12)),
    ...titleRow('media-continue-reading', 'Continue reading', 'continue', 'poster', continueReading(g)),
    ...titleRow('media-continue-listening', 'Continue listening', 'continue', 'square', continueListening())];
}
/** A recommended tab's own shelves: Concerts, in 16:9 video cards. Row ids are stable per tab and shelf. */
function concertRows(g: Grant): V.Row[] {
  const shelf = (key: string, name: string, purpose: V.Row['purpose'], items: V.Title[]) => titleRow(`plugin:music:tab:concerts:shelf:${key}`, name, purpose, 'landscape', items.map(title => present(g, title)));
  const all = mediaGroups.concerts;
  return [
    ...shelf('continue', 'Continue watching', 'continue', all.filter(title => (title.watch?.positionSeconds ?? 0) > 0 && !title.watch?.played && !removedContinue.has(title.id)).sort(recentFirst)),
    ...shelf('recent', 'Recently filmed', 'recentlyAdded', [...all].sort((a, b) => (b.airDate ?? '').localeCompare(a.airDate ?? ''))),
    ...shelf('full-length', 'Full-length shows', 'recommendation', all.filter(title => (title.durationSeconds ?? 0) >= 90 * 60)),
    ...shelf('open-air', 'Open-air and on the street', 'collection', all.filter(title => /quay|square|streets|pier|festival/i.test(title.media?.facts?.[0]?.value ?? ''))),
    ...shelf('by-artist', 'From Harbour Brass Collective', 'recommendation', all.filter(title => title.media?.parents?.[0]?.name === 'Harbour Brass Collective')),
  ];
}
function mediaLibraryRows(g: Grant, libraryId: string, tab?: string): V.Row[] {
  if (libraryId === 'music' && tab === 'concerts') return concertRows(g);
  if (libraryId === 'music') {
    const listen = { experience: 'listen' as const };
    // A track list carries only track leaves with a duration and an album or artist parent.
    const leaf = (track: V.Title) => (track.durationSeconds ?? 0) > 0 && !!track.media?.parents?.some(parent => parent.role === 'album' || parent.role === 'artist');
    return [...titleRow('music-jump-back-in', 'Jump back in', 'recentContexts', 'square', recentAlbums().slice(0, 6), { ...listen, personal: true }),
      ...titleRow('music-recent-albums', 'Recently added albums', 'recentlyAdded', 'square', recentAlbums(), listen),
      ...titleRow('music-quick-picks', 'Quick picks', 'recommendation', 'square', mediaGroups.tracks.filter((track, index) => index % 7 === 2 && leaf(track)).slice(0, 8), { ...listen, layout: 'tracks', personal: true }),
      ...titleRow('music-liked', 'Liked albums', 'liked', 'square', recentAlbums().slice(6, 12), { ...listen, personal: true }),
      ...titleRow('music-artists', 'Artists to explore', 'recommendation', 'round', mediaGroups.artists, listen)];
  }
  if (libraryId === 'books') return [...titleRow('books-continue', 'Continue reading', 'continue', 'poster', continueReading(g)),
    ...titleRow('books-series', 'Series to start', 'recommendation', 'poster', mediaGroups.series),
    ...titleRow('books-standalone', 'Standalone reads', 'collection', 'poster', mediaGroups.books.filter(book => !book.media?.parents?.length).map(book => present(g, book)))];
  if (libraryId === 'photos') return titleRow('photos-recent', 'Recent photos', 'recentlyAdded', 'square', mediaGroups.photos);
  if (libraryId === 'podcasts') return [...titleRow('podcasts-continue', 'Continue listening', 'continue', 'square', continueListening('podcast')),
    ...titleRow('podcasts-new', 'New episodes', 'recentlyReleased', 'square', newEpisodes()),
    ...titleRow('podcasts-shows', 'Your shows', 'collection', 'square', mediaGroups.shows)];
  return [...titleRow('audiobooks-continue', 'Continue listening', 'continue', 'square', continueListening('audiobook')),
    ...titleRow('audiobooks-recent', 'Recently added', 'recentlyAdded', 'square', [...mediaGroups.audiobooks].sort((a, b) => (b.year ?? 0) - (a.year ?? 0)))];
}
/** Playlist members: playable leaves of a media container (an album's tracks, an artist's albums). */
function mediaLeaves(title: V.Title): V.Title[] {
  if (audioSourceFor(title.id)) return [title];
  // Books are read, not played: they join no playlist.
  return mediaChildren(title.id).flatMap(mediaLeaves);
}
function recordListening(session: Session, title: V.Title, ended: boolean): void {
  const position = session.plan.positionSeconds ?? 0, finished = ended || position >= (session.plan.durationSeconds ?? 0) - 1;
  const watch = title.watch ?? { positionSeconds: 0, played: false, favorite: false, watchlisted: false };
  // Tracks never store a resume point; audiobooks and parts do, as video.
  title.watch = { ...watch, positionSeconds: finished || title.media?.role === 'track' ? 0 : position,
    played: title.media?.role === 'track' ? watch.played || finished : finished, lastViewedAt: new Date().toISOString() };
  viewer.policyRevision = `mock-${++viewerRevision}`;
  feedChanged();
}
function recordPlayback(session: Session, ended: boolean): void {
  const media = session.plan.titleId ? findMediaTitle(session.plan.titleId) : undefined;
  if (media) return recordListening(session, media, ended);
  const title = allTitles.find(value => value.id === session.plan.titleId);
  if (!title) return;
  const position = session.plan.positionSeconds ?? 0;
  const finished = ended || position >= (title.durationSeconds ?? fixtureDurationSeconds) - 1;
  title.watch = { ...(title.watch ?? { favorite: false, watchlisted: false }), positionSeconds: finished ? 0 : position, played: finished };
  viewer.policyRevision = `mock-${++viewerRevision}`;
  feedChanged();
}
const squareCollections: V.Row = {
  id: 'square-collections', name: 'Square collections', purpose: 'collection', role: 'collection',
  card: 'square', receiptToken: '', continuation: 'exhausted',
  items: rows.filter(row => row.purpose === 'collection').slice(0, 3).map(row => {
    const art = artwork(`square-collection-${row.id}`);
    return {
      id: `square-collections:${row.id}`, kind: 'collection', targetId: row.id, name: row.name,
      itemCount: row.items.length, receiptToken: '',
      artwork: [{ ...art, sizes: art.sizes.map(size => ({ ...size, height: size.width })) }],
    };
  }),
};
const networkCards = [
  { name: 'Harbor TV', logo: 'network-harbor', brandColor: '#243b67', logoIsWordmark: true },
  { name: 'Summit Channel', logo: 'network-summit', brandColor: '#492751', logoIsWordmark: false },
  { name: 'Daybreak', brandColor: '#ffc65c', logoIsWordmark: false },
  { name: 'AstrophotographyNetwork', brandColor: '#273c60', logoIsWordmark: false },
].map(({ name, logo, brandColor, logoIsWordmark }, index): Extract<V.RowEntry, { targetId: string }> => {
  const id = '0000000000000001' + (6_850_000_000_000_000 + index).toString(16).padStart(16, '0');
  const width = logoIsWordmark ? 640 : 256;
  return { id, kind: 'collection', targetId: id, name, receiptToken: '', brandColor, logoIsWordmark,
    artwork: logo ? [{ id: logo, tag: logo, kind: 'logo', sizes: [{ width, height: logoIsWordmark ? 240 : width,
      url: `/vela/v0/artwork/${logo}?kind=logo&width=${width}` }] }] : [] };
});
const networks: V.Row = {
  id: 'home-networks', name: 'Networks', purpose: 'collection', role: 'collection', card: 'poster',
  receiptToken: '', continuation: 'exhausted', items: networkCards,
};
function networkPage(g: Grant, card: typeof networkCards[number]): V.CollectionPage {
  const source = rows.find(row => row.id === 'row-2')!;
  const ranked = boundRow(g, source).items.filter(item => item.kind === 'title')
    .slice(networkCards.indexOf(card), networkCards.indexOf(card) + 8).map(item => ({ ...item, receiptToken: '' }));
  return {
    collection: { id: card.id, kind: 'collection', name: card.name, summary: '', artwork: card.artwork },
    rows: [{ id: 'network-trending', name: `Trending on ${card.name}`, presentation: 'ranked', role: 'movie',
      items: ranked, receiptToken: '', continuation: 'exhausted' }],
    seeAll: { href: `/vela/v0/collections/${card.id}` },
  };
}

const collectionBrowse: V.LibraryBrowseOptions = {
  sorts: (['server', 'title', 'added', 'released', 'year', 'rating', 'duration', 'popularity', 'lastViewed'] as const)
    .map(id => ({ id, directions: ['asc', 'desc'] })),
  defaultSort: 'server',
  defaultDirection: 'asc',
};
const fixtureAddedOrder = new Map(allTitles.map((title, index) => [title.id, index]));
type TitleEntry = Extract<V.RowEntry, { kind: 'title' }>;

function collectionItems(items: TitleEntry[], sort: V.LibrarySort, direction: string): TitleEntry[] {
  if (sort === 'server') return direction === 'desc' ? [...items].reverse() : items;
  const numericValue = (title: V.Title): number => {
    switch (sort) {
      case 'added': return fixtureAddedOrder.get(title.id) ?? 0;
      case 'year': return title.year ?? 0;
      case 'rating': {
        const rating = title.ratings?.find(value => value.kind === 'audience');
        return rating ? rating.value / rating.scale : 0;
      }
      case 'duration': return title.durationSeconds ?? 0;
      case 'popularity': return title.ratings?.find(value => value.kind === 'audience')?.votes ?? 0;
      default: return 0;
    }
  };
  return [...items].sort((a, b) => {
    const aViewed = a.title.watch?.lastViewedAt;
    const bViewed = b.title.watch?.lastViewedAt;
    if (sort === 'lastViewed' && !!aViewed !== !!bViewed) return aViewed ? -1 : 1;
    const order = sort === 'title' ? byTitle(a, b)
      : sort === 'released' ? (a.title.airDate ?? '').localeCompare(b.title.airDate ?? '')
      : sort === 'lastViewed' ? (aViewed ?? '').localeCompare(bViewed ?? '')
      : numericValue(a.title) - numericValue(b.title);
    return (order || a.id.localeCompare(b.id)) * (direction === 'desc' ? -1 : 1);
  });
}

/** A watchlist title is waiting when its release is still in the future, ready otherwise. */
export function watchlistAvailability(title: V.Title, now = Date.now()): V.WatchlistAvailability {
  return title.airDate && Date.parse(title.airDate) > now ? 'waiting' : 'available';
}
function watchlistRows(): V.Row[] {
  const items = allTitles.filter(title => title.watch?.watchlisted)
    .sort((a, b) => (watchlistedAt.get(b.id) ?? 0) - (watchlistedAt.get(a.id) ?? 0))
    .map(title => ({ id: title.id, kind: 'title' as const, title, receiptToken: '' }));
  return items.length ? [{ id: 'watchlist', name: 'Watchlist', purpose: 'watchlist', items, receiptToken: '', continuation: 'exhausted' }] : [];
}
const watchlistedAt = new Map<string, number>();
let watchlistOrder = 0;
function homeScope(g: Grant) { return `${viewer.policyRevision}:${mac(JSON.stringify([featuredTitles.map(t => t.id), progressRows(), rows, mediaHomeRows(g), squareCollections, networks]))}`; }
function homeRow(g: Grant, row: V.Row, url: URL): V.Row {
  const source = row.purpose === 'continue' ? { ...row, items: row.items.filter(item => item.kind !== 'title' || !removedContinue.has(item.title.id)) } : row;
  const bound = boundRow(g, source);
  return { ...bound, ...page(bound.items, url, g, `home-items:${row.id}:${homeScope(g)}`, 20) };
}
/**
 * Ether re-mints a viewer's row ids when the feed recomputes (playback, a watch change): a row's
 * id carries the row-view snapshot it was read in, and its opaque `key` stays the same. An id
 * from an older snapshot answers 409 cursor_expired; an id it never minted, 404.
 */
let rowSnapshot = 1;
let remintObservation: { oldRowId: string; conflicts: number; staleReads: number; recovered: boolean } | undefined;
const feedChanged = () => { rowSnapshot++; };
const minted = (row: V.Row, key = row.id, snapshot = rowSnapshot): V.Row => ({ ...row, id: `${row.id}~${snapshot}`, key });
/** The row a wire id names, by its base id; a superseded snapshot is refused. */
function mintedRow(id: string, candidates: V.Row[]): V.Row {
  const at = id.lastIndexOf('~'), base = at < 0 ? id : id.slice(0, at), snapshot = at < 0 ? '' : id.slice(at + 1);
  const row = candidates.find(r => r.id === base);
  if (!row) fail('not-found', 'row_not_found', 'Row not found');
  if (snapshot !== String(rowSnapshot)) {
    if (remintObservation?.oldRowId === id) remintObservation.conflicts++;
    fail('conflict', 'cursor_expired', 'Refresh from first page');
  }
  return row;
}
const labRows: V.Row[] = [
  ['Trending Now', 30], ['Top 10 on Ether On Air Lab Today', 10], ['New & Noteworthy', 17],
  ['Acclaimed Thrillers', 30], ['Acclaimed Romances', 30], ['Acclaimed History', 30],
  ['Under 100 Minutes', 30], ['Top Rated', 19],
].map(([name, count], i) => ({ ...rows[i % rows.length]!, id: `lab-row-${i}`, name: name as string,
  presentation: i === 1 ? 'ranked' : undefined, items: Array.from({ length: count as number }, (_, n) => {
    const title = titles.filter(t => t.kind === 'movie')[(i * 17 + n) % titles.filter(t => t.kind === 'movie').length]!;
    return { id: `lab-${i}-${n}`, kind: 'title' as const, title, receiptToken: '' };
  }), continuation: 'exhausted' as const }));
const labHomeRows: V.Row[] = [
  { ...labRows[0]!, id: 'lab-home-continue', name: 'Continue Watching', purpose: 'continue', items: labRows[0]!.items.slice(0, 1) },
  { ...labRows[1]!, id: 'lab-home-top10', name: 'Top 10', items: labRows[1]!.items.slice(0, 8) },
  { ...labRows[2]!, id: 'lab-home-new', items: labRows[0]!.items.slice(0, 20) },
  { ...labRows[3]!, id: 'lab-home-because', name: 'Because You Watched…', items: labRows[3]!.items.slice(0, 12) },
  { ...labRows[0]!, id: 'lab-home-trending', items: labRows[0]!.items.slice(0, 20) },
];
/** Home's page in order: progress rows, media rows, the catalogue's rows, and a plugin's surface
 * row where the page places it (after Top 10), as Ether lists them. */
function homeRows(g: Grant, url: URL, surfaces: V.SurfaceRow[] = [], snapshot = rowSnapshot): V.Page<V.Row | V.SurfaceRow> {
  const ordered: (V.Row | V.SurfaceRow)[] = [...watchlistRows(), ...progressRows(), ...mediaHomeRows(g), ...discRows, ...rows, squareCollections, ...onNowRows, networks];
  const top = ordered.findIndex(row => row.id === 'row-top10');
  ordered.splice(top + 1, 0, ...surfaces);
  const result = page(labPreset ? [...discRows, ...labHomeRows] : ordered, url, g, `home-rows:${homeScope(g)}:${surfaces.map(row => row.id).join(',')}`, labPreset ? 5 : 2);
  const firstItems = new URL(url); firstItems.search = '';
  return { ...result, items: result.items.map(row => 'kind' in row ? row : minted(homeRow(g, row, firstItems), row.id, snapshot)) };
}
function fixtureJson(data: unknown) {
  return JSON.stringify(data, rasterArtwork ? (key, value: unknown) =>
    key === 'url' && typeof value === 'string' && value.startsWith('/vela/v0/artwork/')
      ? `${value}${value.includes('?') ? '&' : '?'}raster=1`
      : value : undefined);
}

function cached(req: Request, data: unknown, scope: string): Response {
  const body = fixtureJson(data), etag = `"${mac(scope + body)}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, max-age=0, must-revalidate', Vary: 'Authorization, X-Vela-Device-Id', 'Content-Type': 'application/json' };
  return new Response(req.headers.get('if-none-match') === etag ? null : body, { status: req.headers.get('if-none-match') === etag ? 304 : 200, headers });
}
const json = (data: unknown) => rasterArtwork
  ? new Response(fixtureJson(data), { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' } })
  : Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
// VELA_MOCK_COLD=1: a title's first detail read is partial (its extras still being made), as
// Ether answers a title it is still filling: pending parts, refreshAfterMs, never cached.
const coldServed = new Set<string>();
function coldTitle(id: string): boolean {
  if (process.env.VELA_MOCK_COLD !== '1' || coldServed.has(id)) return false;
  coldServed.add(id);
  return true;
}
// Opt-in title detail responses for the plugin guide release regression and lab checks.
const titleGuideReadyAt = new Map<string, number>();

function titleGuideFixtureMode(mode: number, titleId: string, grantId: string): number {
  if (titleId === 'title-1-1') return mode === 6 ? 2 : mode;
  if (mode !== 6 || titleId !== 'title-1-2') return 0;
  // A second title lets a lab device open the warm sheet, then visit a cold title in the same session.
  const now = Date.now();
  const readyAt = titleGuideReadyAt.get(grantId) ?? now + 3000;
  titleGuideReadyAt.set(grantId, readyAt);
  return now < readyAt ? 1 : 2;
}

function mockTitleGuide(mode: number): Pick<V.TitleDetail, 'titleDetails' | 'titleDetailsPending' | 'refreshAfterMs'> {
  if (mode === 1) return { titleDetailsPending: true, refreshAfterMs: 800 };
  if (mode === 3) return {};
  const prefix = 'fixture-key-'.repeat(4);
  const first = { text: 'The pilot returns.', spoiler: true };
  const second = { text: 'The antenna is destroyed.', spoiler: true };
  return {
    ...(mode === 5 ? { titleDetailsPending: true, refreshAfterMs: 1600 } : {}),
    titleDetails: [{
      key: prefix + 'first', title: 'Mock plugin guide', updatedAt: '2026-12-14T12:00:00Z',
      categories: [
        { key: 'severity', name: 'Language', severity: 'Mild' },
        { key: prefix + 'story', name: 'Story', items: [
          { text: 'A long plain description of the launch and the events leading up to it. '.repeat(3) },
          ...(mode === 4 ? [second, { text: 'The signal is a decoy.', spoiler: true }] : [first, second]),
        ] },
        { key: prefix + 'action', name: 'Action', items: [{ text: 'A loud launch.' }] },
      ],
    }, {
      key: prefix + 'second', title: 'Second mock plugin guide',
      categories: [{ key: 'severity', name: 'Sound', severity: 'Quiet' }],
    }],
  };
}

const partial = (data: unknown) => Response.json(data, { headers: { 'Cache-Control': 'private, no-store', ETag: `W/"partial-${Date.now()}"` } });
interface Pairing { device: V.Device; code: string; expires: number; approved: boolean; result?: V.Tokens }
const devices = new Map<string, Pairing>(), quick = new Map<string, Pairing>(), webCodes = new Map<string, number>();
const idempotency = new Map<string, { body: string; response: Promise<Response>; expires: number }>();
const clearedVersionChoices = new Set<string>();
const preparedVersions = new Set<string>();
const versionId = (titleId: string, slot: string) => `${titleId}-0000-4000-8000-${slot.padStart(12, '0')}`;
function versionsFor(titleId: string, owner: string): V.TitleVersions {
  const title = allTitles.find(candidate => candidate.id === titleId);
  if (!title) fail('not-found', 'title_not_found', 'Title not found');
  if (!['movie', 'episode'].includes(title.kind)) fail('request', 'not_playable', 'Versions are available for movies and episodes');
  if (titleId === multiDiscVersions.titleId) return multiDiscVersions;
  if (faults.audioLanguageVersions && titleId === 'episode-1-3') {
    // Ether rc.75 cold resolver: Auto carries the probed facts and the language slot is unselected.
    const auto: V.VersionItem = { id: 'ether-slot:v1:eyJrIjoiYXV0byJ9', label: 'Auto', recommended: true,
      availability: 'fetch', resolution: '720p', dynamicRange: 'sdr', videoCodec: 'h264', source: 'WEB-DL',
      audio: { codec: 'aac', channels: '2.0' }, languages: ['en'], durationSeconds: fixtureDurationSeconds };
    const english: V.VersionItem = { id: 'ether-slot:v1:eyJrIjoibGFuZ3VhZ2UiLCJsIjoiZW5nbGlzaCJ9',
      label: 'English version', availability: 'fetch', resolution: '4K', recommended: false };
    return { titleId, selectedVersionId: auto.id, versions: [auto, english] };
  }
  const cold = titleId === 'title-1-3';
  const remembered = !clearedVersionChoices.has(`${owner}:${titleId}`) && (titleId === 'title-1-1' || title.kind === 'episode');
  const pinned = titleId === 'title-1-2';
  const auto: V.VersionItem = { id: versionId(titleId, '0'), label: 'Auto', recommended: !remembered && !pinned, availability: 'instant' };
  const full: V.VersionItem[] = cold ? [
    auto,
    { id: versionId(titleId, '1'), label: '4K Remux', recommended: false, availability: 'instant' },
    { id: versionId(titleId, '2'), label: '1080p WEB-DL', recommended: false, availability: 'cached' },
  ] : [
    auto,
    { id: versionId(titleId, '1'), label: '4K Dolby Vision Remux · TrueHD Atmos 7.1', recommended: true, ...(remembered ? { remembered: true as const } : {}), ...(pinned ? { pinned: true as const } : {}), resolution: '4K', dynamicRange: 'dv', videoCodec: 'hevc', audio: { codec: 'truehd', channels: '7.1', atmos: true }, source: 'Remux', edition: 'Theatrical', sizeBytes: 67_800_000_000, languages: ['English'], availability: 'instant' },
    { id: versionId(titleId, '2'), label: '1080p WEB-DL · DD+ 5.1', recommended: false, resolution: '1080p', dynamicRange: 'sdr', videoCodec: 'h264', audio: { codec: 'eac3', channels: '5.1' }, source: 'WEB-DL', sizeBytes: 8_400_000_000, languages: ['English', 'French'], availability: 'cached' },
    { id: versionId(titleId, '3'), label: '4K HDR10 Blu-ray · DTS-HD MA 5.1', recommended: false, resolution: '4K', dynamicRange: 'hdr10', videoCodec: 'hevc', audio: { codec: 'dts', channels: '5.1' }, source: 'Blu-ray', sizeBytes: 43_200_000_000, availability: 'fetch', note: 'Stored in the archive' },
    { id: versionId(titleId, '4'), label: 'Director’s Cut · 1080p', recommended: false, resolution: '1080p', source: 'Local', edition: 'Director’s Cut', availability: 'unavailable',
      sourceAvailability: 'cached', deliveryEligibility: 'ineligible', unavailableReason: 'no_compatible_path' },
  ];
  const selected = remembered || pinned ? full[1]!.id : auto.id;
  // Opt in for manual 3D coverage so existing release recordings see the same version menus.
  if (process.env.VELA_MOCK_STEREO3D === '1' && titleId === 'title-1-1') {
    const label = '3D · Half Top/Bottom · 4K · Extended · 123 GB';
    full.push({ id: versionId(titleId, '5'), label, releaseName: label, recommended: false,
      availability: 'fetch', resolution: '4K', dynamicRange: 'sdr', edition: 'Extended', sizeBytes: 132_297_366_000,
      stereo3d: { layout: 'top-bottom', packing: 'half' } });
  }
  return { titleId, selectedVersionId: selected, ...(remembered ? { rememberedChoice: { scope: title.kind === 'episode' ? 'show' as const : 'title' as const, active: true, label: full[1]!.label } } : {}), versions: full };
}
interface MockPlaylist { id: string; name: string; summary?: string; smart: boolean; updatedAt: string; entries: { entryId: string; titleId: string }[] }
const playlists: MockPlaylist[] = [
  { id: 'playlist-weekend', name: 'Weekend watch', smart: false, updatedAt: new Date().toISOString(), entries: [
    { entryId: 'entry-weekend-1', titleId: titles[0]!.id }, { entryId: 'entry-weekend-2', titleId: titles[1]!.id },
  ] },
  { id: 'playlist-smart', name: 'Recently added', smart: true, updatedAt: new Date().toISOString(), entries: [
    { entryId: 'entry-smart-1', titleId: titles[2]!.id },
  ] },
];
// VELA_MOCK_PLAYLIST_TRACKS=<track id>,…: a music playlist, "Evening Drive" (parity captures of a playlist page).
if (process.env.VELA_MOCK_PLAYLIST_TRACKS) playlists.push({ id: 'playlist-evening-drive', name: 'Evening Drive', summary: 'Windows down, the long way home.', smart: false,
  updatedAt: new Date(Date.parse(process.env.VELA_MOCK_NOW ?? '') || Date.now()).toISOString(),
  entries: process.env.VELA_MOCK_PLAYLIST_TRACKS.split(',').filter(Boolean).map((titleId, n) => ({ entryId: `entry-evening-drive-${n + 1}`, titleId })) });
if (process.env.VELA_MOCK_NOW) for (const value of playlists) value.updatedAt = new Date(Date.parse(process.env.VELA_MOCK_NOW) || Date.now()).toISOString();
function playlistArtwork(g: Grant, titleId: string): V.ArtworkRef {
  const media = findMediaTitle(titleId);
  if (media) return media.artwork[0] ?? mediaArtwork(media.id, 'square');
  return signedArtwork(g, titleId, 'poster');
}
const playlistCard = (g: Grant, value: MockPlaylist): V.PlaylistCard => ({ id: value.id, kind: 'playlist', name: value.name,
  ...(value.summary ? { summary: value.summary } : {}),
  artwork: value.entries[0] ? [playlistArtwork(g, value.entries[0].titleId)] : [], itemCount: value.entries.length,
  smart: value.smart, updatedAt: value.updatedAt });
function playlistTitles(ids: string[]): V.Title[] {
  const result: V.Title[] = [];
  for (const id of ids) {
    const media = findMediaTitle(id);
    if (media) { result.push(...mediaLeaves(media)); continue; }
    const title = allTitles.find(item => item.id === id);
    if (!title) fail('not-found', 'not_found', 'Title not found');
    if (title.kind === 'movie' || title.kind === 'episode') result.push(title);
    else if (title.kind === 'show') result.push(...allTitles.filter(item => item.kind === 'episode' && item.showId === title.id));
    else if (title.kind === 'season') result.push(...allTitles.filter(item => item.kind === 'episode' && item.showId === title.showId && item.seasonNumber === title.seasonNumber));
    else unprocessable('unsupported_kind', 'Unsupported playlist title kind');
  }
  return result;
}
function unprocessable(code: string, message: string): never {
  throw Response.json({ error: { class: 'request', code, message, retry: { allowed: false } } } satisfies V.ErrorResponse,
    { status: 422, headers: { 'Cache-Control': 'no-store' } });
}
function applyWatchChange(watch: V.WatchState, body: Partial<V.WatchRequest>): void {
  if (typeof body.played === 'boolean') {
    watch.played = body.played;
    watch.positionSeconds = 0;
    delete watch.reading;
  }
  for (const key of ['favorite', 'watchlisted'] as const) {
    if (typeof body[key] === 'boolean') watch[key] = body[key];
  }
}

function revoke(g: Grant) { g.revoked = true; closeViewerDiscs(g.id); for (const p of previewSessions.values()) if (p.owner === g.id) p.ended = true; for (const s of sessions.values()) if (s.owner === g.id) { for (const close of s.listeners.values()) close(); s.listeners.clear(); } }
const plexSelections = new Map<string, { expires: number; deviceId: string; old?: Grant; consumed: boolean; attempts: number }>();
const plexProfiles: V.PlexHomeProfile[] = [
  { id: 'owner', name: 'Demo Owner', protected: true, avatarUrl: '/vela/v0/images/plexavatar-owner' },
  { id: 'kids', name: 'Kids', protected: false, restricted: true, avatarUrl: '/vela/v0/images/plexavatar-kids' },
];
if (process.env.VELA_MOCK_PLEX_HOME === 'large') {
  const names = ['samplelonghandle', 'Quinn Alexander Montgomery', 'Jordan Lee', 'Riley Singh', 'Casey Taylor', 'Robin Kim', 'Morgan Garcia',
    'Sam Rivera', 'Taylor Brooks', 'Jamie Patel', 'Sasha Wilson', 'Quinn Park', 'Avery Martin', 'Cameron Reyes',
    'Devon Ellis', 'Drew Ortega', 'Emery Wang', 'Hayden Rossi', 'Ren Diaz', 'unbrokenhandle'.repeat(5)];
  plexProfiles.push(...names.map((name, index) => ({ id: `guest-${index + 1}`, name, protected: false })));
}

function plexSelection(deviceId: string, old?: Grant): V.PlexHomeSelection {
  const selectionToken = crypto.randomUUID(), expires = Date.now() + 300000;
  plexSelections.set(selectionToken, { expires, deviceId, old, consumed: false, attempts: 0 });
  return { selectionToken, expiresAt: new Date(expires).toISOString(), profiles: plexProfiles };
}
function currentSession(id: string, g: Grant): Session { const s = sessions.get(id); if (!s || s.owner !== g.id || s.expires <= Date.now()) fail('not-found', 'session_not_found', 'Session not found'); return s; }

function profileAvatar(id: string): V.ArtworkRef {
  return { id, kind: 'person', tag: '1', sizes: [{ width: 240, height: 240, url: `/vela/v0/images/plexavatar-${id}` }] };
}
const protectedGroupProfile = { id: 'viewer-second', name: 'Second Viewer', initials: 'SV', pinRequired: true, avatar: profileAvatar('viewer-second') };
const libraryGroupProfile = { id: 'viewer-library', name: 'Library Viewer', initials: 'LV', pinRequired: false, avatar: profileAvatar('viewer-library') };
const outsiderProfile = { id: 'viewer-outsider', name: 'Outside Viewer', initials: 'OV', pinRequired: false, avatar: profileAvatar('viewer-outsider') };

function profileChoices(grant: Grant): V.ProfileChoices {
  const demo = { id: viewer.id, name: viewer.name, initials: 'DV', pinRequired: false, avatar: profileAvatar(viewer.id) };
  const anchor = grant.anchor ?? grant.viewer.id;
  const groups = [
    [demo, protectedGroupProfile],
    ...(faults.profileGroups > 1 ? [[demo, libraryGroupProfile]] : []),
  ];
  const active = [demo, protectedGroupProfile, libraryGroupProfile, outsiderProfile].find(profile => profile.id === grant.viewer.id)
    ?? { ...grant.viewer, initials: '', pinRequired: false };
  const switchable = [demo, protectedGroupProfile, libraryGroupProfile].filter(candidate =>
    candidate.id !== active.id && (candidate.id === anchor || groups.some(group =>
      [anchor, active.id, candidate.id].every(id => group.some(profile => profile.id === id)))));
  return { active, switchable };
}

async function api(req: Request, url: URL, body: any): Promise<Response> {
  const libraries = withPluginLibrarySearch(baseLibraries);
  let visibleLibraries = baseVisibleLibraries === baseLibraries ? libraries : withPluginLibrarySearch(baseVisibleLibraries);
  const path = url.pathname.replace(/^\/vela\/v0/, ''), method = req.method;
  if (method === 'GET' && path === '/capabilities') {
    const viewerGrant = req.headers.has('authorization') ? authenticate(req) : undefined;
    const enroll = capabilities.plexHomeProfiles && process.env.VELA_MOCK_PLEX_ENROLL === '1';
    return cached(req, { ...capabilities, ...(enroll ? { plexHomeProfileEnroll: true } : {}),
      features: { ...capabilities.features, downloads: downloadFeature(viewerGrant?.viewer.id),
        ...(viewerGrant && faults.profileGroups ? { profileSwitching: yes } : {}),
        ...(discMenusEnabled && faults.discHDMVOnly ? { discMenus: { ...discMenusFeature, formats: ['hdmv'] } } : {}) } }, viewerGrant?.id ?? 'public');
  }
  if (method === 'GET' && path === '/appearance') return cached(req, appearance(), 'public');
  if (method === 'POST' && path === '/auth/plex') {
    // VELA_MOCK_PLEX_ANY=1 (a hosted design preview): any Plex account that completed a real plex.tv
    // link signs in as the demo viewer, so the whole Plex flow can be walked with a real account.
    const approved = body.plexToken === 'mock-plex-approved' || (process.env.VELA_MOCK_PLEX_ANY === '1' && typeof body.plexToken === 'string' && body.plexToken.length > 0);
    if (!approved) fail('policy', 'not_shared', 'This Plex account does not have a server share');
    if (capabilities.plexHomeProfiles && body.selectProfile === true) return json(plexSelection(body.device?.id));
    return json(issue(body.device));
  }
  if (method === 'POST' && path === '/auth/plex/profiles/challenge') {
    if (!capabilities.plexHomeProfiles) fail('request', 'unsupported', 'Plex Home profiles are unavailable', {}, 404);
    if (!body.device?.id) fail('request', 'device_required', 'A device id is required');
    return json(plexSelection(body.device?.id, authenticate(req)));
  }
  if (method === 'POST' && (path === '/auth/plex/profile' || path === '/auth/plex/profile/enroll')) {
    const enroll = path.endsWith('/enroll');
    if (enroll && (!capabilities.plexHomeProfiles || process.env.VELA_MOCK_PLEX_ENROLL !== '1')) {
      fail('request', 'unsupported', 'Plex Home enrollment is unavailable', {}, 404);
    }
    const selection = plexSelections.get(body.selectionToken);
    if (!selection || selection.expires <= Date.now()) fail('conflict', 'selection_expired', 'This profile selection expired', {}, 410);
    if (selection.consumed) fail('conflict', 'selection_consumed', 'This profile selection was already used');
    if (!body.device?.id || body.device.id !== selection.deviceId) fail('policy', 'selection_device_mismatch', 'This profile selection belongs to another device');
    if (enroll && (authenticate(req) !== selection.old || req.headers.get('X-Vela-Device-Id') !== selection.deviceId
      || body.profileId === selection.old?.viewer.id)) fail('policy', 'profile_ineligible', 'This profile is unavailable');
    const profile = plexProfiles.find(value => value.id === body.profileId);
    if (!profile) fail('policy', 'profile_ineligible', 'This profile is unavailable');
    if (profile.protected && selection.attempts >= 5) { selection.consumed = true; fail('capacity', 'rate_limited', 'Too many PIN attempts; start again', {}, 429); }
    if (profile.protected) selection.attempts++;
    if (profile.id === 'owner' && body.pin !== '1234') fail('auth', 'invalid_pin', 'Incorrect PIN');
    selection.consumed = true;
    const issued = issue(body.device, { id: profile.id, name: profile.name });
    if (selection.old && !enroll) revoke(selection.old);
    return json(issued);
  }
  if (method === 'POST' && path === '/auth/sign-in') {
    if (body.password !== 'vela') fail('auth', 'invalid_credentials', 'Invalid sign-in');
    if (body.username === 'demo') return json(issue(body.device));
    if (faults.profileGroups && body.username === 'outsider') return json(issue(body.device, outsiderProfile));
    if (faults.profileGroups && body.username === 'second-viewer') fail('policy', 'pin_required', 'Use the profile picker.');
    if (body.username === 'second-viewer') return json(issue(body.device, { id: 'viewer-second', name: 'Second Viewer' }));
    fail('auth', 'invalid_credentials', 'Invalid sign-in');
  }
  if (method === 'POST' && path === '/auth/refresh') {
    if (faults.refreshStallMs > 0) await Bun.sleep(Math.min(faults.refreshStallMs, 600_000));
    if (Date.now() < refreshFailureUntil) refreshFailure();
    if (process.env.VELA_MOCK_KEEP_SESSIONS === '1' && body.refreshToken && body.device?.id && !refresh.has(body.refreshToken)) {
      const kept = access.get(issue({ id: body.device.id, name: 'Kept device', platform: 'web', appVersion: '0.1' }).accessToken)!;
      refresh.delete(kept.refresh); kept.refresh = body.refreshToken; refresh.set(kept.refresh, kept);
    }
    const g = refresh.get(body.refreshToken); if (!g || g.revoked || g.device.id !== body.device?.id) fail('auth', 'invalid_refresh', 'Refresh invalid');
    access.delete(g.access); refresh.delete(g.refresh); g.access = crypto.randomUUID(); g.refresh = crypto.randomUUID(); g.expires = Date.now() + 3600000; access.set(g.access, g); refresh.set(g.refresh, g); return json(tokens(g));
  }
  if (method === 'POST' && path === '/auth/web-code/redeem') {
    const id = body.device?.id;
    if (typeof id !== 'string' || id.length < 16 || id.length > 128) fail('auth', 'invalid_device', 'Device id must be 16–128 characters');
    const expiry = webCodes.get(body.code);
    if (!expiry || expiry <= Date.now()) fail('auth', 'invalid_web_code', 'Code expired or consumed');
    webCodes.delete(body.code);
    return json(issue(body.device));
  }
  if (method === 'POST' && ['/auth/device', '/auth/quick-connect'].includes(path)) {
    if (!body.device?.id) fail('request', 'device_required', 'Device required');
    const id = crypto.randomUUID(), code = crypto.randomUUID().slice(0, 8).toUpperCase(), expires = Date.now() + 600000;
    const pairing: Pairing = { device: body.device, code, expires, approved: false };
    (path.endsWith('/device') ? devices : quick).set(id, pairing);
    return json(path.endsWith('/device') ? { deviceCode: id, userCode: code, verificationUrl: '/vela/pair', expiresAt: new Date(expires).toISOString(), pollIntervalSeconds: 3 } : { secret: id, code, expiresAt: new Date(expires).toISOString(), pollIntervalSeconds: 3 });
  }
  if (method === 'POST' && ['/auth/device/poll', '/auth/quick-connect/poll'].includes(path)) {
    const p = (path.includes('/device/') ? devices : quick).get(body.deviceCode ?? body.secret);
    if (!p || p.expires < Date.now()) return json({ status: 'expired' });
    if (p.device.id !== body.device?.id) fail('auth', 'device_mismatch', 'Device mismatch');
    if (!p.approved) return json({ status: 'pending' });
    p.result ??= issue(p.device); return json({ status: 'approved', tokens: p.result });
  }
  if (method === 'POST' && path === '/negotiate') {
    if (faults.unsupportedClientBuild) fail('request', 'unsupported_client_build', 'unsupported client build');
    if (!body.client?.device?.id || !body.client?.protocolVersions?.includes(0)) fail('request', 'unsupported_version', 'Protocol v0 and device required');
    if (req.headers.has('authorization')) { const grant = authenticate(req); grant.client = body.client; }
    return json({ capabilities, client: body.client });
  }
  const g = authenticate(req);
  if (path === '/profiles' || path === '/profiles/switch') {
    if (!faults.profileGroups) fail('not-found', 'not_found', 'Profile switching is unavailable.');
    const choices = profileChoices(g);
    if (method === 'GET' && path === '/profiles') return json(choices);
    if (method === 'POST' && path === '/profiles/switch') {
      const target = choices.switchable.find(profile => profile.id === body.profileId);
      if (!target) fail('policy', 'forbidden', 'This profile is unavailable.');
      if (target.pinRequired && !body.pin) fail('policy', 'pin_required', 'Enter this profile’s PIN.');
      if (target.pinRequired && body.pin !== '1234') fail('policy', 'pin_incorrect', 'That PIN is incorrect.');
      const next = issue(g.device, { id: target.id, name: target.name }, g.anchor ?? g.viewer.id);
      revoke(g);
      return json(next);
    }
  }
  if (faults.profileGroups && g.viewer.id === protectedGroupProfile.id) {
    visibleLibraries = visibleLibraries.filter(library => library.kind !== 'shows');
  }
  if (counterEnabled && path === `/titles/${counterTitle.id}` && method === 'GET') {
    return cached(req, { title: counterTitleFor(g.viewer.id), canPlay: false, extras: [], cast: [], chapters: [] } satisfies V.TitleDetail, g.id);
  }
  if (counterEnabled && path === `/titles/${counterTitle.id}/launch` && method === 'POST') {
    if (prepareCounterLaunch && body?.intent !== 'prefetch') {
      prepareCounterLaunch = false;
      return Response.json({ error: { class: 'transient', code: 'preparing', message: 'Preparing', retry: { allowed: true } } } satisfies V.ErrorResponse,
        { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '2' } });
    }
    if (refuseCounterLaunch && body?.intent !== 'prefetch') {
      refuseCounterLaunch = false;
      fail('source', 'asset_unavailable', 'The selected file could not be read. Choose another source.');
    }
    return counterRetryRefusal(body ?? {}, g.viewer.id) ?? json(launchCounter(origin, body ?? {}, g.viewer.id, counterResume, counterSource));
  }
  if (method === 'GET' && path === '/calendar') {
    if (!calendarFeature()?.available) fail('not-found', 'feature_unavailable', 'Calendar is unavailable');
    const answer = calendarResponse(url.searchParams, g.viewer.id, title => present(g, title));
    if (!answer) fail('request', 'invalid_calendar_query', 'Invalid calendar range, timezone or filter');
    return cached(req, answer, `${g.id}:${url.search}`);
  }
  if (path === '/disc-sessions' || path.startsWith('/disc-sessions/')) return discEndpoint(req, url, g.id, body);
  if (capabilities.features.historyRecap?.available && method === 'GET' && path === '/history/recap') {
    const periodParam = url.searchParams.get('period') ?? 'month';
    if (!isRecapPeriod(periodParam)) fail('request', 'invalid_period', 'Period must be week, month, year or all');
    const result = buildHistoryRecap(periodParam, url.searchParams.get('at'), url.searchParams.get('library'), t => present(g, t));
    if (result === 'invalid_date') fail('request', 'invalid_date', 'at must be YYYY-MM-DD');
    if (result === 'invalid_library') fail('not-found', 'library_not_found', 'Library not found');
    return json(result);
  }
  if (capabilities.features.playlistImport?.available) {
    if (method === 'POST' && path === '/playlists/import') {
      if (body.library && !visibleLibraries.some(l => l.id === body.library)) fail('not-found', 'library_not_found', 'Library not found');
      const result = startPlaylistImport(body, t => present(g, t));
      if (result.status === 400) fail('request', result.code, result.message);
      return Response.json(result.job, { status: 202, headers: { 'Cache-Control': 'no-store' } });
    }
    const importMatch = /^\/playlists\/import\/([^/]+)(\/save)?$/.exec(path);
    if (importMatch) {
      const importId = decodeURIComponent(importMatch[1]!);
      if (method === 'GET' && !importMatch[2]) {
        const state = getPlaylistImport(importId, url.searchParams.get('state'));
        if (!state) fail('not-found', 'import_not_found', 'Playlist import job not found');
        return json(state);
      }
      if (method === 'POST' && importMatch[2] === '/save') {
        const resolved = resolvePlaylistImportSave(importId, body);
        if (!resolved) fail('not-found', 'import_not_found', 'Playlist import job not found');
        if (resolved === 'invalid_choice') fail('request', 'invalid_choice', 'Chosen release must belong to the ambiguous item candidates');
        const expanded = playlistTitles(resolved.titleIds);
        const value: MockPlaylist = {
          id: `playlist-${crypto.randomUUID()}`,
          name: resolved.name,
          ...(resolved.description ? { summary: resolved.description } : {}),
          smart: false,
          updatedAt: new Date().toISOString(),
          entries: expanded.map(title => ({ entryId: crypto.randomUUID(), titleId: title.id })),
        };
        playlists.push(value);
        return json(playlistCard(g, value));
      }
    }
  }
  if (capabilities.features.duplicates?.available) {
    const libDuplicatesMatch = /^\/libraries\/([^/]+)\/duplicates(?:\/([^/]+))?$/.exec(path);
    if (libDuplicatesMatch) {
      const libraryId = decodeURIComponent(libDuplicatesMatch[1]!);
      if (!visibleLibraries.some(l => l.id === libraryId)) fail('not-found', 'library_not_found', 'Library not found');
      if (method === 'GET' && !libDuplicatesMatch[2]) {
        const groups = libraryDuplicateGroups(libraryId, g.viewer.id, t => present(g, t));
        return cached(req, page(groups, url, g, `duplicates:${libraryId}:${viewer.policyRevision}:${mac(JSON.stringify(groups))}`), g.id);
      }
      if (method === 'POST' && libDuplicatesMatch[2]) {
        const recordingId = decodeURIComponent(libDuplicatesMatch[2]);
        const updated = setDuplicatePreference(libraryId, recordingId, g.viewer.id, body, t => present(g, t));
        if (updated === 'not_found') fail('not-found', 'recording_not_found', 'Duplicate recording group not found');
        if (updated === 'invalid') fail('request', 'invalid_duplicate_preference', 'preferredTitleId must belong to the recording group');
        viewer.policyRevision = `mock-${++viewerRevision}`;
        return json(updated);
      }
    }
    const recordingMatch = /^\/titles\/([^/]+)\/recording$/.exec(path);
    if (method === 'GET' && recordingMatch) {
      const title = findTitle(decodeURIComponent(recordingMatch[1]!));
      if (!title) fail('not-found', 'title_not_found', 'Title not found');
      return cached(req, recordingReleasesForTitle(title, g.viewer.id, t => present(g, t)), g.id);
    }
  }
  if (capabilities.features.playlists?.available) {
    if (method === 'GET' && path === '/playlists') return cached(req, page(playlists.map(value => playlistCard(g, value)), url, g, `playlists:${playlists.map(value => `${value.id}:${value.updatedAt}`).join('|')}`), g.id);
    if (method === 'POST' && path === '/playlists') {
      if (typeof body.name !== 'string' || !body.name.trim()) fail('request', 'invalid_request', 'Playlist name required');
      const expanded = playlistTitles(Array.isArray(body.titleIds) ? body.titleIds : []);
      if (expanded.length > 5000) unprocessable('playlist_too_large', 'Playlist is too large');
      const value: MockPlaylist = { id: `playlist-${crypto.randomUUID()}`, name: body.name.trim(), smart: false, updatedAt: new Date().toISOString(),
        entries: expanded.map(title => ({ entryId: crypto.randomUUID(), titleId: title.id })) };
      playlists.push(value); return Response.json(playlistCard(g, value), { status: 201 });
    }
    const titlePlaylists = /^\/titles\/([^/]+)\/playlists$/.exec(path);
    if (method === 'GET' && titlePlaylists) {
      const titleId = decodeURIComponent(titlePlaylists[1]!);
      const matchingTitleIds = new Set(playlistTitles([titleId]).map(title => title.id));
      return cached(req, { items: playlists.map(value => ({ id: value.id, name: value.name, smart: value.smart,
        entryIds: value.entries.filter(entry => matchingTitleIds.has(entry.titleId)).map(entry => entry.entryId) })) } satisfies V.TitlePlaylists, g.id);
    }
    const playlistMatch = /^\/playlists\/([^/]+)$/.exec(path);
    if (playlistMatch) {
      const id = decodeURIComponent(playlistMatch[1]!); const value = playlists.find(item => item.id === id);
      if (!value) fail('not-found', 'not_found', 'Playlist not found');
      if (method === 'GET') {
        const items: V.RowEntry[] = value.entries.flatMap(member => {
          const title = findTitle(member.titleId); return title ? [{ id: title.id, entryId: member.entryId, kind: 'title' as const,
            title: title.media ? present(g, title) : { ...title, artwork: title.artwork.map(ref => signedArtwork(g, title.id, ref.kind)) }, receiptToken: '' }] : [];
        });
        return cached(req, { collection: { id: value.id, kind: 'playlist', name: value.name, ...(value.summary ? { summary: value.summary } : {}), artwork: playlistCard(g, value).artwork,
          smart: value.smart, entryCount: value.entries.length, updatedAt: value.updatedAt }, ...page(items, url, g, `playlist:${id}:${value.updatedAt}`) } satisfies V.CollectionContents, g.id);
      }
      if (value.smart) fail('conflict', 'playlist_read_only', 'Smart playlists are read only');
      if (method === 'PATCH') {
        if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) fail('request', 'invalid_request', 'Playlist name required');
        if (typeof body.name === 'string') value.name = body.name.trim();
        if (typeof body.summary === 'string') value.summary = body.summary.trim() || undefined;
        value.updatedAt = new Date().toISOString();
        return json(playlistCard(g, value));
      }
      if (method === 'DELETE') { playlists.splice(playlists.indexOf(value), 1); return json({ accepted: true }); }
    }
    const entriesMatch = /^\/playlists\/([^/]+)\/entries$/.exec(path);
    if (method === 'POST' && entriesMatch) {
      const value = playlists.find(item => item.id === decodeURIComponent(entriesMatch[1]!)); if (!value) fail('not-found', 'not_found', 'Playlist not found');
      if (value.smart) fail('conflict', 'playlist_read_only', 'Smart playlists are read only');
      const expanded = playlistTitles(Array.isArray(body.titleIds) ? body.titleIds : []); if (!expanded.length) fail('request', 'invalid_request', 'Title ids required');
      if (value.entries.length + expanded.length > 5000) unprocessable('playlist_too_large', 'Playlist is too large');
      value.entries.push(...expanded.map(title => ({ entryId: crypto.randomUUID(), titleId: title.id }))); value.updatedAt = new Date().toISOString();
      return json({ entryCount: value.entries.length });
    }
    const entryMatch = /^\/playlists\/([^/]+)\/entries\/([^/]+)(\/move)?$/.exec(path);
    if (entryMatch) {
      const value = playlists.find(item => item.id === decodeURIComponent(entryMatch[1]!)); if (!value) fail('not-found', 'not_found', 'Playlist not found');
      if (value.smart) fail('conflict', 'playlist_read_only', 'Smart playlists are read only');
      const entryId = decodeURIComponent(entryMatch[2]!); const index = value.entries.findIndex(entry => entry.entryId === entryId);
      if (index < 0) fail('not-found', 'not_found', 'Playlist entry not found');
      if (method === 'DELETE' && !entryMatch[3]) { value.entries.splice(index, 1); value.updatedAt = new Date().toISOString(); return json({ accepted: true }); }
      if (method === 'POST' && entryMatch[3]) {
        if (!('afterEntryId' in body)) fail('request', 'invalid_request', 'afterEntryId is required');
        const after = body.afterEntryId === null ? -1 : value.entries.findIndex(entry => entry.entryId === body.afterEntryId);
        if (body.afterEntryId !== null && (after < 0 || after === index))
          fail('request', 'invalid_request', 'Invalid playlist move');
        const [moving] = value.entries.splice(index, 1);
        value.entries.splice(after < index ? after + 1 : after, 0, moving!);
        value.updatedAt = new Date().toISOString();
        return json({ accepted: true });
      }
    }
  }
  if (method === 'GET' && path === '/libraries') {
    const listed = faults.noLiveLibrary ? visibleLibraries.filter(library => library.kind !== 'live') : visibleLibraries;
    return cached(req, page(listed, url, g, `libraries:${viewer.policyRevision}:${mac(JSON.stringify(listed))}`), g.id);
  }
  const facetsMatch = /^\/libraries\/([^/]+)\/facets\/([^/]+)$/.exec(path);
  if (method === 'GET' && facetsMatch) {
    const library = libraries.find(l => l.id === decodeURIComponent(facetsMatch[1]!));
    const field = decodeURIComponent(facetsMatch[2]!);
    if (!library?.browse.filters.facets?.some(f => f.id === field)) fail('not-found', 'not_found', 'Facet not found');
    const counts = new Map<string, number>();
    for (const item of libraryEntries(library.id)) for (const value of facetValues(item, field)) counts.set(value, (counts.get(value) ?? 0) + 1);
    const search = (url.searchParams.get('query') ?? '').toLowerCase();
    return cached(req, page([...counts].filter(([id]) => id.toLowerCase().includes(search)).map(([id, count]) => ({ id, label: id, count })), url, g, `facets:${library.id}:${field}:${search}`), g.id);
  }
  const libraryRowsMatch = /^\/libraries\/([^/]+)\/rows$/.exec(path);
  if (method === 'GET' && libraryRowsMatch) {
    const library = libraries.find(l => l.id === decodeURIComponent(libraryRowsMatch[1]!));
    if (!library) fail('not-found', 'not_found', 'Library not found');
    // ?tab= names a recommended tab (features.pluginLevels.tabRows); none, or the first, is the library's rows.
    // An unknown tab is not found, as Ether answers; a server from before plugin levels ignores the parameter.
    const tabId = levelsEnabled ? url.searchParams.get('tab') ?? '' : '';
    const recommended = (library.tabs ?? []).filter(tab => tab.kind === 'recommended');
    if (tabId && !recommended.some(tab => tab.id === tabId)) fail('not-found', 'tab_not_found', 'Unknown recommended tab');
    const rowsTab = tabId && tabId !== recommended[0]?.id ? tabId : undefined;
    if (isMedia(library.id)) { const shelves = mediaLibraryRows(g, library.id, rowsTab); return cached(req, page(shelves.map(row => boundRow(g, row)), url, g, `library-rows:${library.id}:${rowsTab ?? ''}:${mac(JSON.stringify(shelves))}`), g.id); }
    if (labPreset) { const first = new URL(url); first.search = ''; return cached(req, page(labRows.map(row => homeRow(g, row, first)), url, g, `library-rows:${library.id}`), g.id); }
    const items = libraryEntries(library.id);
    const ids = new Set(items.filter(e => e.kind === 'title').map(e => e.kind === 'title' ? e.title.id : ''));
    // A plugin library declares its own default shelves, many more than a built-in library has.
    const selected: V.Row[] = library.id === 'videos'
      ? Array.from({ length: 30 }, (_, n) => ({ id: n ? `creator-picks-${n + 1}` : 'creator-picks', name: n ? `Creator shelf ${n + 1}` : 'From your creators', purpose: 'recommendation' as const, receiptToken: '', items: items.slice(n % 8, (n % 8) + 16), continuation: 'exhausted' as const }))
      : rows.map(row => ({ ...row, items: row.items.filter(e => e.kind === 'title' && ids.has(e.title.id)) })).filter(row => row.items.length);
    // Round 4 places both shelves on Recommendations without changing the release-gate fixtures.
    if (process.env.VELA_MOCK_COLLECTION_ROWS === '1' && library.id === 'all') {
      const members = items.filter(item => item.kind === 'title' && fixtureCollectionOrder.includes(item.title.id));
      const shelf: V.Row = { id: 'observatory-shelf', name: 'Observatory Collection', purpose: 'collection',
        receiptToken: '', items: members, continuation: 'exhausted', collectionId: fixtureCollectionId };
      selected.unshift({ ...shelf, seeAll: { href: `/vela/v0/libraries/${library.id}/items?collectionId=${fixtureCollectionId}` } },
        { ...shelf, id: 'legacy-observatory-shelf', name: 'Legacy Observatory Shelf' });
    }
    const paging = new URL(url);
    if (process.env.VELA_MOCK_LIBRARY_ROW_PAGE) paging.searchParams.set('limit', process.env.VELA_MOCK_LIBRARY_ROW_PAGE);
    return cached(req, page(selected.map(row => boundRow(g, row)), paging, g, `library-rows:${library.id}`), g.id);
  }
  const collectionsMatch = /^\/libraries\/([^/]+)\/collections$/.exec(path);
  if (method === 'GET' && collectionsMatch && process.env.VELA_MOCK_OLD !== '1') {
    if (collectionsDelayMs) await Bun.sleep(collectionsDelayMs);
    const library = libraries.find(l => l.id === collectionsMatch[1]);
    if (!library) fail('not-found', 'not_found', 'Library not found');
    const tab = library.tabs?.find(tab => tab.id === url.searchParams.get('tab'));
    if (url.searchParams.has('tab') && (!tab || tab.kind !== 'collections' && tab.kind !== 'people')) fail('request', 'invalid_tab', 'Unknown collections tab');
    const query = (url.searchParams.get('query') ?? '').trim();
    if (query && tab?.search === false) fail('request', 'unsupported_library_query', 'Tab search is disabled');
    const matches = (name: string) => matchesLibrarySearch(name, query);
    if (tab?.kind === 'people' && isMedia(library.id)) {
      const entries: V.LibraryPersonEntry[] = mediaLibraryPeople(library.id, tab.facet ?? 'author').map(({ person, itemCount }) => ({
        id: `person:${person.id}`, kind: 'person', person: { id: person.id, name: person.name, photo: signedMediaPortrait(g, person.id) }, itemCount }));
      entries.sort((a, b) => tab.order === 'count' ? b.itemCount - a.itemCount || a.person.name.localeCompare(b.person.name) : a.person.name.localeCompare(b.person.name));
      return cached(req, page(entries.filter(entry => matches(entry.person.name)), url, g, `library-people:${library.id}:${tab.id}:${query}`), g.id);
    }
    if (tab?.kind === 'people') {
      const entries: V.LibraryPersonEntry[] = Array.from({ length: 105 }, (_, index) => ({
        id: `person:performer-${index}`, kind: 'person',
        person: { id: `performer-${index}`, name: `Performer ${String(index + 1).padStart(3, '0')}`, photo: index % 3 === 0 ? personArtwork(g) : null },
        itemCount: index + 1,
      }));
      entries.sort((a, b) => tab.order === 'count' ? b.itemCount - a.itemCount : a.person.name.localeCompare(b.person.name));
      const paged = new URL(url);
      if (process.env.VELA_MOCK_COLLECTION_PAGE_SIZE) paged.searchParams.set('limit', process.env.VELA_MOCK_COLLECTION_PAGE_SIZE);
      return cached(req, page(entries.filter(entry => matches(entry.person.name)), paged, g, `library-people:${library.id}:${tab.id}:${query}`), g.id);
    }
    if (tab?.facet) {
      const counts = new Map<string, { count: number; artwork: V.ArtworkRef[] }>();
      for (const item of libraryEntries(library.id)) for (const value of facetValues(item, tab.facet)) {
        const held = counts.get(value);
        counts.set(value, { count: (held?.count ?? 0) + 1, artwork: held?.artwork ?? (item.kind === 'title' ? [signedArtwork(g, item.title.id, 'poster')] : []) });
      }
      const entries = [...counts].sort((a, b) => (tab.order === 'name' ? 0 : b[1].count - a[1].count) || a[0].localeCompare(b[0])).map(([value, data]) => ({ id: `facet:${tab.facet}:${value}`, name: value, itemCount: data.count, artwork: data.artwork }));
      // Tests can simulate a server that caps pages below the client's requested size.
      const paged = new URL(url);
      if (process.env.VELA_MOCK_COLLECTION_PAGE_SIZE) paged.searchParams.set('limit', process.env.VELA_MOCK_COLLECTION_PAGE_SIZE);
      return cached(req, page(entries.filter(entry => matches(entry.name)), paged, g, `library-collections:${library.id}:${tab.id}:${query}`), g.id);
    }
    const members = libraryEntries(library.id).filter(e => e.kind === 'title' && fixtureCollectionOrder.includes(e.title.id));
    const entries: V.LibraryCollectionEntry[] = members.length && !faults.deleteFixtureCollection ? [{ id: fixtureCollectionId, kind: 'collection', receiptToken: '', collection: { id: fixtureCollectionId, name: 'Observatory Collection', summary: 'Fixture collection', itemCount: members.length, artwork: [signedArtwork(g, titles[0]!.id, 'poster')] } }] : [];
    return cached(req, page(entries.filter(entry => matches(entry.collection.name)), url, g, `library-collections:${library.id}:${query}`), g.id);
  }
  const personMatch = /^\/people\/([^/]+)(\/titles)?$/.exec(path);
  const creditedPerson = personMatch && mediaEnabled ? mediaPerson(decodeURIComponent(personMatch[1]!)) : undefined;
  if (method === 'GET' && creditedPerson) {
    if (!personMatch![2]) return cached(req, { id: creditedPerson.id, name: creditedPerson.name, photo: signedMediaPortrait(g, creditedPerson.id), roles: creditedPerson.roles,
      knownFor: creditedPerson.knownFor, biography: creditedPerson.biography } satisfies V.PersonDetail, g.id);
    const libraryId = url.searchParams.get('libraryId');
    const library = libraryId ? libraries.find(l => l.id === libraryId) : undefined;
    if (libraryId && !library) fail('not-found', 'not_found', 'Library not found');
    const items: V.RowEntry[] = mediaPersonTitles(creditedPerson.id).filter(({ title }) => !library || library.media === title.media?.class)
      .map(({ title, role }) => ({ id: `${creditedPerson.id}:${title.id}`, kind: 'title', title: present(g, title), role, receiptToken: '' }));
    return cached(req, page(items, url, g, `person:${creditedPerson.id}:${libraryId ?? ''}`), g.id);
  }
  if (method === 'GET' && personMatch?.[1] === 'person-activity') {
    if (!personMatch[2]) return cached(req, { id: 'person-activity', name: 'Activity Performer', photo: null, knownFor: 'Acting', roles: ['Acting'] } satisfies V.PersonDetail, g.id);
    const items: V.RowEntry[] = [titles[1]!, titles[0]!].map(title => ({
      id: title.id, kind: 'title', title: present(g, title), receiptToken: '',
    }));
    return cached(req, page(items, url, g, 'person:activity', 1), g.id);
  }
  const crewPerson = personMatch && process.env.VELA_MOCK_OLD !== '1' ? crewProfile(personMatch[1]!) : undefined;
  if (method === 'GET' && crewPerson) {
    if (!personMatch![2]) return cached(req, crewPerson, g.id);
    const libraryId = url.searchParams.get('libraryId') ?? 'all';
    if (libraryId !== 'all' && !libraries.some(library => library.id === libraryId)) fail('not-found', 'not_found', 'Library not found');
    const items: V.RowEntry[] = libraryEntries(libraryId).flatMap(entry => {
      if (entry.kind !== 'title') return [];
      const credit = crewCredits(entry.title.id)?.find(person => person.id === crewPerson.id);
      return credit ? [{ ...entry, role: credit.role, receiptToken: '' }] : [];
    });
    return cached(req, page(items, url, g, `person:${crewPerson.id}:${libraryId}`), g.id);
  }
  if (method === 'GET' && personMatch && process.env.VELA_MOCK_OLD !== '1') {
    const performer = /^performer-(\d+)$/.exec(personMatch[1]!);
    const performerIndex = performer ? Number(performer[1]) : -1;
    if (performer && performerIndex < 105 && !personMatch[2]) return cached(req, { id: personMatch[1], name: `Performer ${String(performerIndex + 1).padStart(3, '0')}`, photo: performerIndex % 3 === 0 ? personArtwork(g) : null, roles: ['Acting'], knownFor: 'Acting' } satisfies V.PersonDetail, g.id);
    if (!(performer && performerIndex < 105) && personMatch[1] !== 'person-mara-vale') fail('not-found', 'not_found', 'Person not found');
    if (!personMatch[2]) return cached(req, { id: personMatch[1], name: 'Mara Vale', photo: personArtwork(g), roles: ['Acting'], knownFor: 'Acting', biography: 'Mara Vale is a fictional performer whose work spans film, television, and the stage. '.repeat(16), birthday: '1985-04-12' } satisfies V.PersonDetail, g.id);
    const libraryId = url.searchParams.get('libraryId');
    if (libraryId && !libraries.some(l => l.id === libraryId)) fail('not-found', 'not_found', 'Library not found');
    const visible = libraryId ? libraryEntries(libraryId) : libraryEntries('all');
    const items: V.RowEntry[] = (performer ? visible.filter(e => e.kind === 'title').slice(0, performerIndex + 1) : visible.filter(e => e.kind === 'title' && e.title.id === titles[0]!.id)).map(e => ({ ...e, receiptToken: '', role: 'Commander' }));
    return cached(req, page(items, url, g, `person:${personMatch[1]}:${libraryId ?? ''}`), g.id);
  }
  const libraryLiveMatch = /^\/libraries\/([^/]+)\/live(\/play)?$/.exec(path);
  if (libraryLiveMatch) {
    const library = visibleLibraries.find(l => l.id === libraryLiveMatch[1]);
    const tab = library?.tabs?.find(candidate => candidate.kind === 'live' && (!url.searchParams.get('tab') || candidate.id === url.searchParams.get('tab')));
    if (!library || !tab) fail('not-found', 'library_live_not_found', 'Library live tab not found');
    if (method === 'GET' && !libraryLiveMatch[2]) {
      const search = (url.searchParams.get('query') ?? '').trim().toLowerCase();
      const filter = url.searchParams.get('filter') ?? '';
      if (search.length > 256 || filter.length > 128) fail('request', 'invalid_library_live_query', 'Invalid live library query');
      let items = libraryLiveItems.filter(item => !search || `${item.title} ${item.subtitle ?? ''} ${(item.tags ?? []).join(' ')}`.toLowerCase().includes(search));
      if (filter === 'featured') items = items.filter((_, index) => index % 2 === 0);
      else if (filter) fail('request', 'invalid_library_live_filter', 'Unknown live library filter');
      items = items.map((item, index) => ({ ...item, artwork: [signedArtwork(g, titles[index % titles.length]!.id, 'thumb')] }));
      return cached(req, { library, filters: [{ key: 'featured', label: 'Featured' }], ...page(items, url, g, `library-live:${library.id}:${tab.id}:${search}:${filter}`, 6) } satisfies V.LibraryLiveContents, g.id);
    }
    if (method === 'POST' && libraryLiveMatch[2]) {
      if (!body.client || !libraryLiveItems.some(item => item.id === body.itemId) || body.tab && body.tab !== tab.id) fail('request', 'invalid_library_live_play', 'Invalid live library playback request');
      const s = await createSession(g.id, { channelId: channels[0]!.id, client: body.client, liveMode: body.liveMode, idempotencyKey: body.idempotencyKey });
      delete s.plan.channelId;
      Object.assign(s.plan, { libraryId: library.id, liveItemId: body.itemId, title: libraryLiveItems.find(item => item.id === body.itemId)!.title });
      return json(s.plan);
    }
  }
  // The A–Z jump index (library-jump.ts): catalogue libraries only, title ascending, no other parameters.
  const jumpMatch = /^\/libraries\/([^/]+)\/jump$/.exec(path);
  if (method === 'GET' && jumpMatch && capabilities.features.libraryJump?.available) {
    const library = visibleLibraries.find(l => l.id === jumpMatch[1]);
    if (!library) fail('not-found', 'library_not_found', 'Library not found');
    const q = url.searchParams, options = library.browse;
    const unsupported = () => fail('request', 'unsupported_library_query', 'The jump index needs an unfiltered title-ascending listing');
    for (const key of q.keys()) if (!['tab', 'sort', 'direction'].includes(key) || q.getAll(key).length !== 1) unsupported();
    const tab = q.has('tab') ? library.tabs?.find(candidate => candidate.id === q.get('tab')) : undefined;
    if (q.has('tab') && !tab) fail('not-found', 'tab_not_found', 'Tab not found');
    if ((q.get('sort') ?? options.defaultSort) !== 'title' || (q.get('direction') ?? options.defaultDirection) !== 'asc') unsupported();
    const entries = libraryEntries(library.id).map(e => presentEntry(g, e));
    const titles = entries.flatMap(e => e.kind === 'title' && !notInterested(g, e.title.id) && !isHiddenDuplicateTitle(g.viewer.id, e.title.id) ? [e] : []);
    // Not a catalogue listing (media, plugin or mixed entries, or a tab of its own): no index.
    if (isMedia(library.id) || entries.some(e => e.kind !== 'title') || (tab && (tab.kind !== 'library' || tab.level))) return json({ buckets: [], total: 0 } satisfies V.LibraryJumpContents);
    return json(jumpIndex(titles.sort(byTitle).map(e => e.title.name)));
  }
  const libraryMatch = /^\/libraries\/([^/]+)\/items$/.exec(path);
  if (method === 'GET' && libraryMatch) {
    const library = visibleLibraries.find(l => l.id === libraryMatch[1]);
    if (!library) fail('not-found', 'library_not_found', 'Library not found');
    if (faults.libraryBrowseFailures > 0) {
      faults.libraryBrowseFailures--;
      fail('transient', 'library_unavailable', 'Library temporarily unavailable', { retry: { allowed: false } });
    }
    const q = url.searchParams, options = library.browse;
    const invalid = () => fail('request', 'invalid_library_query', 'Unsupported or malformed library query');
    for (const key of q.keys()) if (key.startsWith('facet.') ? !options.filters.facets?.some(f => `facet.${f.id}` === key) : !['cursor','limit','tab','sort','direction','kind','genre','year','played','favorite','collectionId','query', ...(capabilities.features.libraryJump?.available ? ['from'] : [])].includes(key) || q.getAll(key).length !== 1) invalid();
    // View tabs, and library tabs that list one level (Albums, Tracks, Series) or a media library's root.
    const tab = q.get('tab') ? library.tabs?.find(candidate => candidate.id === q.get('tab') && (candidate.kind === 'view' || candidate.kind === 'library' && (candidate.level !== undefined || isMedia(library.id)))) : undefined;
    if ((q.has('tab') && !tab) || (tab?.kind === 'view' && q.has('query') && !tab.search)) invalid();
    const collectionId = q.get('collectionId');
    if (collectionId && (process.env.VELA_MOCK_OLD === '1' || !options.filters.collectionId || collectionId !== fixtureCollectionId)) invalid();
    const orderOptions = collectionId ? collectionBrowse : options;
    const direction = q.get('direction') ?? orderOptions.defaultDirection;
    const sortOption = orderOptions.sorts.find(s => s.id === (q.get('sort') ?? orderOptions.defaultSort));
    if (!sortOption || !sortOption.directions.some(value => value === direction)) return invalid();
    const sort = sortOption.id;
    const kind = q.get('kind'), genre = q.get('genre'), year = q.get('year');
    if (kind !== null && !options.filters.kind?.includes(kind as V.TitleKind)) invalid();
    if (genre !== null && (!options.filters.genre || !genre.trim() || genre.length > 100)) invalid();
    if (year !== null && (!options.filters.year || !/^\d{1,4}$/.test(year) || Number(year) < 1)) invalid();
    for (const key of ['played','favorite'] as const) if (q.has(key) && (!options.filters[key] || !['true','false'].includes(q.get(key)!))) invalid();
    // `from` starts an unfiltered title-ascending listing at a jump bucket; `total` then counts from there.
    const from = q.get('from');
    if (from !== null && (!JUMP_KEYS.includes(from) || sort !== 'title' || direction !== 'asc' || isMedia(library.id)
      || ['tab', 'kind', 'genre', 'year', 'played', 'favorite', 'collectionId', 'query'].some(key => q.has(key)) || [...q.keys()].some(key => key.startsWith('facet.')))) {
      fail('request', 'unsupported_library_query', 'from needs an unfiltered title-ascending listing');
    }
    let items = libraryEntries(library.id, tab?.level).map(e => presentEntry(g, e)).filter(e => {
      if (e.kind !== 'title') return !collectionId;
      const t = e.title;
      if (notInterested(g, t.id) || isHiddenDuplicateTitle(g.viewer.id, t.id)) return false;
      if (q.get('query') && !t.name.toLowerCase().includes(q.get('query')!.toLowerCase())) return false;
      for (const facet of options.filters.facets ?? []) { const wanted = q.getAll(`facet.${facet.id}`); if (wanted.length && !facetValues(e, facet.id).some(value => wanted.includes(value))) return false; }
      return (!collectionId || fixtureCollectionOrder.includes(t.id)) && (!kind || kind === t.kind) && (!genre || t.genres.some(g => g.toLowerCase() === genre.trim().toLowerCase()))
        && (!year || t.year === Number(year)) && (!q.has('played') || !!t.watch?.played === (q.get('played') === 'true'))
        && (!q.has('favorite') || !!t.watch?.favorite === (q.get('favorite') === 'true'));
    });
    if (collectionId) {
      const members = items.filter(item => item.kind === 'title');
      if (sort === 'server') members.sort((a, b) =>
        fixtureCollectionOrder.indexOf(a.title.id) - fixtureCollectionOrder.indexOf(b.title.id));
      items = collectionItems(members, sort, direction);
    } else if (sort !== 'server' && sort !== 'index') items.sort((a, b) => {
      if (a.kind !== 'title' || b.kind !== 'title') return 0;
      if (sort === 'title') return byTitle(a, b) * (direction === 'desc' ? -1 : 1);
      const cmp = sort === 'released' ? (a.title.airDate ?? '').localeCompare(b.title.airDate ?? '')
        : sort === 'lastViewed' ? (a.title.watch?.lastViewedAt ?? '').localeCompare(b.title.watch?.lastViewedAt ?? '') : (a.title.year ?? 0) - (b.title.year ?? 0);
      return (cmp || a.id.localeCompare(b.id)) * (direction === 'desc' ? -1 : 1);
    });
    if (from !== null) items = items.slice(jumpStart(items.map(e => e.kind === 'title' ? e.title.name : ''), from));
    const query = [tab?.id, sort, direction, kind, genre?.trim().toLowerCase(), year, q.get('played'), q.get('favorite'), q.get('query'), q.get('limit') ?? '50', collectionId, ...(from !== null ? [from] : [])];
    const scope = `library:${library.id}:${viewer.policyRevision}:${mac(JSON.stringify([query, q.getAll('query'), [...q].filter(([key]) => key.startsWith('facet.')), libraryScale ? items.length : items]))}`;
    items = items.map(i => ({ ...i, receiptToken: receipt(g, `library:${scope}:${i.id}`) }));
    const paging = new URL(url);
    if (tab?.kind === 'view') paging.searchParams.set('limit', '6');
    return cached(req, { library, sort: sort as V.LibrarySort, direction: direction as V.SortDirection, ...page(items, paging, g, scope), total: items.length } satisfies V.LibraryContents, g.id);
  }
  if (method === 'POST' && path.endsWith('/approve')) { const p = [...(path.includes('/device/') ? devices : quick).values()].find(p => p.code === (body.userCode ?? body.code) && p.expires > Date.now()); if (!p) fail('not-found', 'grant_not_found', 'Pairing not found'); p.approved = true; return json({ accepted: true }); }
  const lyricsMatch = /^\/titles\/([^/]+)\/lyrics$/.exec(path);
  if (method === 'GET' && lyricsMatch && capabilities.features.lyrics?.available) {
    const track = mediaTitle(decodeURIComponent(lyricsMatch[1]!));
    if (!track || track.media?.role !== 'track') fail('not-found', 'lyrics_not_found', 'No lyrics for this title');
    if (track!.genres.includes('Test Signal')) return json({ lines: [], instrumental: true, source: 'Mock' } satisfies V.TitleLyrics);
    const words = ['the tide comes in', 'over the harbour wall', 'lanterns in the window', 'a kettle on the stove', 'paper boats are sailing',
      'down the long field', 'we sing it once again', 'the morning train to wells'];
    const lines = Array.from({ length: Math.ceil((track!.durationSeconds ?? 60) / 5) }, (_, n) => ({ startMs: n * 5000,
      text: `${words[(n + track!.name.length) % words.length]![0]!.toUpperCase()}${words[(n + track!.name.length) % words.length]!.slice(1)}${n % 4 === 3 ? '' : ','}` }));
    return json({ lines, instrumental: false, source: 'Mock' } satisfies V.TitleLyrics);
  }
  if (method === 'GET' && path === '/favorites/titles' && capabilities.features.favoritesList?.available) {
    const role = url.searchParams.get('role') ?? '';
    const liked = [...mediaGroups.tracks, ...mediaGroups.albums, ...mediaGroups.artists].filter(t => t.watch?.favorite && (!role || t.media?.role === role));
    const likedAt = new Date(Date.parse(process.env.VELA_MOCK_NOW ?? '') || Date.now()).toISOString();
    const items = liked.map(t => ({ id: t.id, kind: 'title' as const, title: present(g, t), likedAt, receiptToken: receipt(g, `favorites:${t.id}`) }));
    return json({ ...page(items, url, g, `favorites:${role}:${mac(JSON.stringify(liked.map(t => t.id)))}`, 100), total: items.length } satisfies V.FavoriteTitlesPage);
  }
  if (method === 'GET' && path === '/events') return serverEvents(req, () => !g.revoked && g.expires > Date.now(), { id: g.viewer.id, deviceId: g.device.id });
  if (method === 'POST' && path === '/auth/revoke') { if (body.refreshToken !== g.refresh) fail('auth', 'invalid_refresh', 'Refresh does not belong to this grant'); revoke(g); return json({ accepted: true }); }
  if (method === 'GET' && path === '/watchlist') {
    if (!capabilities.features.watchlist?.available) fail('not-found', 'feature_unavailable', 'Watchlist is unavailable');
    const q = url.searchParams;
    for (const key of q.keys()) if (!['cursor', 'limit', 'sort', 'direction', 'kind', 'availability'].includes(key) || q.getAll(key).length !== 1) fail('request', 'invalid_watchlist_query', 'Unsupported watchlist query');
    const sort = (q.get('sort') ?? 'added') as V.WatchlistSort;
    const direction = (q.get('direction') ?? 'desc') as V.SortDirection;
    const kind = q.get('kind');
    const availability = q.get('availability');
    if (!['added', 'title', 'released'].includes(sort) || !['asc', 'desc'].includes(direction)
      || (kind !== null && !['movie', 'show'].includes(kind)) || (availability !== null && !['available', 'waiting'].includes(availability))) {
      fail('request', 'invalid_watchlist_query', 'Unsupported watchlist query');
    }
    let items = allTitles.filter(title => title.watch?.watchlisted && (!kind || title.kind === kind))
      .map(title => ({ title, availability: watchlistAvailability(title) }))
      .filter(item => !availability || item.availability === availability);
    items.sort((a, b) => {
      const order = sort === 'title' ? a.title.name.localeCompare(b.title.name)
        : sort === 'released' ? (a.title.airDate ?? String(a.title.year ?? '')).localeCompare(b.title.airDate ?? String(b.title.year ?? ''))
        : (watchlistedAt.get(a.title.id) ?? 0) - (watchlistedAt.get(b.title.id) ?? 0);
      return (order || a.title.id.localeCompare(b.title.id)) * (direction === 'asc' ? 1 : -1);
    });
    const entries = items.map(item => ({ id: item.title.id, kind: 'title' as const, title: present(g, item.title), receiptToken: '', availability: item.availability }));
    const scope = `watchlist:${viewer.policyRevision}:${mac(JSON.stringify([sort, direction, kind, availability, entries.map(e => e.id)]))}`;
    return json({ ...page(entries, url, g, scope, 100), sort, direction, total: entries.length } satisfies V.WatchlistContents);
  }
  if (method === 'GET' && path === '/bootstrap') {
    if (faults.bootstrapChangedReads > 0) {
      faults.bootstrapChangedReads--;
      fail('conflict', 'bootstrap_changed', 'Home changed while loading', { retry: { allowed: true, afterSeconds: 1, maxAttempts: 3 } }, 409);
    }
    const delay = faults.bootstrapDelayMs || bootstrapDelayMs;
    if (delay) await Bun.sleep(delay);
    const heroes = featuredSources.map(({ rowId, ...hero }): V.Hero => ({ ...hero, title: present(g, hero.title), ...(longHeroes ? { title: { ...hero.title, name: `${hero.title.name}: The Long Way Round to the Edge of Everything` } } : {}), receiptToken: receipt(g, `hero:${hero.title.id}`), previewOnFocus: rows.find(row => row.id === rowId)?.previewOnFocus === true }));
    const firstPage = new URL(url); firstPage.search = '';
    // Plugin screens and surfaces, only for a client that says its renderer (screens.ts).
    const { navigation, surfaces, homeRows: surfaceRows } = screensBootstrap(req, g.viewer.id, counterEnabled, !!gamesFixture);
    // When a test remints a specific row, reserve the stale bootstrap for
    // recovery from its 409. A background Home refresh can also read bootstrap.
    const stale = faults.bootstrapStaleReads > 0 && rowSnapshot > 1
      && (!remintObservation || remintObservation.conflicts > 0);
    const snapshot = stale ? rowSnapshot - 1 : rowSnapshot;
    if (stale) {
      faults.bootstrapStaleReads--;
      if (remintObservation) remintObservation.staleReads++;
    }
    const home = homeRows(g, firstPage, surfaceRows, snapshot);
    const bootstrap = { viewer: { ...viewer, ...g.viewer }, capabilities, defaultSkinId: capabilities.defaultSkinId, heroes, rows: home.items, ...(capabilities.features.watchlist?.available ? { watchlist: { count: allTitles.filter(title => title.watch?.watchlisted).length } } : {}), ...(home.nextCursor ? { nextCursor: home.nextCursor } : {}), ...(navigation ? { navigation } : {}), ...(surfaces ? { surfaces } : {}) } satisfies V.Bootstrap;
    if (faults.bootstrapEmpty) return json({ ...bootstrap, heroes: [], rows: [], nextCursor: undefined });
    return stale ? json(bootstrap) : cached(req, bootstrap, `${g.id}:${req.headers.get('x-vela-screen-renderer') ?? ''}:${req.headers.get('x-vela-screen-preview') ?? ''}`);
  }
  if (method === 'GET' && path === '/rows') {
    const placement = url.searchParams.get('placement') ?? 'home';
    const libraryId = url.searchParams.get('libraryId');
    if (url.searchParams.getAll('libraryId').length > 1 || libraryId && placement !== 'library') fail('request', 'invalid_request', 'Invalid library placement');
    if (libraryId && !libraries.some(l => l.id === libraryId)) fail('not-found', 'not_found', 'Library not found');
    if (libraryId && isMedia(libraryId)) { const shelves = mediaLibraryRows(g, libraryId); return cached(req, page(shelves.map(row => boundRow(g, row)), url, g, `library-rows:${libraryId}:${mac(JSON.stringify(shelves))}`), g.id); }
    if (libraryId && process.env.VELA_MOCK_OLD !== '1') {
      if (labPreset) { const first = new URL(url); first.search = ''; return cached(req, page(labRows.map(row => minted(homeRow(g, row, first), `library.${libraryId}.${row.id}`)), url, g, `library-rows:${libraryId}`), `${g.id}:${rowSnapshot}`); }
      const ids = new Set(libraryEntries(libraryId).filter(e => e.kind === 'title').map(e => e.kind === 'title' ? e.title.id : ''));
      const matches = rows.map(row => ({ ...row, items: row.items.filter(e => e.kind === 'title' && ids.has(e.title.id)) })).filter(row => row.items.length);
      const paging = new URL(url);
      if (process.env.VELA_MOCK_LIBRARY_ROW_PAGE) paging.searchParams.set('limit', process.env.VELA_MOCK_LIBRARY_ROW_PAGE);
      return cached(req, page(matches.map(row => minted(boundRow(g, row), `library.${libraryId}.${row.id}`)), paging, g, `library-rows:${libraryId}`), `${g.id}:${rowSnapshot}`);
    }
    if (!['home','detail','library'].includes(placement)) fail('request', 'invalid_placement', 'Unknown row placement');
    if (placement === 'detail') {
      const media = findMediaTitle(url.searchParams.get('titleId') ?? '');
      if (media) {
        // An artist page's top tracks: purpose 'recommendation', id suffix ':top'.
        const top = media.media?.role === 'artist' ? titleRow(`${media.id}:top`, 'Top tracks', 'recommendation', 'square',
          mediaGroups.tracks.filter(track => track.showId === media.id && (track.media?.index ?? 0) % 3 === 1).slice(0, 5)) : [];
        return cached(req, { items: top.map(row => boundRow(g, row)), continuation: 'exhausted' } satisfies V.Page<V.Row>, g.id);
      }
      if (!detail(url.searchParams.get('titleId') ?? '')) fail('not-found', 'title_not_found', 'Detail title not found');
      return cached(req, { items: [], continuation: 'exhausted' }, g.id);
    }
    return cached(req, placement === 'home' ? homeRows(g, url, screensBootstrap(req, g.viewer.id).homeRows) : page([], url, g, `rows:${placement}`), `${g.id}:${req.headers.get('x-vela-screen-renderer') ?? ''}`);
  }
  const collectionPageMatch = /^\/collections\/([^/]+)\/page$/.exec(path);
  if (method === 'GET' && collectionPageMatch) {
    const row = rows.find(candidate => candidate.id === decodeURIComponent(collectionPageMatch[1]!));
    const origin = url.searchParams.get('row');
    const network = networkCards.find(card => card.id === collectionPageMatch[1]);
    if (network && origin === networks.id) return cached(req, networkPage(g, network), g.id);
    if (process.env.VELA_MOCK_COLLECTION_PAGES !== '1' || row?.id !== 'row-2'
      || origin !== squareCollections.id) {
      fail('not-found', 'collection_page_not_found', 'Collection page not found');
    }
    const items = boundRow(g, row).items.filter(item => item.kind === 'title').map(item => ({ ...item, receiptToken: '' }));
    const sharedRows: V.CollectionPage['rows'] = [
      { id: `${row.id}:ranked`, name: 'Collection Top Picks', presentation: 'ranked', card: 'landscape',
        role: 'movie', experience: 'watch', items: items.slice(0, 4), receiptToken: '', continuation: 'exhausted' },
      { id: `${row.id}:square`, name: 'More from this Collection', layout: 'tiles', card: 'square',
        role: 'movie', experience: 'watch', items: items.slice(4, 8), receiptToken: '', continuation: 'exhausted' },
    ];
    return cached(req, {
      collection: { id: row.id, kind: 'collection', name: row.name, summary: 'Explore this collection in curated shelves.' },
      rows: sharedRows.filter(shelf => shelf.items.length),
      seeAll: { href: `/vela/v0/collections/${row.id}` },
    } satisfies V.CollectionPage, `${g.id}:${origin}`);
  }
  const collectionMatch = /^\/collections\/([^/]+)$/.exec(path);
  if (method === 'GET' && collectionMatch) {
    const card = networkCards.find(card => card.id === collectionMatch[1]);
    if (card) {
      const layout = networkPage(g, card);
      const q = url.searchParams;
      const direction = q.get('direction') ?? collectionBrowse.defaultDirection;
      const sort = collectionBrowse.sorts.find(choice => choice.id === (q.get('sort') ?? collectionBrowse.defaultSort));
      if (!sort || !sort.directions.some(value => value === direction)) {
        fail('request', 'invalid_collection_query', 'Unsupported collection sort or direction');
      }
      const items = collectionItems(layout.rows[0]!.items.filter(item => item.kind === 'title'), sort.id, direction);
      const paging = new URL(url);
      // Short pages exercise continuation without adding synthetic titles to the network.
      if (process.env.VELA_MOCK_COLLECTION_PAGES === '1') paging.searchParams.set('limit', String(Math.min(Number(q.get('limit') ?? 50), 3)));
      return cached(req, { collection: { ...layout.collection, artwork: layout.collection.artwork ?? [] },
        ...(!q.has('cursor') && { browse: collectionBrowse }),
        ...page(items, paging, g, `collection:${card.id}:${sort.id}:${direction}`) } satisfies V.CollectionContents, g.id);
    }
    const row = rows.find(r => r.id === collectionMatch[1]);
    if (!row) fail('not-found', 'collection_not_found', 'Collection not found');
    return cached(req, { collection: { id: row.id, kind: 'collection', name: row.name, artwork: [] }, ...page(boundRow(g, row).items, url, g, `collection:${row.id}`) } satisfies V.CollectionContents, g.id);
  }
  const rowMatch = /^\/rows\/([^/]+)$/.exec(path);
  if (method === 'GET' && rowMatch) {
    const id = decodeURIComponent(rowMatch[1]!);
    const r = mintedRow(id, [...watchlistRows(), ...progressRows(), ...discRows, ...rows, squareCollections, ...onNowRows, networks, ...mediaHomeRows(g), ...(labPreset ? [...labRows, ...labHomeRows] : [])]);
    const response = cached(req, minted(homeRow(g, r, url)), `${g.id}:${rowSnapshot}`);
    if (remintObservation?.staleReads && remintObservation.oldRowId.startsWith(r.id + '~')) {
      remintObservation.recovered = true;
    }
    return response;
  }
  const versionsMatch = /^\/titles\/([^/]+)\/versions(?:\/(choice))?$/.exec(path);
  if (versionsMatch) {
    if (capabilities.features.versions?.available !== true) fail('policy', 'feature_unavailable', 'Versions are unavailable');
    const result = versionsFor(versionsMatch[1], g.id);
    if (method === 'GET' && !versionsMatch[2]) {
      if (faults.versionReadsBeforeFound > 0) { faults.versionReadsBeforeFound--; return json({ ...result, versions: result.versions.slice(0, 1) }); }
      return json(result);
    }
    if (method === 'DELETE' && versionsMatch[2] === 'choice') {
      clearedVersionChoices.add(`${g.id}:${versionsMatch[1]}`);
      const next = versionsFor(versionsMatch[1], g.id);
      return json({ ...next, cleared: true });
    }
  }
  const preparedMatch = /^\/downloads\/([^/]+)(\/grant)?$/.exec(path);
  if (preparedMatch) return preparedDownload(req, preparedMatch[1]!, g.id, g.viewer.id, !!preparedMatch[2]);
  const titleMatch = /^\/titles\/([^/]+)(?:\/(children|extras|watch|download(?:\/(?:options|prepare))?))?$/.exec(path);
  const previewMatch = /^\/titles\/([^/]+)\/trailer-preview$/.exec(path);
  if (method === 'POST' && previewMatch) {
    const title = allTitles.find(t => t.id === previewMatch[1]);
    if (!title) fail('not-found', 'title_not_found', 'Title not found');
    const client = body.client;
    if (!client || client.device?.id !== g.device.id || !['containers','videoCodecs','audioCodecs'].every(key => Array.isArray(client[key]) && client[key].every((v: unknown) => typeof v === 'string'))) fail('request', 'invalid_client', 'A matching device and media capabilities are required');
    const result = await trailerPreview(g.id, viewer.id, title, client, g.expires);
    const response = json(result);
    if (result.state === 'preparing') response.headers.set('Retry-After', String(result.retryAfterSeconds));
    return response;
  }
  const mediaMatch = /^\/titles\/([^/]+)(?:\/(children|extras|watch|read|reading-progress))?$/.exec(path);
  const mediaItem = mediaMatch ? findMediaTitle(decodeURIComponent(mediaMatch[1]!)) : undefined;
  if (mediaMatch && mediaItem) {
    const action = mediaMatch[2], viewerId = g.viewer.id;
    if (method === 'GET' && !action) {
      const d = mediaDetail(mediaItem.id)!;
      return cached(req, { ...d, title: present(g, d.title), ...(d.seasons ? { seasons: d.seasons.map(t => present(g, t)) } : {}), ...(d.episodes ? { episodes: d.episodes.map(t => present(g, t)) } : {}) } satisfies V.TitleDetail, g.id);
    }
    // Ordered children: an artist's albums, an album's tracks by disc then index, a series' books, an audiobook's parts.
    // ?role= (or ?level=) pages within one child level: an artist's albums apart from its concerts.
    if (method === 'GET' && action === 'children') return cached(req, page(childrenFor(mediaItem.id, url).map(t => present(g, t)), url, g, `children:${mediaItem.id}:${url.searchParams.get('role') ?? url.searchParams.get('level') ?? ''}`), g.id);
    if (method === 'GET' && action === 'extras') return cached(req, { items: [] } satisfies V.ExtrasResponse, g.id);
    if (method === 'POST' && action === 'watch') {
      updateFeedback(g, mediaItem.id, body);
      if (typeof body.favorite === 'boolean' && !ownerSwitches.favorites) fail('policy', 'feature_unavailable', 'Favorites are unavailable', {}, 403);
      mediaItem.watch ??= { positionSeconds: 0, played: false, favorite: false, watchlisted: false };
      for (const key of ['played', 'favorite', 'watchlisted'] as const) if (typeof body[key] === 'boolean') mediaItem.watch[key] = body[key];
      // Played/unplayed on a book is the viewer's own reading state; unplayed clears the progress.
      if (mediaItem.media?.reading && typeof body.played === 'boolean') setReadingState(viewerId, mediaItem.id, body.played ? { ...readingState(viewerId, mediaItem), played: true } : { played: false });
      if (body.continueWatching === false) removedContinue.add(mediaItem.id);
      if (typeof body.played === 'boolean' || body.continueWatching === false) feedChanged();
      viewer.policyRevision = `mock-${++viewerRevision}`;
      return json({ accepted: true, watch: present(g, mediaItem).watch } satisfies V.WatchResponse);
    }
    if (method === 'POST' && (action === 'read' || action === 'reading-progress') && !mediaItem.media?.reading) fail('request', 'not_readable', 'Only books open in the reader');
    if (method === 'POST' && action === 'read') {
      const grant = await issueReadGrant(g.id, mediaItem, readingState(viewerId, mediaItem).reading);
      if (!grant) fail('source', 'media_not_generated', `Run bun ${bookGenerator} first`);
      return json(grant);
    }
    if (method === 'POST' && action === 'reading-progress') {
      const { locator, fraction, label, observedAt } = body as Partial<V.ReadingProgressRequest>;
      if (typeof locator !== 'string' || !locator || locator.length > 4096 || typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1
        || (label !== undefined && (typeof label !== 'string' || label.length > 200))
        || (observedAt !== undefined && (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt))))) fail('request', 'invalid_reading_progress', 'locator (1–4096 chars), fraction 0–1, an optional label up to 200 chars and an optional RFC3339 observedAt are required');
      // Parity captures all reopen at the seeded locator with the original Continue row.
      if (process.env.VELA_MOCK_READ_FREEZE === '1') return json({ accepted: true } satisfies V.Ack);
      const previous = readingState(viewerId, mediaItem);
      const updatedAt = readingWriteTime(previous.reading?.updatedAt, observedAt, Date.now());
      // An older observed write (a device syncing late) is acknowledged and dropped.
      if (updatedAt) setReadingState(viewerId, mediaItem.id, { reading: { locator, fraction, ...(label ? { label } : {}), updatedAt }, played: previous.played || fraction >= 0.98 });
      viewer.policyRevision = `mock-${++viewerRevision}`;
      return json({ accepted: true } satisfies V.Ack);
    }
  }
  if (titleMatch) {
    const requestedSeason = /^season-meridian-(\d+)$/.exec(titleMatch[1]);
    const requestedSeasonNumber = Number(requestedSeason?.[1]);
    const fixtureSeason = requestedSeasonNumber > 0 && requestedSeasonNumber <= mockSeasonCount
      ? detail('season-meridian-1')
      : undefined;
    const pluginPlatform = gamesFixture ? pluginPlatformDetail(titleMatch[1]) : undefined;
    if (pluginPlatform && titleMatch[2] === 'children') {
      fail('source', 'children_unavailable', 'Plugin children are unavailable', {}, 503);
    }
    const raw = pluginPlatform ?? detail(titleMatch[1]) ?? (fixtureSeason ? {
      ...fixtureSeason,
      title: {
        ...fixtureSeason.title,
        id: titleMatch[1],
        name: ['Borneo', 'The Australian Outback', 'Africa'][requestedSeasonNumber - 1] ?? `Season ${requestedSeasonNumber}`,
        seasonNumber: requestedSeasonNumber,
      },
      episodes: fixtureSeason.episodes?.map(episode => ({
        ...episode,
        id: `episode-${requestedSeasonNumber}-${episode.episodeNumber}`,
        seasonNumber: requestedSeasonNumber,
      })),
    } : undefined);
    if (!raw) fail('not-found', 'title_not_found', 'Title not found');
    const scaledSeasons = raw.title.kind === 'show' && mockSeasonCount > 0
      ? Array.from({ length: mockSeasonCount }, (_, index) => ({
          ...raw.title,
          id: `season-meridian-${index + 1}`,
          kind: 'season' as const,
          name: ['Borneo', 'The Australian Outback', 'Africa'][index] ?? `Season ${index + 1}`,
          showId: raw.title.id,
          showName: raw.title.name,
          seasonNumber: index + 1,
        }))
      : raw.seasons;
    const mockTitle = process.env.VELA_MOCK_RAW_RATING === '1' && raw.title.id === 'title-1-1'
      ? { ...raw.title, rating: 'gb/U' }
      : raw.title;
    const title = faults.tallTitleHeader && mockTitle.id === 'show-meridian' ? {
      ...mockTitle,
      artwork: [...mockTitle.artwork, artwork(mockTitle.id, 'logo')],
      summary: 'At a remote coastal weather station, a new team maps the strange rhythms of an isolated island. '
        + 'When the research equipment starts recording patterns that repeat across generations, the crew follows a trail '
        + 'of old weather logs and discovers why the station was built in the first place. Each clue forces them to '
        + 'reconsider who was there before them and what happened to the people who tried to leave.',
    } : mockTitle;
    const cast: V.TitleDetail['cast'] = raw.title.id === 'title-1-1'
      ? [...raw.cast, { name: 'Iris Chen', role: 'Radio operator' }]
      : raw.title.id === 'show-meridian'
        ? [{ name: 'Jules Fox', role: 'Station chief' }]
        : raw.title.id === 'episode-1-3' ? [{ name: 'Nora Pike', role: 'Visitor' }] : raw.cast;
    const d = { ...raw, crew: crewCredits(title.id) ?? raw.crew, title: present(g, title), seasons: scaledSeasons?.map(title => present(g, title)), episodes: raw.episodes?.map(title => present(g, title)), cast: cast.map(person => person.artwork ? { ...person, artwork: personArtwork(g) } : person) };
    if (faults.watchOrderFixture && method === 'GET' && url.searchParams.get('watchOrderNextUp') === '1') {
      if (title.id === 'episode-1-3') d.nextUp = present(g, allTitles.find(item => item.id === 'title-1-1')!);
      if (title.id === 'episode-1-2') d.nextUp = null;
    }
    if (faults.overlappingHomeProgress && title.id === overlapNextEpisode.showId) d.nextUp = present(g, overlapNextEpisode);
    if (method === 'GET' && titleMatch[2] === 'download/options') {
      return json(downloadOptions(d, url.searchParams.get('versionId')));
    }
    if (method === 'POST' && titleMatch[2] === 'download/prepare') return prepareDownload(req, g.id, d, body);
    if (method === 'POST' && titleMatch[2] === 'download') {
      return json(await issueDownload(g.id, g.viewer.id, d, body));
    }
    if (method === 'POST' && titleMatch[2] === 'watch') {
      const t = allTitles.find(t => t.id === titleMatch[1])!;
      updateFeedback(g, t.id, body);
      if (typeof body.favorite === 'boolean' && !ownerSwitches.favorites) fail('policy', 'feature_unavailable', 'Favorites are unavailable', {}, 403);
      if (g.viewer.id === 'viewer-second') {
        const watch = { ...secondViewerDefaultWatch, ...secondViewerWatch.get(t.id) };
        applyWatchChange(watch, body);
        secondViewerWatch.set(t.id, watch);
        return json({ accepted: true, watch } satisfies V.WatchResponse);
      }
      t.watch ??= { positionSeconds: 0, played: false, favorite: false, watchlisted: false };
      if (body.offline === true) {
        if (applyOfflineWatch(t.watch, body)) feedChanged();
        return json({ accepted: true } satisfies V.Ack);
      }
      applyWatchChange(t.watch, body);
      if (typeof body.played === 'boolean' && (t.kind === 'show' || t.kind === 'season')) {
        for (const episode of playlistTitles([t.id])) {
          episode.watch ??= { ...secondViewerDefaultWatch };
          applyWatchChange(episode.watch, { played: body.played });
        }
      }
      if (body.continueWatching === false) removedContinue.add(t.id);
      if (body.watchlisted === true) watchlistedAt.set(t.id, ++watchlistOrder);
      if (body.watchlisted === false) watchlistedAt.delete(t.id);
      if (typeof body.played === 'boolean' || typeof body.watchlisted === 'boolean' || body.continueWatching === false) feedChanged();
      viewer.policyRevision = `mock-${++viewerRevision}`;
      return json({ accepted: true, watch: present(g, t).watch } satisfies V.WatchResponse);
    }
    if (method === 'GET' && !titleMatch[2] && faults.titleGuideFixture) {
      const mode = titleGuideFixtureMode(faults.titleGuideFixture, d.title.id, g.id);
      if (mode) {
        const answer = { ...servedExtras(d), ...mockTitleGuide(mode) };
        return answer.titleDetailsPending ? partial(answer) : cached(req, answer, g.id);
      }
    }
    if (method === 'GET' && !titleMatch[2] && coldTitle(d.title.id)) return partial({ ...d, extras: [], pending: ['extras'], refreshAfterMs: 2000 });
    if (method === 'GET' && titleMatch[2] !== 'download') return cached(req, titleMatch[2] === 'children' ? page(d.seasons ?? d.episodes ?? [], url, g, d.title.id) : titleMatch[2] === 'extras' ? { items: servedExtras(d).extras } : servedExtras(d), g.id);
  }
  const searchOwner = () => JSON.stringify([g.viewer.id, g.device.id]);
  if (method === 'GET' && path === '/search/updates' && faults.typeAheadSearch) {
    const answer = await getTypeAheadUpdates(searchOwner(), url.searchParams.get('handle') ?? '', url.searchParams.get('after'), req.signal);
    if (typeof answer === 'number') fail('request', 'search_updates_unavailable', 'Search updates unavailable', {}, answer);
    return json(answer);
  }
  if (method === 'POST' && path === '/search') {
    if (typeof body.query !== 'string' || !Number.isInteger(body.generation) || !['fast', 'descriptive', ...(capabilities.features.unifiedSearch ? ['auto'] : []), ...(faults.typeAheadSearch ? ['typeahead'] : [])].includes(body.mode)) fail('request', 'invalid_search', 'Query, generation and mode required');
    if (body.sort && !capabilities.searchSorts!.some(s => s.id === body.sort)) fail('request', 'invalid_sort', 'Invalid sort');
    if (body.direction !== undefined && !['asc', 'desc'].includes(body.direction)) fail('request', 'invalid_direction', 'Invalid direction');
    if (body.kind !== undefined && !capabilities.searchKinds!.some(k => (typeof k === 'string' ? k : k.id) === body.kind)) fail('request', 'invalid_kind', 'Invalid kind');
    if (body.kind && faults.searchFilterDelayMs) await Bun.sleep(faults.searchFilterDelayMs);
    if (body.library !== undefined && !visibleLibraries.some(l => l.id === body.library)) fail('request', 'invalid_library', 'Invalid library');
    // A media library's search reaches every level in it (an artist's albums and their tracks), as
    // Ether's does; leaves (tracks, parts, episodes) are searched only within a library.
    const mediaScope = !!body.library && isMedia(body.library);
    const libraryIds = body.library ? new Set<string>() : undefined;
    const within = (id: string): void => { if (!libraryIds || libraryIds.has(id)) return; libraryIds.add(id); if (mediaScope) for (const child of mediaChildren(id)) within(child.id); };
    if (body.library) for (const entry of libraryEntries(body.library)) if (entry.kind === 'title') within(entry.title.id);
    const terms = body.query.toLowerCase().split(/\s+/).filter(Boolean);
    const searchable = [...titles.map(title => present(g, title)), ...(mediaEnabled ? [...mediaGroups.artists, ...mediaGroups.albums, ...(levelsEnabled ? mediaGroups.concerts : []), ...mediaGroups.series, ...mediaGroups.books, ...mediaGroups.audiobooks, ...mediaGroups.shows, ...(mediaScope ? [...mediaGroups.tracks, ...mediaGroups.parts, ...mediaGroups.episodes] : [])].filter(t => !isHiddenDuplicateTitle(g.viewer.id, t.id)).map(t => present(g, t)) : [])];
    // Within a media library a title is found by the people it credits too (an artist's songs, an author's books).
    const named = (t: V.Title) => mediaScope ? `${t.name} ${(t.media?.credits ?? []).map(credit => credit.name).join(' ')} ${(t.media?.parents ?? []).filter(parent => parent.role === 'artist').map(parent => parent.name).join(' ')}` : t.name;
    const found = (byName: boolean) => searchable.filter(t => (!libraryIds || libraryIds.has(t.id)) && (!body.kind || t.kind === body.kind) && terms.every((term: string) => (byName ? named(t) : `${t.name} ${t.summary} ${t.genres.join(' ')}`).toLowerCase().includes(term)));
    // Auto (unified search): titles by name; description matches only when no name matches.
    const typeAhead = body.mode === 'typeahead';
    if (typeAhead && !['typing', 'submitted'].includes(body.intent)) fail('request', 'invalid_search_intent', 'Search intent required');
    const typeAheadFixture = typeAhead && body.query === typeAheadQuery;
    const fixture = typeAheadFixture ? typeAheadIds.flatMap(id => searchable.filter(t => t.id === id && (!libraryIds || libraryIds.has(id)) && (!body.kind || t.kind === body.kind))) : [];
    const byName = body.mode === 'descriptive' ? [] : found(true);
    const items = typeAheadFixture ? fixture.slice(0, 1) : body.mode === 'fast' || typeAhead || byName.length ? byName : found(false);
    const match = body.mode !== 'auto' ? undefined : byName.length ? 'title' : items.length ? 'description' : 'none';
    if (body.sort && body.sort !== 'relevance') items.sort((a, b) => (body.direction === 'desc' ? -1 : 1) * (body.sort === 'title' ? a.name.localeCompare(b.name) : (a.year ?? 0) - (b.year ?? 0)));
    const paging = new URL(url); if (body.cursor) paging.searchParams.set('cursor', body.cursor); if (body.limit) paging.searchParams.set('limit', String(body.limit));
    if (typeAhead) paging.searchParams.set('limit', String(Math.min(typeAheadFeature.maxCards, Math.max(1, Number(body.limit) || typeAheadFeature.maxCards))));
    const titlePage = page(items, paging, g, `search:${body.mode}:${typeAhead ? body.generation : ""}:${body.query}:${body.sort ?? ""}:${body.direction ?? ""}:${body.kind ?? ""}:${body.library ?? ""}`);
    const limit = Number(paging.searchParams.get('limit') ?? 50);
    const matches = (text: string) => terms.length > 0 && terms.every((term: string) => text.toLowerCase().includes(term));
    const now = Date.now();
    const programmes = body.mode !== 'descriptive' && !body.library ? guide(now, now + 86400000, []).filter(p => matches(`${p.name} ${p.episodeTitle ?? ''} ${p.summary ?? ''} ${(p.genres ?? []).join(' ')}`)).slice(0, limit) : [];
    const parentIds = new Set(programmes.map(p => p.channelId));
    const live = body.mode !== 'descriptive' && !body.library ? {
      channels: channels.filter(c => matches(`${c.number} ${c.name} ${c.group ?? ''} ${(c.guides ?? []).map(g => g.name).join(' ')}`)).slice(0, limit),
      programmes,
      programmeChannels: channels.filter(c => parentIds.has(c.id)),
    } : undefined;
    if (typeAhead) {
      const updates = typeAheadFixture && body.intent === 'submitted' && !body.cursor
        ? beginTypeAheadUpdates(searchOwner(), body, fixture, faults.typeAheadUpdateDelayMs) : undefined;
      return json({
        query: body.query, generation: body.generation, match: items.length ? 'title' : 'none',
        items: titlePage.items.map(leanCard), nextCursor: titlePage.nextCursor, live, updates,
      } satisfies V.TypeAheadSearchResponse);
    }
    return json({ ...titlePage, query: body.query, generation: body.generation, ...(live ? { live } : {}), ...(match ? { match, state: 'complete' as const } : {}) } satisfies V.SearchResponse);
  }
  if (path.startsWith('/search/ai')) fail('policy', 'feature_unavailable', 'AI search unavailable');
  if (method === 'POST' && path === '/interactions') {
    if (!Array.isArray(body.interactions) || body.interactions.length > 100 || body.interactions.some((i: V.Interaction) => !validReceipt(g, i.receiptToken) || !['visible', 'selected', 'played'].includes(i.kind))) fail('request', 'invalid_receipt', 'Invalid interaction receipt');
    return json({ accepted: true });
  }
  const screens = await screensApi(req, url, method, path, g.viewer.id, () => !g.revoked && g.expires > Date.now(), fail, body);
  if (screens) return screens;
  if (sportsEnabled && method === 'POST' && path === '/multiview') {
    if (!body.device?.id) fail('request', 'device_required', 'Device required');
    return json(createGroup(g.id));
  }
  const multiviewMatch = /^\/multiview\/([^/]+)$/.exec(path);
  if (sportsEnabled && method === 'DELETE' && multiviewMatch) {
    endGroup(g.id, decodeURIComponent(multiviewMatch[1]!), fail, id => { const s = sessions.get(id); if (s && s.plan.state !== 'ended') applyCommand(s, { kind: 'stop', idempotencyKey: 'multiview-end', sourceGeneration: s.plan.sourceGeneration, seekGeneration: s.plan.seekGeneration }); });
    return json({ accepted: true });
  }
  const reminder = liveReminderRoute(method, path, url, body, { id: g.viewer.id, deviceId: g.device.id },
    guideProgramme, id => faults.noLiveChannels ? undefined : channelById.get(id), fail);
  if (reminder) return reminder;
  const recordingAnswer = liveRecordingRoute(method, path, url, body, g.viewer.id, fail, guideProgramme,
    (channelId, from, until) => guide(from, until, [channelId]));
  if (recordingAnswer) {
    return path === '/live/recordings' && method === 'GET'
      ? Response.json(recordingAnswer, { headers: { 'Cache-Control': 'private, no-store' } })
      : json(recordingAnswer);
  }
  if (method === 'GET' && path === '/live/channels') {
    const lineup = faults.noLiveChannels ? [] : faults.failingChannels
      ? channels.map((channel, index): V.Channel => index < 2
        ? { ...channel, failing: index === 0 ? 'recently' : 'for_a_day' } : channel)
      : channels;
    const revision = `${faults.noLiveChannels}:${faults.failingChannels}`;
    const batch = capabilities.features.liveLineupBatch;
    if (url.searchParams.get('compact') === '1' && batch?.available) {
      const input = Number(url.searchParams.get('limit'));
      const limit = Number.isInteger(input) && input > 0 ? Math.min(input, batch.maxLimit) : 50;
      const query = new URL(url);
      query.searchParams.set('limit', String(limit));
      return cached(req, page(lineup, query, g, `channels:compact:${limit}:${revision}`, 50, batch.maxLimit), g.id);
    }
    return cached(req, page(lineup, url, g, `channels:${revision}`), g.id);
  }
  if (method === 'GET' && path === '/live/guide') {
    const from = Date.parse(url.searchParams.get('from') ?? ''), until = Date.parse(url.searchParams.get('until') ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 86400000) fail('request', 'invalid_window', 'Guide window must be positive and <=24h');
    const ids = (url.searchParams.get('channelIds') ?? '').split(',').filter(Boolean);
    return cached(req, { ...page(faults.noLiveChannels ? [] : guide(from, until, ids), url, g, `guide:${from}:${until}:${ids.join(',')}:${faults.guideProgrammeArtwork}:${faults.guideMidnightEpochMinute}:${faults.guideFirstChannelGap}`), from: new Date(from).toISOString(), until: new Date(until).toISOString() }, g.id);
  }
  if (method === 'POST' && path === '/live/guide/window' && capabilities.liveGuideWindow) {
    const from = Date.parse(body.from), until = Date.parse(body.until);
    const ids = body.channelIds as string[];
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 3 * 3600000
      || !Array.isArray(ids) || !ids.length || ids.length > 128 || new Set(ids).size !== ids.length
      || ids.some(id => !channels.some(channel => channel.id === id))) fail('request', 'invalid_window', 'Invalid complete guide window');
    const programmes = guide(from, until, ids);
    if (programmes.length > 20000) fail('request', 'guide_window_too_dense', 'Guide window is too dense', { suggest: { maxChannels: Math.max(1, Math.floor(ids.length / 2)), maxWindowMinutes: 90 } });
    const unavailable = new Set((process.env.VELA_MOCK_GUIDE_UNAVAILABLE ?? '').split(','));
    const now = Date.now();
    const answer: V.GuideWindowResponse = { from: new Date(from).toISOString(), until: new Date(until).toISOString(),
      revision: mac(JSON.stringify([from, until, ids, programmes.map(p => [p.id, listingNames.get(p.id)]), [...unavailable]])),
      validUntil: new Date(Math.min((Math.floor(now / 300000) + 1) * 300000, ids.some(id => unavailable.has(id)) ? now + 60000 : Infinity)).toISOString(),
      channels: ids.map(channelId => ({ channelId, state: unavailable.has(channelId) ? 'unavailable' : 'ready', programmes: unavailable.has(channelId) ? [] : programmes.filter(p => p.channelId === channelId),
        ...(channelById.get(channelId)?.archiveDays ? { archiveDays: channelById.get(channelId)!.archiveDays } : {}) })),
    };
    return cached(req, answer, g.id);
  }
  if (method === 'POST' && path === '/playback') {
    // A shaping replacement carries the selected tracks into the new play, as Ether does.
    if (!(audioShapingFixture.enabled && body.audioShaping) && (body.audioTrackId !== undefined || body.subtitleTrackId != null)) {
      fail('policy', 'feature_unavailable', 'Initial track selection is unavailable; use native HLS audio and sidecar subtitles');
    }
    if (!body.client || [body.titleId, body.channelId, body.extraId].filter(Boolean).length !== 1) fail('request', 'invalid_target', 'Exactly one playback target required');
    const mediaTarget = body.titleId ? findMediaTitle(body.titleId) : undefined;
    if (mediaTarget?.airDate === '2099-12-11') fail('source', 'title_unreleased', 'title unreleased', {}, 409);
    // A video child (a concert) plays through the ordinary video path, whatever its library holds.
    const videoChild = mediaTarget && levelsEnabled && isVideoChild(mediaTarget) ? mediaTarget : undefined;
    const listening = videoChild ? undefined : mediaTarget;
    if (listening) {
      if (faults.musicSecondTrackUnavailable && listening.id === 'track-gapless-sweep-aac-1-02') {
        fail('source', 'playback_unavailable', 'This track cannot play right now', {}, 409);
      }
      const source = audioSourceFor(listening.id);
      if (!source) fail('request', 'not_playable', listening.media?.reading ? 'Books open with POST /titles/:id/read' : 'Select a track, audiobook or part to play');
      if (faults.capacityExhausted) fail('capacity', 'capacity_exhausted', 'Mock capacity exhausted');
      if (body.positionSeconds !== undefined && (!Number.isFinite(body.positionSeconds) || body.positionSeconds < 0 || body.positionSeconds > source.durationSeconds)) fail('request', 'invalid_position', `Position must be 0–${source.durationSeconds}`);
      const faulted = startFault(g, body, 'audioStartPending');
      if (faulted) return json(faulted);
      const s = await createAudioSession(g.id, body, listening);
      if (!s) fail('source', 'media_not_generated', `Run bun ${musicGenerator} first`);
      audioHandoff?.starts.push({ titleId: listening.id, prepared: body.idempotencyKey?.startsWith('prepare-title-') === true, status: 200, sessionId: s.plan.sessionId });
      return json(s.plan);
    }
    const channel = channels.find(c => c.id === body.channelId);
    const fullReminders = channel && reminderFull();
    if (fullReminders) fail('capacity', 'provider_connection_cap', 'No stream is free right now.',
      { retry: { allowed: false }, details: { provider: 'Mock Live TV', max: 1, inUse: 1, ...(fullReminders === 'recording' && { recording: true }) } }, 409);
    if (channel && faults.liveTuneDelayMs) await Bun.sleep(faults.liveTuneDelayMs);
    const title = videoChild ?? allTitles.find(t => t.id === body.titleId), extra = extras.find(e => e.id === body.extraId);
    if (!title && !extra && !channel) fail('not-found', 'title_not_found', 'Playback target not found');
    const trace = videoPlaybackTrace;
    const tracedStart: NonNullable<typeof videoPlaybackTrace>['starts'][number] | undefined =
      trace && title?.id === trace.titleId ? {} : undefined;
    if (tracedStart) trace!.starts.push(tracedStart);
    if (title && faults.videoStartDelayOnceMs) {
      const delay = faults.videoStartDelayOnceMs;
      faults.videoStartDelayOnceMs = 0;
      await Bun.sleep(delay);
    }
    // VELA_MOCK_DOWN_CHANNELS (ids or numbers): channels whose provider is down, refused as final the way a lab's broken tuner is.
    if (channel && (process.env.VELA_MOCK_DOWN_CHANNELS ?? '').split(',').some(down => down && (down === channel.id || down === String(channel.number)))) fail('source', 'network', 'The connection to the Live TV provider failed.', {}, 503);
    if (title && !['movie', 'episode'].includes(title.kind)) fail('request', 'not_playable', 'Select an episode to play');
    if (title && !channel && !extra) { const faulted = startFault(g, body, 'videoStartPending'); if (faulted) return json(faulted); }
    // A programme from the channel's archive (spec C3): an ended one, or the one on air from its start.
    const archive = channel && (body.programmeId || body.startAt) ? archiveRange(body, channel, id => {
      const start = Number(id.slice(id.lastIndexOf(':') + 1));
      return Number.isFinite(start) ? guide(start - 1, start + 1, [channel.id]).find(p => p.id === id) : undefined;
    }, fail) : undefined;
    const versionData = title && !videoChild ? versionsFor(title.id, g.id) : undefined;
    const requestedVersion = body.versionId ? versionData?.versions.find(version => version.id === body.versionId) : undefined;
    if (body.versionId && !requestedVersion) fail('request', 'invalid_version', 'Unknown version');
    if (title && !channel && !extra && faults.versionRestartUnavailableOnce) {
      faults.versionRestartUnavailableOnce = false;
      fail('source', 'version_unavailable', 'The previous release is unavailable', {}, 409);
    }
    if (requestedVersion?.availability === 'unavailable') {
      fail('source', 'version_unavailable', requestedVersion.note || 'Version unavailable', { reason: requestedVersion.unavailableReason }, 409);
    }
    if (body.multiview !== undefined) admitTile(g.id, body.multiview, channel?.id, id => { const s = sessions.get(id); return !!s && s.plan.state !== 'ended'; }, fail);
    if (faults.capacityExhausted) fail('capacity', 'capacity_exhausted', 'Mock capacity exhausted');
    if (title?.disc && !channel && !extra) {
      const position = body.positionSeconds ?? title.watch?.positionSeconds ?? 0;
      if (!Number.isFinite(position) || position < 0 || position > 8) fail('request', 'invalid_position', 'Disc feature is eight seconds');
      return json(discFeaturePlan(g.id, title.id, position).plan);
    }
    if (!await Bun.file(`${mediaRoot}/master.m3u8`).exists()) fail('source', 'media_not_generated', 'Run mock-server/scripts/make-media.ts first');
    if (body.positionSeconds === undefined) body = { ...body, positionSeconds: title?.watch?.positionSeconds ?? 0 };
    if (body.positionSeconds !== undefined && (!Number.isFinite(body.positionSeconds) || body.positionSeconds < 0 || body.positionSeconds > fixtureDurationSeconds)) fail('request', 'invalid_position', `Synthetic fixture is ${fixtureDurationSeconds} seconds`);
    const pendingMode = url.searchParams.get('pendingCodecs');
    let pending: { neverVerify: boolean; pathId: string } | undefined;
    if (pendingMode !== null) {
      if (!['true', 'never'].includes(pendingMode)) fail('request', 'invalid_pending_codecs', 'Use pendingCodecs=true or never');
      const pathId = url.searchParams.get('pendingCodecPath') ?? 'transcode';
      if (!['transcode', 'transcode-mse'].includes(pathId) || body.channelId || !body.client.mse || body.allowTranscode === false || faults.fallbackUnavailable) fail('request', 'invalid_pending_codecs', 'Pending-codec fixture requires a VOD MSE transcode path');
      if (pathId === 'transcode-mse' && !await Bun.file(`${mediaRoot}/mse.json`).exists()) fail('source', 'media_not_generated', 'Generate the separate audio MSE fixture first');
      pending = { neverVerify: pendingMode === 'never', pathId };
    }
    const selectedVersionId = body.versionId ?? versionData?.selectedVersionId;
    const s = await createSession(g.id, body, pending, versionData ? { ...versionData, selectedVersionId } : undefined,
      !!tracedStart && trace?.stallFixedQuality);
    if (pending && !s.plan.paths.some(p => p.id === pending.pathId)) { sessions.delete(s.plan.sessionId); fail('source', 'media_not_generated', 'Requested MSE fixture is unavailable'); }
    if (body.multiview && channel) { placeTile(body.multiview, channel.id, s.plan.sessionId); capTileHeight(s.plan, body.multiview); }
    if (channel) s.liveEvent = liveEventOnChannel(channel.id);
    if (channel && archive) {
      archivePlan(s.plan, (s.plan.paths[0]?.url ?? '').replace(/\/live\/master\.m3u8$/, ''), channel, archive);
      // Only the programme on air is the game on air.
      if (!archive.airing) s.liveEvent = null;
    }
    if (tracedStart) {
      const { sessionId, sourceGeneration, selectedVersionId } = s.plan;
      Object.assign(tracedStart, { sessionId, sourceGeneration, selectedVersionId });
      if (trace?.slowStartup && trace.starts[0] === tracedStart) {
        s.plan.fallback = { state: 'preparing' };
        trace.slowStartup.releaseAt = Date.now() + 13_000;
      }
    }
    const response = json(s.plan);
    if (title && !channel && !extra && faults.endVideoAtStart > 0) {
      faults.endVideoAtStart--;
      // The start reply advertises a playable session. Its first snapshot is terminal and
      // the media route rejects all reads because the session is already closed.
      s.plan.state = 'ended';
      s.plan.endReason = 'The encoder could not open the source.';
      publish(s);
    }
    return response;
  }
  const sheet = /^\/sessions\/([^/]+)\/trickplay\/([^/]+)\/([^/]+)\.jpg$/.exec(path);
  if (sheet && method === 'GET') return trickplaySheet(currentSession(sheet[1]!, g).plan, sheet[2]!, sheet[3]!, req);
  const subtitles = /^\/sessions\/([^/]+)\/subtitles\/([^/]+)$/.exec(path);
  if (subtitles) {
    if (!subtitleSearchEnabled) fail('policy', 'feature_unavailable', 'Subtitle search is unavailable');
    const s = currentSession(subtitles[1]!, g);
    if (s.plan.state === 'ended') fail('conflict', 'session_ended', 'Session ended');
    if (method === 'GET' && subtitles[2] === 'search') {
      const language = url.searchParams.get('language');
      if (language !== null && !subtitleLanguages.includes(language)) fail('request', 'invalid_language', 'Not a searchable subtitle language');
      return json(searchSubtitles(s.plan, language));
    }
    if (method === 'POST') {
      const offerId = decodeURIComponent(subtitles[2]!);
      const before = JSON.stringify([s.plan.subtitleTracks.length, s.plan.selectedSubtitleTrackId]);
      const reply = downloadSubtitle(s.plan, `/sessions/media/${s.plan.sessionId}/${s.mediaToken}`, offerId);
      if (!reply) fail('not-found', 'offer_not_found', 'Search again: that subtitle is no longer offered');
      if (!('sessionId' in reply)) return Response.json(reply, { status: 202, headers: { 'Cache-Control': 'no-store' } });
      if (JSON.stringify([s.plan.subtitleTracks.length, s.plan.selectedSubtitleTrackId]) !== before) publish(s);
      return json(s.plan);
    }
  }
  const match = /^\/sessions\/([^/]+)(?:\/(events|commands|observations|warm))?$/.exec(path);
  if (match) {
    const preview = previewSessions.get(match[1]);
    if (preview) {
      if (preview.owner !== g.id) fail('not-found', 'session_not_found', 'Preview not found');
      if (method !== 'POST' || match[2] !== 'commands' || body.kind !== 'stop') fail('policy', 'preview_command_unavailable', 'Preview sessions accept only stop');
      checkGenerations(body, { sourceGeneration: preview.grant.sourceGeneration, seekGeneration: preview.grant.seekGeneration });
      return json(stopPreview(preview));
    }
    const s = currentSession(match[1], g);
    if (duringSessionOutage(s)) fail('transient', 'network', 'Mock server outage', {}, 503);
    if (method === 'POST' && match[2] === 'warm') {
      const { variant, height } = body;
      if ((variant === undefined) === (height === undefined) ||
        (variant !== undefined && (!Number.isInteger(variant) || variant < 0)) ||
        (height !== undefined && (!Number.isInteger(height) || height <= 0))) {
        fail('request', 'invalid_variant', 'Provide one rendition variant or height');
      }
      const path = s.plan.paths.find(path => path.id === s.plan.selectedPathId);
      if (faults.adaptiveWarmReplyDelayMs > 0) await Bun.sleep(faults.adaptiveWarmReplyDelayMs);
      const rejected = faults.adaptiveWarmRejects > 0;
      if (rejected) faults.adaptiveWarmRejects--;
      const result = adaptiveWarm(path?.adaptive === true ? s.plan.ladder : undefined, { variant, height }, rejected || Date.now() - (s.adaptiveWarmAt ?? 0) < 2000);
      if (result.warming) s.adaptiveWarmAt = Date.now();
      return Response.json(result, { status: 202, headers: { 'Cache-Control': 'no-store' } });
    }
    if (method === 'GET') {
      if (match[2] !== 'events') return json(snapshot(s));
      const trace = videoPlaybackTrace;
      if (trace?.slowStartup?.dropEvents && trace.starts[0]?.sessionId === s.plan.sessionId) {
        trace.slowStartup.dropEvents = false;
        return new Response(': interrupted\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      }
      return events(s, req, () => !g.revoked && g.expires > Date.now());
    }
    if (method === 'POST' && ['commands', 'observations'].includes(match[2])) {
      const reuse = match[2] === 'commands' && body.kind === 'seek' ? body.reusePublishedOutput : undefined;
      if (reuse) {
        const replay = s.retainedReplies?.get(body.idempotencyKey);
        if (replay) return json(replay);
      }
      const implicitReplan = match[2] === 'commands' && body.kind === 'replan'
        && body.sourceGeneration == null && body.seekGeneration == null;
      if (!implicitReplan) checkGenerations(body, { sourceGeneration: s.plan.sourceGeneration, seekGeneration: s.plan.seekGeneration });
      if (match[2] === 'commands' && body.kind === 'seek' && switchBeforeSeek.delete(s)) {
        const replacement = s.plan.versions?.[2];
        if (!replacement || replacement.id === s.plan.playingVersionId) fail('request', 'invalid_fixture', 'The seek race requires a second release');
        applyCommand(s, { kind: 'version', versionId: replacement.id, sourceGeneration: s.plan.sourceGeneration,
          seekGeneration: s.plan.seekGeneration, idempotencyKey: 'switch-before-seek' });
        checkGenerations(body, { sourceGeneration: s.plan.sourceGeneration, seekGeneration: s.plan.seekGeneration });
      }
      if (s.plan.state === 'ended') fail('conflict', 'session_ended', 'Session ended');
      if (match[2] === 'observations') {
        if (!Number.isInteger(body.sequence) || body.sequence < 1 || !Array.isArray(body.playableRanges) || !Number.isFinite(body.positionSeconds) || !['playing','paused','buffering','ended'].includes(body.state)) fail('request', 'invalid_observation', 'Invalid observation');
        if (body.sequence <= observationFloor(s)) return json({ accepted: true });
        if (audioHandoff && s.plan.media === 'audio' && body.sequence > s.sequence) {
          const states = audioHandoff.observations[s.plan.sessionId] ??= [];
          if (!states.includes(body.state)) states.push(body.state);
        }
        const trace = videoPlaybackTrace;
        if (trace && s.plan.titleId === trace.titleId && body.sequence > s.sequence) {
          const generations = trace.observations[s.plan.sessionId] ??= [];
          if (!generations.includes(s.plan.sourceGeneration)) generations.push(s.plan.sourceGeneration);
        }
        observe(s, body);
        if (body.state === 'ended') recordPlayback(s, true);
        return json({ accepted: true });
      }
      if (body.kind === 'prepare-fallback') fail(faults.capacityExhausted ? 'capacity' : 'policy', faults.capacityExhausted ? 'capacity_exhausted' : 'feature_unavailable', 'Proactive fallback not implemented');
      if (body.kind === 'version') {
        if (!s.plan.titleId || !s.plan.versions) fail('policy', 'feature_unavailable', 'Versions are unavailable for this session');
        const version = s.plan.versions.find(version => version.id === body.versionId);
        if (!version) fail('request', 'invalid_version', 'Unknown version');
        if (version.availability === 'unavailable') {
          fail('source', 'version_unavailable', version.note || 'Version unavailable', { reason: version.unavailableReason }, 409);
        }
        if (faults.versionSwitchUnavailableOnce > 0) {
          const mode = faults.versionSwitchUnavailableOnce;
          faults.versionSwitchUnavailableOnce = 0;
          if (mode >= 2) {
            // Publish the loss before refusing the command, even if a player can
            // still report progress from its buffered outgoing frames.
            s.mediaFrozen = true;
            s.plan.sourceFailure = 'version_unavailable';
            publish(s);
            if (mode === 2) faults.versionRestartUnavailableOnce = true;
            else if (mode === 3) faults.videoStartDelayOnceMs = 30_000;
            else faults.videoStartPreparing = 23;
            await Bun.sleep(500);
          } else {
            // Give the outgoing engine time to report progress while the command is in flight.
            await Bun.sleep(1800);
          }
          fail('source', 'version_unavailable', 'The requested release is unavailable', {}, 409);
        }
        if (faults.versionSwitchCapacityOnce) {
          faults.versionSwitchCapacityOnce = false;
          fail('capacity', 'playback_capacity', 'No playback stream is free right now.');
        }
        if (faults.versionSwitchStallMs > 0) {
          await Bun.sleep(faults.versionSwitchStallMs);
          fail('source', 'version_preparing', 'Version is preparing', { retry: { allowed: true, afterSeconds: 2, maxAttempts: 3 } }, 503);
        }
        if (faults.failVersionSwitchOnce) {
          faults.failVersionSwitchOnce = false;
          s.plan.state = 'ended';
          fail('playback', 'version_switch_failed', 'Replacement failed after the previous stream closed', {}, 409);
        }
        if (faults.keepVersionOnSwitchOnce) {
          faults.keepVersionOnSwitchOnce = false;
          return json(s.plan);
        }
        const prepareKey = `${s.plan.sessionId}:${version.id}`;
        if (version.availability === 'fetch' && !preparedVersions.has(prepareKey)) {
          preparedVersions.add(prepareKey);
          fail('source', 'version_preparing', 'Version is preparing', { retry: { allowed: true, afterSeconds: 1, maxAttempts: 3 } }, 503);
        }
      }
      if (body.kind === 'replan') {
        if (!Number.isFinite(body.maxHeight) || body.maxHeight <= 0) fail('request', 'invalid_command', 'maxHeight must be a positive number');
        return json(replanTile(s.plan, body.maxHeight));
      }
      if (!['seek', 'pause', 'resume', 'stop', 'tracks', 'switch', 'version', 'goLive'].includes(body.kind)) fail('request', 'invalid_command', 'Unknown command');
      checkTimeshiftCommand(s.plan, body, fail);
      if (body.kind === 'goLive') { goLive(s.plan, (s.plan.paths[0]?.url ?? '').replace(/\/live\/(archive\/[^/]+\/[^/]+\/)?master\.m3u8$/, '')); publish(s); return json(s.plan); }
      const duration = s.plan.durationSeconds ?? fixtureDurationSeconds;
      if (body.kind === 'seek' && !s.plan.live && (!Number.isFinite(body.positionSeconds) || body.positionSeconds < 0 || body.positionSeconds > duration)) fail('request', 'invalid_position', `Position must be 0–${duration}`);
      if (reuse) {
        if (!Number.isSafeInteger(reuse.throughObservationSequence) || reuse.throughObservationSequence < 0)
          fail('request', 'invalid_observation_sequence', 'Invalid observation watermark');
        if (faults.publishedSeekEvictsOnce) {
          faults.publishedSeekEvictsOnce = false;
          publishRanges(s, []);
        }
        if (!s.plan.publishedSeek || !snapshot(s).publishedRanges.some(range =>
          range.startSeconds <= body.positionSeconds && body.positionSeconds < range.endSeconds))
          fail('conflict', 'seek_range_unavailable', 'Published seek range unavailable', {}, 409);
        s.observationFloor = { source: s.plan.sourceGeneration, seek: s.plan.seekGeneration,
          sequence: Math.max(observationFloor(s), reuse.throughObservationSequence) };
        s.plan.positionSeconds = body.positionSeconds;
        publish(s);
        (s.retainedReplies ??= new Map()).set(body.idempotencyKey, cloneJson(s.plan));
        return json(s.plan);
      }
      const bitmapBurn = s.imageSubtitles && body.burnImageSubtitles === true &&
        s.plan.subtitleTracks.some(track => track.id === body.subtitleTrackId && track.delivery?.kind === 'external' &&
          track.delivery.format === 'pgs' && track.delivery.canBurnIn);
      if (body.kind === 'tracks' && !sidecarFixture.enabled && !bitmapBurn) fail('policy', 'feature_unavailable', 'Changing active tracks needs a new source');
      // A switch by bitrate (Ether 0.3.25): the highest offered rung whose peak is under the cap, at the session's position
      // unless the command names one; 422 quality_unavailable when none fits.
      let byBitrate = false;
      if (body.kind === 'switch' && !('pathId' in body)) {
        if (!Number.isInteger(body.maxBitrate) || body.maxBitrate <= 0) fail('request', 'invalid_command', 'maxBitrate must be a positive integer');
        // A path of one quality is a rung at its peak; the mock's adaptive transcode is one at its lowest rendition.
        const peak = (p: V.PlaybackPath) => p.quality?.bitrate ?? (p.kind === 'transcode' && p.qualities.length ? Math.min(...p.qualities.map(q => q.bitrate)) : Infinity);
        const rung = s.plan.paths.filter(p => peak(p) <= body.maxBitrate && (p.readiness === 'ready' || p.readiness === 'on-demand'))
          .sort((a, b) => peak(b) - peak(a))[0];
        if (!rung) fail('playback', 'quality_unavailable', 'No offered quality fits the bitrate', {}, 422);
        body = { kind: 'switch', pathId: rung.id, atSeconds: body.atSeconds ?? s.plan.positionSeconds, idempotencyKey: body.idempotencyKey,
          sourceGeneration: body.sourceGeneration, seekGeneration: body.seekGeneration };
        byBitrate = true;
      }
      // A native player switches from where it plays (its position, not a boundary); Ether starts the adaptive path and
      // its fixed rungs at the boundary at or before it. The mock does so for those paths only.
      if (body.kind === 'switch' && 'pathId' in body && Number.isFinite(body.atSeconds)) {
        const p = s.plan.paths.find(p => p.id === body.pathId);
        const at = body.atSeconds as number;
        const boundary = p && (p.adaptive || /^quality-\d+p$/.test(p.id)) ? p.boundaries.filter(b => b.atSeconds <= at).at(-1) : undefined;
        if (boundary) body = { ...body, atSeconds: boundary.atSeconds };
      }
      if (body.kind === 'switch' && 'pathId' in body) { const p = s.plan.paths.find(p => p.id === body.pathId); if (!p) fail('not-found', 'path_not_found', 'Unknown path'); if (p.kind === 'transcode' && faults.capacityExhausted) fail('capacity', 'capacity_exhausted', 'Mock capacity exhausted'); if (p.kind === 'transcode' && faults.fallbackUnavailable) fail('source', 'fallback_unavailable', 'Fallback unavailable'); if (!byBitrate && !sidecarFixture.enabled && !(faults.unindexedMkv && p.id === 'remux') && !p.boundaries.some(b => b.atSeconds === body.atSeconds && (!s.plan.selectedAudioTrackId || b.audioTrackIds.includes(s.plan.selectedAudioTrackId)) && (!s.plan.selectedSubtitleTrackId || b.subtitleTrackIds.includes(s.plan.selectedSubtitleTrackId)))) fail('conflict', 'unsafe_boundary', 'No proven switch boundary'); }
      if (body.kind === 'stop') {
        recordPlayback(s, false);
        lastStopped.set(s.owner, s.plan.sessionId);
        if (videoPlaybackTrace && s.plan.titleId === videoPlaybackTrace.titleId) {
          videoPlaybackTrace.stops.push({ sessionId: s.plan.sessionId, sourceGeneration: s.plan.sourceGeneration });
        }
      }
      const plan = applyCommand(s, body);
      if (body.kind === 'seek' && plan.state === 'ended') recordPlayback(s, true);
      // Freeze only the outgoing session, as soon as its fixed rendition is authorized.
      const qualityTrace = videoPlaybackTrace;
      if (qualityTrace?.stallFixedQuality && qualityTrace.starts[0]?.sessionId === s.plan.sessionId &&
          body.kind === 'switch' && /^quality-\d+p$/.test(s.plan.selectedPathId)) s.mediaFrozen = true;
      return json(plan);
    }
  }
  fail('not-found', 'endpoint_not_found', 'Endpoint not found');
}

async function dispatch(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === '/__admin/stalled-appearance-catalog') {
    // Send the headers and leave the catalog body incomplete until the browser gives up.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"documents":['));
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
  if (url.pathname.startsWith('/jellyfin/')) return mockJellyfin(req, url);
  const counter = mockCounterResource(req, origin);
  if (counter) return counter;
  if (url.pathname === '/__admin/plugin-library-search' && ['POST', 'DELETE'].includes(req.method)) {
    gamesFixture = req.method === 'DELETE' ? undefined
      : url.searchParams.get('tabs') === 'overflow' ? pluginLibraryOverflow : pluginLibrarySearch;
    return new Response(null, { status: 204 });
  }
  if (url.pathname === '/__admin/counter' && ['POST', 'DELETE'].includes(req.method)) {
    counterEnabled = req.method === 'POST';
    counterResume = counterEnabled && url.searchParams.get('resume') === '1';
    refuseCounterLaunch = counterEnabled && url.searchParams.get('refuseLaunch') === '1';
    prepareCounterLaunch = counterEnabled && url.searchParams.get('prepareLaunch') === '1';
    const mode = url.searchParams.get('source');
    counterSource = counterEnabled && (mode === 'warmup' || mode === 'raced' || mode === 'downloading' || mode === 'timeout' || mode === 'timeout-exhausted') ? mode : 'local';
    if (!counterEnabled) resetCounter();
    return new Response(null, { status: 204 });
  }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (req.method === 'GET' && url.pathname.startsWith('/embed/')) return embedStub(url);
  if (url.pathname.startsWith('/__admin/')) {
    if (req.method === 'GET' && url.pathname === '/__admin/trailer-embed') return json(trailerEmbed);
    if (req.method === 'POST' && url.pathname === '/__admin/trailer-embed') { const state = trailerEmbedAdmin(await req.json()); advertiseTrailerEmbed(); return json(state); }
    if (req.method === 'POST' && url.pathname === '/__admin/reminders') return json(reminderAdmin(await req.json()));
    if (req.method === 'POST' && url.pathname === '/__admin/lineup') {
      const change = await req.json();
      const { add, remove, listing } = change;
      let next = change.reset === true ? initialChannels : channels;
      if (typeof remove === 'string' && next.some(channel => channel.id === remove)) next = next.filter(channel => channel.id !== remove);
      if (typeof add?.id === 'string' && add.id && typeof add.name === 'string' && !next.some(channel => channel.id === add.id)) {
        const channel: V.Channel = { id: add.id, name: add.name, kind: 'tv', artwork: [], favorite: false,
          number: typeof add.number === 'string' ? add.number : String(next.length + 1) };
        const at = typeof add.before === 'string' ? next.findIndex(row => row.id === add.before) : -1;
        next = at < 0 ? [...next, channel] : [...next.slice(0, at), channel, ...next.slice(at)];
      }
      const now = Date.now();
      const programme = typeof listing?.name === 'string' && (typeof listing.id === 'string' ? guideProgramme(listing.id)
        : typeof listing.channelId === 'string' ? guide(now, now + 1, [listing.channelId])[0] : undefined);
      const resetListings = change.reset === true && listingNames.size > 0;
      if (change.reset === true) listingNames.clear();
      const changedListing = Boolean(programme && programme.name !== listing.name);
      if (programme && changedListing) listingNames.set(programme.id, listing.name);
      const changedChannels = channels !== next;
      if (changedChannels) {
        channels = next;
        channelById.clear();
        for (const channel of channels) channelById.set(channel.id, channel);
      }
      publishLineup(changedChannels, resetListings || changedListing,
        !resetListings && programme ? { from: programme.start, until: programme.end } : undefined);
      return json({ changedChannels, changedListing: resetListings || changedListing });
    }
    if (req.method === 'GET' && url.pathname === '/__admin/live-faults') return json(liveFaults);
    if (req.method === 'POST' && url.pathname === '/__admin/live-faults') { const data = await req.json(); for (const key of Object.keys(liveFaults) as (keyof typeof liveFaults)[]) if (Number.isFinite(data[key]) && data[key] >= 0) liveFaults[key] = Math.min(60000, Math.floor(data[key])); if (data.stallNow > 0) { liveFaults.stallAt = Date.now(); liveFaults.stallSeconds = Math.min(600, data.stallNow); } return json(liveFaults); }
    if (url.pathname === '/__admin/audio-shaping') {
      if (req.method === 'POST') {
        const data = await req.json();
        if (typeof data.enabled !== 'boolean') return Response.json({ error: 'invalid_audio_shaping' }, { status: 400 });
        if (typeof data.measured === 'boolean') audioShapingFixture.measured = data.measured;
        if (data.enabled !== audioShapingFixture.enabled) {
          audioShapingFixture.enabled = data.enabled;
          advertiseAudioShaping();
          capabilitiesRevision++;
        }
      }
      return json(audioShapingFixture);
    }
    if (url.pathname === '/__admin/original') {
      // Format-matrix qualification: {"name":"hevc-hdr10-eac3-5.1.mkv"} or {"name":null}; the file is probed as Ether would,
      // and an optional "video" object overrides the probe's originalVideo facts.
      if (req.method === 'POST') { const data = await req.json(); if (data.name !== null && (typeof data.name !== 'string' || !originalFixtureName.test(data.name))) return Response.json({ error: 'invalid_name' }, { status: 400 });
        if (data.name !== null && !await Bun.file(`${formatsRoot}/${data.name}`).exists()) return Response.json({ error: 'not_found' }, { status: 404 });
        Object.assign(originalFixture, { name: data.name, video: undefined, audio: undefined }, data.name === null ? {} : await probeOriginalFixture(data.name));
        // Facts ffprobe cannot see in a raw-muxed fixture, such as a profile 7 Dolby Vision record.
        if (originalFixture.video && data.video && typeof data.video === 'object') Object.assign(originalFixture.video, data.video);
        originalFixture.selectSubtitle = data.selectSubtitle === true; }
      return json(originalFixture);
    }
    if (url.pathname === '/__admin/sidecar') {
      if (req.method === 'POST') {
        const data = await req.json();
        if (typeof data.enabled === 'boolean') sidecarFixture.enabled = data.enabled;
        if (typeof data.selected === 'boolean') sidecarFixture.selected = data.selected;
        if (typeof data.pathId === 'string') sidecarFixture.pathId = data.pathId;
        if (typeof data.versionSwitch === 'boolean') sidecarFixture.versionSwitch = data.versionSwitch;
        if (typeof data.windowed === 'boolean') sidecarFixture.windowed = data.windowed;
        if (typeof data.inband === 'boolean') sidecarFixture.inband = data.inband;
      }
      return json(sidecarFixture);
    }
    // A mid-stream failover (Ether W380): each open session with versions moves to its next playable
    // release and publishes a plan of a higher revision naming it (playingVersionId, playingLabel).
    if (req.method === 'POST' && url.pathname === '/__admin/failover') {
      const moved = [...sessions.values()].filter(s => s.plan.state !== 'ended' && s.plan.versions?.length && failover(s));
      return json(moved.map(s => ({ sessionId: s.plan.sessionId, revision: s.plan.revision, playingVersionId: s.plan.playingVersionId, playingLabel: s.plan.playingLabel })));
    }
    // A new revision of every open session's plan for the same source, as a server sends for any update; with
    // {"selectedSubtitleTrackId": id|null}, one in which the server changed the selected subtitle itself.
    if (req.method === 'POST' && url.pathname === '/__admin/revise') {
      const data = await req.json().catch(() => ({}));
      const revised = [...sessions.values()].filter(s => s.plan.state !== 'ended');
      for (const s of revised) {
        if (data.selectedSubtitleTrackId === null || s.plan.subtitleTracks.some(t => t.id === data.selectedSubtitleTrackId)) s.plan.selectedSubtitleTrackId = data.selectedSubtitleTrackId;
        publish(s);
      }
      return json(revised.map(s => ({ sessionId: s.plan.sessionId, revision: s.plan.revision, sourceGeneration: s.plan.sourceGeneration })));
    }
    // A dropped connection leaves the watch intact. Expiry also makes its next snapshot read return 404.
    // freeze-media leaves the session and its playlists alone; its media segments stop answering.
    const subtitleSelection = /^\/__admin\/sessions\/([^/]+)\/subtitle-selection$/.exec(url.pathname);
    if (req.method === 'GET' && subtitleSelection) {
      const plan = sessions.get(subtitleSelection[1]!)?.plan;
      return plan ? json({ trackId: plan.selectedSubtitleTrackId ?? null }) : new Response(null, { status: 404 });
    }
    const sessionFault = /^\/__admin\/sessions\/([^/]+)\/(drop-events|expire|freeze-media|alternate-version|switch-before-seek|outage)$/.exec(url.pathname);
    if (req.method === 'DELETE' && sessionFault?.[2] === 'outage') {
      const session = sessions.get(sessionFault[1]!);
      if (session) sessionOutages.delete(session);
      return new Response(null, { status: 204 });
    }
    if (req.method === 'POST' && sessionFault) {
      const session = sessions.get(sessionFault[1]!);
      if (sessionFault[2] === 'outage') {
        if (!session) return new Response(null, { status: 404 });
        const { durationMs, media } = await req.json();
        if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 300_000) {
          return new Response(null, { status: 400 });
        }
        sessionOutages.set(session, { until: Date.now() + durationMs, media: media !== false });
        for (const disconnect of [...session.listeners.values()]) disconnect();
        return new Response(null, { status: 204 });
      }
      if (sessionFault[2] === 'switch-before-seek') {
        if (!session) return new Response(null, { status: 404 });
        switchBeforeSeek.add(session);
        return new Response(null, { status: 204 });
      }
      if (sessionFault[2] === 'alternate-version') {
        if (!session || !alternatePlayingVersion(session)) return Response.json({ alternated: false }, { status: 409 });
        return json({ sourceGeneration: session.plan.sourceGeneration });
      }
      if (sessionFault[2] === 'freeze-media') {
        if (session) session.mediaFrozen = true;
        return json({ frozen: !!session });
      }
      const expired = !!session && sessionFault[2] === 'expire';
      if (expired) session.expires = Date.now();
      const listeners = [...(session?.listeners.values() ?? [])];
      for (const disconnect of listeners) disconnect();
      return json({ dropped: listeners.length, expired });
    }
    if (url.pathname === '/__admin/prepared-downloads' && req.method === 'GET') return json(preparedDownloadStates());
    if (url.pathname === '/__admin/download-reads' && process.env.VELA_MOCK_DOWNLOADS === '1') {
      if (req.method === 'DELETE') downloadReads.length = 0;
      if (req.method === 'GET' || req.method === 'DELETE') return json(downloadReads);
    }
    const downloadWatch = /^\/__admin\/download-watch\/([a-z0-9-]+)$/.exec(url.pathname);
    if (downloadWatch && process.env.VELA_MOCK_DOWNLOADS === '1') {
      const title = findMediaTitle(downloadWatch[1]!) ?? allTitles.find(item => item.id === downloadWatch[1]);
      if (!title) return new Response(null, { status: 404 });
      if (req.method === 'GET') return json(title.watch ?? null);
      if (req.method === 'PUT') {
        title.watch = await req.json() ?? undefined;
        feedChanged();
        return json(title.watch ?? null);
      }
    }
    if (req.method === 'GET' && url.pathname === '/__admin/catch-up-fixture') return json(archiveFixture);
    if (req.method === 'POST' && url.pathname === '/__admin/remint-home') {
      const { bootstrapStaleReads, oldRowId } = await req.json();
      if (bootstrapStaleReads === 1) faults.bootstrapStaleReads = 1;
      remintObservation = typeof oldRowId === 'string' ? { oldRowId, conflicts: 0, staleReads: 0, recovered: false } : undefined;
      feedChanged();
      return json({ accepted: true });
    }
    if (url.pathname === '/__admin/remint-home') {
      if (req.method === 'GET') return json(remintObservation ?? null);
      if (req.method === 'DELETE') {
        remintObservation = undefined;
        faults.bootstrapStaleReads = 0;
        return json(null);
      }
    }
    if (url.pathname === '/__admin/audio-handoff') {
      if (req.method === 'GET') return json(audioHandoff ?? null);
      if (req.method === 'POST') {
        audioHandoff = { starts: [], observations: {} };
        faults.audioStartPending = 1;
        return json({ armed: true });
      }
      if (req.method === 'DELETE') {
        audioHandoff = undefined;
        faults.audioStartPending = 0;
        return json({ armed: false });
      }
    }
    if (req.method === 'POST' && url.pathname === '/__admin/end-playback') {
      const { sessionId } = await req.json();
      const session = sessions.get(sessionId);
      if (!session || session.plan.state === 'ended') return new Response(null, { status: 404 });
      recordPlayback(session, false);
      session.plan.state = 'ended';
      publish(session);
      return json({ positionSeconds: session.plan.positionSeconds });
    }
    if (req.method === 'POST' && url.pathname === '/__admin/version-source-loss') {
      const { sessionId } = await req.json();
      const session = sessions.get(sessionId);
      if (!session || session.plan.state === 'ended') return new Response(null, { status: 404 });
      originalLost(session, true);
      return json({ positionSeconds: session.plan.positionSeconds });
    }
    if (url.pathname === '/__admin/video-playback-trace') {
      if (req.method === 'POST') {
        const { titleId, slowStartup, stallFixedQuality } = await req.json();
        if (typeof titleId !== 'string' || !titleId) return new Response(null, { status: 400 });
        videoPlaybackTrace = {
          titleId, starts: [], observations: {}, stops: [],
          ...(stallFixedQuality === true ? { stallFixedQuality: true } : {}),
          ...(slowStartup === true ? { slowStartup: { dropEvents: true, releaseAt: 0 } } : {}),
        };
      }
      if (req.method === 'DELETE') videoPlaybackTrace = undefined;
      return json(videoPlaybackTrace ?? null);
    }
    if (url.pathname === '/__admin/calendar' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'POST') {
        const change = await req.json();
        if (typeof change.calendarDisabled === 'boolean' && change.calendarDisabled !== calendarFlags.calendarDisabled) {
          calendarFlags.calendarDisabled = change.calendarDisabled;
          capabilitiesRevision++;
        }
        if (typeof change.calendarEmptyPicks === 'boolean') calendarFlags.calendarEmptyPicks = change.calendarEmptyPicks;
      }
      return json({ ...calendarFlags, revision: capabilitiesRevision });
    }
    if (url.pathname === '/__admin/owner-switches') {
      if (req.method === 'POST') {
        const next = await req.json();
        if ((typeof next.favorites === 'boolean' && next.favorites !== ownerSwitches.favorites)
          || (typeof next.playlists === 'boolean' && next.playlists !== ownerSwitches.playlists)) {
          if (typeof next.favorites === 'boolean') ownerSwitches.favorites = next.favorites;
          if (typeof next.playlists === 'boolean') ownerSwitches.playlists = next.playlists;
          capabilitiesRevision++;
        }
      }
      if (req.method === 'POST' || req.method === 'GET') return json({ ...ownerSwitches, revision: capabilitiesRevision });
    }
    if (req.method === 'GET' && url.pathname === '/__admin/faults') return json(faults);
    if (req.method === 'POST' && url.pathname === '/__admin/faults') { const data = await req.json(); for (const key of Object.keys(faults) as (keyof typeof faults)[]) if (key in data) { if (typeof faults[key] === 'boolean') (faults as any)[key] = data[key] === true; else if (Number.isFinite(data[key]) && data[key] >= 0) (faults as any)[key] = Math.min(data[key], 60_000_000); } if ('refreshFailSeconds' in data) refreshFailureUntil = Date.now() + faults.refreshFailSeconds * 1000; if ('refreshAbandonMs' in data) { abandonedRefreshKeys.clear(); refreshAbandonArmed = faults.refreshAbandonMs > 0; } return json(faults); }
    if (req.method === 'POST' && url.pathname === '/__admin/sports') return json(sportsAdmin(await req.json()));
    if (req.method === 'POST' && url.pathname === '/__admin/screens') return json(screensAdmin(await req.json()));
    if (req.method === 'POST' && url.pathname === '/__admin/appearance') return json(setAppearance(await req.json()));
    if (req.method === 'POST' && url.pathname === '/__admin/web-code') { const code = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'); const expires = Date.now() + (url.searchParams.has('expired') ? -1 : 60000); webCodes.set(code, expires); return json({ code, expiresAt: new Date(expires).toISOString() }); }
    fail('not-found', 'endpoint_not_found', 'Admin endpoint not found');
  }
  const media = /^\/sessions\/media\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (media) {
    const preview = previewSessions.get(media[1]);
    if (preview) {
      const owner = grants.get(preview.owner);
      if (!owner || owner.revoked || owner.expires <= Date.now() || preview.expires <= Date.now() || preview.ended || preview.token !== media[2] || media[3] !== 'direct.mp4') fail('auth', 'invalid_preview_grant', 'Preview grant expired or revoked');
      return serveMedia(req, 'direct.mp4');
    }
    const s = sessions.get(media[1]), g = s && grants.get(s.owner);
    if (!s || !g || g.revoked || g.expires < Date.now() || s.expires <= Date.now() || s.mediaToken !== media[2] || s.plan.state === 'ended') fail('auth', 'invalid_media_grant', 'Invalid media grant');
    if (duringSessionOutage(s, true)) fail('transient', 'network', 'Mock media outage', {}, 503);
    if (media[3].startsWith('disc/') && (req.method === 'GET' || req.method === 'HEAD')) return discMedia(req, s, media[3].slice(5));
    if (s.plan.media === 'audio') return serveAudioSession(req, s, media[3]);
    const found = /^found-subtitles\/([^/]+)\.vtt$/.exec(media[3]);
    if (found) {
      const vtt = foundSubtitleVtt(s.plan.sessionId, decodeURIComponent(found[1]!));
      return vtt ? new Response(vtt, { headers: { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, no-store' } }) : new Response('Not found', { status: 404 });
    }
    const selected = s.plan.paths.find(path => path.id === s.plan.selectedPathId);
    const originalRead = req.method === 'GET' && selected?.original === true && selected.url?.split('?')[0]?.endsWith(`/${media[3]}`);
    if (originalRead && s.originalResumeArmed && s.plan.state !== 'paused' && faults.originalResumeHang > 0) {
      s.originalResumeArmed = false;
      faults.originalResumeHang--;
      await new Promise<void>(resolve => {
        if (req.signal.aborted) resolve();
        else req.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return new Response(null, { status: 499 });
    }
    if (originalRead && faults.originalRangeDelayMs && /^bytes=[1-9]/.test(req.headers.get('range') ?? '')) {
      await Bun.sleep(faults.originalRangeDelayMs);
    }
    // A seek-specific fault waits for the new URL minted by the seek command. A
    // paused native element can still fetch the previous URL before the viewer seeks.
    const loseOriginal = faults.originalLost409 > 0 && (!faults.originalLostAfterSeek ||
      url.searchParams.get('lostSeek') === String(s.plan.seekGeneration));
    if (originalRead && (s.plan.sourceFailure === 'version_unavailable' || loseOriginal)) {
      // Some native browser media loaders reopen an original with a full GET.
      // A follow-up range probe must still see the pinned original as unavailable.
      if (s.plan.sourceFailure !== 'version_unavailable') {
        faults.originalLost409--;
        originalLost(s, faults.originalLostVersionUnavailable);
      }
      return new Response('Original file is gone', { status: 409, headers: { 'X-Ether-Playback-Error': 'original_lost', 'Cache-Control': 'no-store' } });
    }
    const truncateOriginal = originalRead && req.headers.has('range') && faults.originalLostTruncate > 0;
    if (truncateOriginal) {
      faults.originalLostTruncate--;
      originalLost(s, faults.originalLostVersionUnavailable);
    }
    if (s.mediaFrozen && /\.(m4s|ts)$/.test(media[3])) {
      await new Promise<void>(resolve => { if (req.signal.aborted) resolve(); else req.signal.addEventListener('abort', () => resolve(), { once: true }); });
      return new Response(null, { status: 499 });
    }
    // Hold the first session's media past the event-loss deadline while its
    // plan still reports preparation. Replacement sessions play immediately.
    const trace = videoPlaybackTrace;
    if (trace?.slowStartup && trace.starts[0]?.sessionId === s.plan.sessionId && media[3] === 'direct.mp4') {
      const delay = trace.slowStartup.releaseAt - Date.now();
      if (delay > 0) await Bun.sleep(delay);
      if (s.plan.fallback.state === 'preparing') {
        s.plan.fallback = { state: 'unsupported' };
        publish(s);
      }
    }
    if (media[3] === IMAGE_SUBTITLE_RESOURCE && s.imageSubtitles) return s.imageSubtitles(req);
    const response = await (media[3].startsWith('live/') ? serveLive(req, media[3].slice(5)) : serveMedia(req, media[3], truncateOriginal, undefined, s.plan.selectedPathId === 'transcode' ? s.plan.ladder : undefined));
    if (req.method === 'GET' && response.status === 200 && media[3].endsWith('/init.mp4')) requestedInit(s, media[3], () => !g.revoked && g.expires > Date.now());
    return response;
  }
  const download = /^\/vela\/v0\/download\/([a-f0-9-]+)(\/subtitles\.vtt)?$/.exec(url.pathname);
  if (download && (req.method === 'GET' || req.method === 'HEAD')) {
    const response = await serveDownload(req, download[1]!, owner => {
      const grant = grants.get(owner);
      return !!grant && !grant.revoked && grant.expires > Date.now();
    }, !!download[2]);
    if (process.env.VELA_MOCK_DOWNLOADS === '1' && req.method === 'GET' && !download[2]) {
      if (downloadReads.length === 32) downloadReads.shift();
      downloadReads.push({
        range: req.headers.get('range'),
        ifRange: req.headers.get('if-range'),
        status: response.status,
        contentRange: response.headers.get('content-range'),
        etag: response.headers.get('etag'),
      });
    }
    return response;
  }
  // Reading grants: opaque short-lived document URLs, fetched without the bearer.
  const reading = /^\/reading\/media\/([a-f0-9]+)\/([^/]+)$/.exec(url.pathname);
  if (reading) return serveReadTicket(req, reading[1]!, reading[2]!, owner => { const g = grants.get(owner); return !!g && !g.revoked && g.expires > Date.now(); });
  // Plex Home avatars, as Ether serves them: a sealed same-server path, plain GET, no headers.
  const avatar = /^\/vela\/v0\/images\/plexavatar-([a-z0-9-]+)$/.exec(url.pathname);
  if (avatar && req.method === 'GET') return new Response(renderArtwork(`profile-${avatar[1]}`, 'avatar', 240), { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, no-store' } });
  const art = /^\/vela\/v0\/artwork\/([a-z0-9-]+)$/.exec(url.pathname);
  if (art && req.method === 'GET') {
    if (url.searchParams.get('kind') === 'person' || url.searchParams.has('grant')) {
      const [id, signature] = (url.searchParams.get('grant') ?? '').split('.');
      const g = grants.get(id ?? '');
      if (!g || g.revoked || g.expires <= Date.now() || signature !== mac(`${g.id}|${url.searchParams.get('kind')}|${art[1]}`)) fail('auth', 'invalid_image_grant', 'Invalid image grant');
    }
    // Only synthetic assets: no private or remotely fetched imagery.
    const width = Math.max(120, Math.min(1920, Number(url.searchParams.get('width')) || 480));
    const kind = url.searchParams.get('kind') ?? 'poster';
    if (art[1] === 'title-1-7' && (kind === 'poster' && faults.fixturePoster404 || kind === 'backdrop' && faults.fixtureBackdrop404)) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    const svg = (mediaEnabled ? renderCover(art[1]!, kind, width) : undefined) ?? renderArtwork(art[1]!, kind, width);
    return new Response(rasterArtwork ? await rasterArtwork(svg) : svg, {
      headers: {
        'Content-Type': rasterArtwork ? 'image/jpeg' : 'image/svg+xml',
        'Cache-Control': url.searchParams.has('grant') ? 'private, no-store' : 'public, max-age=86400',
      },
    });
  }
  const logo = req.method === 'GET' ? sportsLogo(url.pathname) : undefined;
  if (logo) return logo;
  const packFile = req.method === 'GET' ? await packAsset(url.pathname) : undefined;
  if (packFile) return packFile;
  if (!url.pathname.startsWith('/vela/v0/')) fail('not-found', 'endpoint_not_found', 'Endpoint not found');
  if (req.method !== 'POST' && req.method !== 'DELETE' && req.method !== 'PATCH' && req.method !== 'PUT') return api(req, url, undefined);
  const reminderMutation = /^\/vela\/v0\/live\/reminders(?:\/[^/]+(?:\/answer)?)?$/.test(url.pathname);
  const recordingDelete = req.method === 'DELETE' && /^\/vela\/v0\/live\/(recordings|recording-rules)\/[^/]+$/.test(url.pathname);
  const recordingMutation = recordingDelete || (req.method === 'POST' &&
    (url.pathname === '/vela/v0/live/recordings' || url.pathname === '/vela/v0/live/recording-rules'));
  if (recordingMutation) {
    authenticate(req);
    if (!liveRecordingFeature()?.available) fail('policy', 'feature_unavailable', 'Live TV recording is unavailable');
  }
  let raw: string, body: any; try { raw = await req.text(); if (raw.length > 262144) fail('request', 'body_too_large', 'Body exceeds 256KiB'); if (!raw && req.method === 'DELETE' && /^\/vela\/v0\/disc-sessions\/[^/]+$/.test(url.pathname)) return api(req, url, undefined);
    body = !raw && (reminderMutation || recordingDelete && liveRecordingFeature()?.bodylessDelete) ? {} : JSON.parse(raw); } catch (e) { if (e instanceof Response) throw e; fail('request', 'invalid_json', 'JSON object required'); }
  if (reminderMutation) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('request', 'invalid_json', 'JSON object required');
    return api(req, url, body);
  }
  if (url.pathname === `/vela/v0/titles/${counterTitle.id}/launch` && req.method === 'POST') return api(req, url, body);
  if (url.pathname === '/vela/v0/live/guide/window') {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('request', 'invalid_json', 'JSON object required');
    return api(req, url, body);
  }
  if (req.method === 'POST' && /^\/vela\/v0\/sessions\/[^/]+\/warm$/.test(url.pathname)) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('request', 'invalid_json', 'JSON object required');
    return api(req, url, body);
  }
  // Prepared downloads own the prepare key and mint a fresh artifact ticket on each grant.
  if ((req.method === 'POST' && (/^\/vela\/v0\/titles\/[^/]+\/download\/prepare$/.test(url.pathname)
    || /^\/vela\/v0\/downloads\/[^/]+\/grant$/.test(url.pathname)))
    || (req.method === 'DELETE' && /^\/vela\/v0\/downloads\/[^/]+$/.test(url.pathname))) return api(req, url, body);
  // As Ether: saving a surface's switch is a plain PUT, outside the idempotency layer.
  if (req.method === 'PUT' && /^\/vela\/v0\/surfaces\/[^/]+\/setting$/.test(url.pathname)) return api(req, url, body);
  // Plugin-screen mutations may carry the key as Ether's Idempotency-Key header (the header wins).
  const headerKey = req.headers.get('idempotency-key');
  const switching = req.method === 'POST' && url.pathname === '/vela/v0/profiles/switch';
  if (switching) {
    const prior = access.get(req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '');
    if (!prior || prior.device.id !== req.headers.get('x-vela-device-id')) fail('auth', 'unauthorized', 'Sign in again.');
    if (!headerKey || headerKey.length > 200 || !body || typeof body.profileId !== 'string' ||
      (body.pin !== undefined && typeof body.pin !== 'string')) fail('request', 'invalid_request', 'Invalid switch request.');
    body.idempotencyKey = headerKey;
  }
  if (headerKey && body && typeof body === 'object' && (recordingMutation || /^\/vela\/v0\/(screens|surfaces)\//.test(url.pathname))) body.idempotencyKey = headerKey;
  if (!body || typeof body.idempotencyKey !== 'string' || !body.idempotencyKey || body.idempotencyKey.length > 200) fail('request', 'idempotency_required', 'Nonempty idempotencyKey required');
  if (!switching && !recordingMutation && url.pathname !== '/vela/v0/negotiate' && !/^\/vela\/v0\/auth\/(plex(?:\/profile)?|sign-in|refresh|device(?:\/poll)?|quick-connect(?:\/poll)?|web-code\/redeem)$/.test(url.pathname)) authenticate(req);
  const identity = access.get(req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '')?.id ?? body.device?.id ?? body.client?.device?.id ?? 'anonymous';
  const key = `${switching ? req.headers.get('authorization') : identity}:${req.method}:${url.pathname}:${body.idempotencyKey}`, old = idempotency.get(key);
  if (url.pathname === '/vela/v0/auth/refresh') await abandonedRefresh(key);
  if (old && old.expires > Date.now()) { if (old.body !== raw) fail('conflict', 'idempotency_conflict', 'Key reused with different body'); return (await old.response).clone(); }
  const response = api(req, url, body).catch(e => { if (e instanceof Response) return e; throw e; });
  const entry = { body: raw, response, expires: Date.now() + 86400000 };
  idempotency.set(key, entry);
  // Pending work and server failures can be retried with the same key.
  const answer = await response.catch(e => { if (idempotency.get(key) === entry) idempotency.delete(key); throw e; });
  if ((answer.status === 202 || answer.status >= 500) && idempotency.get(key) === entry) idempotency.delete(key);
  return answer.clone();
}
const server = Bun.serve({ hostname: process.env.VELA_MOCK_HOST ?? '127.0.0.1', port, idleTimeout: 0, async fetch(req) {
  // Delay API answers without delaying preflight or artwork.
  const delay = Number(process.env.VELA_MOCK_DELAY_MS ?? 0);
  if (req.method !== 'OPTIONS' && new URL(req.url).pathname.startsWith('/vela/v0/') && !new URL(req.url).pathname.includes('/artwork/') && Number.isFinite(delay) && delay > 0) await Bun.sleep(Math.min(delay, 30000));
  let response: Response;
  try { response = await dispatch(req); } catch (e) { if (e instanceof Response) response = e; else { console.error(e); response = Response.json({ error: { class: 'transient', code: 'internal', message: 'Internal mock error', retry: { allowed: false } } }, { status: 500 }); } }
  if (/^\/vela\/v0\/(launch|companion)\//.test(new URL(req.url).pathname)) return response;
  response.headers.set('Access-Control-Allow-Origin', origin); response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Vela-Device-Id, X-Vela-Screen-Renderer, X-Vela-Language, X-Vela-Screen-Preview, Idempotency-Key, If-None-Match, Last-Event-ID, Range, Cache-Control, Pragma'); response.headers.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS'); response.headers.set('Access-Control-Expose-Headers', 'ETag, Retry-After, Content-Range, Content-Length, X-Ether-Playback-Error, X-Ether-Live-Media-Sequence, X-Ether-Live-Window-Start'); return response;
} });
console.log(`Vela mock: ${server.url} — demo / vela`);

function facetValues(entry: V.RowEntry, field: string): string[] {
  if (entry.kind !== 'title') return [];
  if (field === 'studios') return [['Studio North', 'Pixel Workshop', 'Moonlight Pictures', 'Observatory Films'][(entry.title.year ?? 0) % 4]!];
  if (field === 'topic') return entry.title.genres;
  if (field === 'creator') return [(entry.title.year ?? 0) % 2 ? 'Studio North' : 'Pixel Workshop'];
  if ((field === 'author' || field === 'narrator') && entry.title.media) return (entry.title.media.credits ?? []).filter(credit => credit.role === field).map(credit => credit.name);
  if (field === 'length') return [(entry.title.durationSeconds ?? 0) < 6000 ? 'Under 100 min' : '100 min or longer'];
  return [];
}
