import type * as V from '../wire';
import type { ServerAdapter, ServerDescription } from './index';
import {
  hasAiSearch,
  hasAudioFallback,
  hasClientDiagnostics,
  hasDescriptiveSearch,
  hasDeviceGrantSignIn,
  hasDiscMenus,
  hasHistoryRecap,
  hasLibraryDuplicates,
  hasMediaDownloads,
  hasLiveTv,
  hasLiveRecordings,
  hasLiveReminders,
  hasLibraryLive,
  hasMusicLibrary,
  
  hasMultiview,
  hasPasswordSignIn,
  hasPlaylistImports,
  hasReading,
  hasProactiveFallback,
  hasQuickConnectSignIn,
  hasTrackChanges,
  hasTitleManagement,
  hasTrailerPreviews,
  hasUnifiedSearch,
  hasTypeAheadSearch,
  hasVersions,
  hasViewerCalendar,
  hasViewerPlaylists,
  hasViewerWatchlist,
  hasWatchOrder,
} from './capabilities';
import { hasSubtitleSearch } from './media-actions';

type FeatureName = Exclude<keyof V.ServerCapabilities['features'], 'downloads'>;

const NOT_OFFERED: V.Feature = { available: false, reason: 'Not offered by this server' };

/**
 * The capabilities the foundation sees. A feature that is an operation is available only when
 * the adapter implements its capability and the server states it available, so the two cannot
 * disagree. A feature that describes core answers (extras, theme music) is the server's statement.
 */
export function advertise(adapter: ServerAdapter, description: ServerDescription): V.ServerCapabilities {
  const { plexHomeProfileEnroll, ...server } = description;
  const stated = (name: FeatureName): V.Feature => description.features[name] ?? NOT_OFFERED;
  const operation = (name: FeatureName, implemented: boolean): V.Feature => implemented ? stated(name) : NOT_OFFERED;
  return {
    ...server,
    ...(plexHomeProfileEnroll === true ? { plexHomeProfileEnroll } : {}),
    features: {
      ...(hasClientDiagnostics(adapter) && description.features.clientDiagnostics
        ? { clientDiagnostics: description.features.clientDiagnostics } : {}),
      passwordSignIn: operation('passwordSignIn', hasPasswordSignIn(adapter)),
      deviceGrant: operation('deviceGrant', hasDeviceGrantSignIn(adapter)),
      quickConnect: operation('quickConnect', hasQuickConnectSignIn(adapter)),
      descriptiveSearch: operation('descriptiveSearch', hasDescriptiveSearch(adapter)),
      aiSearch: operation('aiSearch', hasAiSearch(adapter)),
      ...(hasUnifiedSearch(adapter) && description.features.unifiedSearch ? { unifiedSearch: description.features.unifiedSearch } : {}),
      ...(hasTypeAheadSearch(adapter) && description.features.typeAheadSearch?.version === 1
        ? { typeAheadSearch: description.features.typeAheadSearch } : {}),
      proactiveFallback: operation('proactiveFallback', hasProactiveFallback(adapter)),
      liveTV: operation('liveTV', hasLiveTv(adapter)),
      ...(hasLiveTv(adapter) && description.features.liveCatchUp ? { liveCatchUp: description.features.liveCatchUp } : {}),
      ...(hasLiveTv(adapter) && hasLiveReminders(adapter) && description.features.liveReminders
        ? { liveReminders: description.features.liveReminders } : {}),
      // Recording is an operation on top of Live TV: the adapter must offer both.
      ...(hasLiveTv(adapter) && hasLiveRecordings(adapter) && description.features.liveRecording
        ? { liveRecording: description.features.liveRecording } : {}),
      ...(hasLiveTv(adapter) && adapter.guideLineup && description.features.liveLineupBatch
        ? { liveLineupBatch: description.features.liveLineupBatch } : {}),
      ...(description.features.livePreview ? { livePreview: description.features.livePreview } : {}),
      libraryLive: operation('libraryLive', hasLibraryLive(adapter)),
      trailerPreview: operation('trailerPreview', hasTrailerPreviews(adapter)),
      audioFallback: operation('audioFallback', hasAudioFallback(adapter)),
      sessionTrackChanges: operation('sessionTrackChanges', hasTrackChanges(adapter)),
      removeFromContinue: stated('removeFromContinue'),
      extras: stated('extras'),
      extraPlayback: stated('extraPlayback'),
      // Trailer embeds describe extras the server already answers (Extra.clientPlayback): stated by it.
      ...(description.features.trailerEmbed ? { trailerEmbed: description.features.trailerEmbed } : {}),
      themeMusic: stated('themeMusic'),
      initialTrackSelection: stated('initialTrackSelection'),
      versions: operation('versions', hasVersions(adapter)),
      ...(hasWatchOrder(adapter) && description.features.watchOrderNextUp ? { watchOrderNextUp: description.features.watchOrderNextUp } : {}),
      ...(hasDiscMenus(adapter, description.features.discMenus) ? { discMenus: description.features.discMenus } : {}),
      ...(hasViewerPlaylists(adapter) && description.features.playlists
        ? { playlists: description.features.playlists }
        : {}),
      ...(hasViewerCalendar(adapter) && description.features.calendar ? { calendar: description.features.calendar } : {}),
      ...(hasViewerWatchlist(adapter) && description.features.watchlist ? { watchlist: description.features.watchlist } : {}),
      ...(hasTitleManagement(adapter) && description.features.notInterested ? { notInterested: description.features.notInterested } : {}),
      ...(hasSubtitleSearch(adapter) && description.features.subtitleSearch ? { subtitleSearch: description.features.subtitleSearch } : {}),
      ...(description.features.favorites ? { favorites: description.features.favorites } : {}),
      // Media classes (docs/media-kinds.md): stated by the server; reading also needs the adapter.
      ...(description.features.mediaClasses ? { mediaClasses: description.features.mediaClasses } : {}),
      ...(description.features.audioPlayback ? { audioPlayback: description.features.audioPlayback } : {}),
      ...(description.features.libraryExperiences ? { libraryExperiences: description.features.libraryExperiences } : {}),
      ...(hasMediaDownloads(adapter) && description.features.downloads ? { downloads: description.features.downloads } : {}),
      ...(hasReading(adapter) && description.features.reading ? { reading: description.features.reading } : {}),
      // Multiview: an operation, so the adapter must offer it too.
      ...(hasMultiview(adapter) && description.features.multiview ? { multiview: description.features.multiview } : {}),
      // Music (docs/media-kinds.md): liked lists, lyrics and play contexts are operations the adapter must offer.
      ...(hasMusicLibrary(adapter) && description.features.favoritesList ? { favoritesList: description.features.favoritesList } : {}),
      ...(hasMusicLibrary(adapter) && description.features.lyrics ? { lyrics: description.features.lyrics } : {}),
      ...(hasMusicLibrary(adapter) && description.features.playContexts ? { playContexts: description.features.playContexts } : {}),
      ...(hasMusicLibrary(adapter) && description.features.continuation ? { continuation: description.features.continuation } : {}),
      ...(hasHistoryRecap(adapter) && description.features.historyRecap ? { historyRecap: description.features.historyRecap } : {}),
      ...(hasPlaylistImports(adapter) && description.features.playlistImport ? { playlistImport: description.features.playlistImport } : {}),
      ...(hasLibraryDuplicates(adapter) && description.features.duplicates ? { duplicates: description.features.duplicates } : {}),
      // Queued (gapless next-track) sessions are a property of the server's playback: stated by it.
      ...(description.features.queuedPlayback ? { queuedPlayback: description.features.queuedPlayback } : {}),
      ...(description.features.sdrViewport ? { sdrViewport: description.features.sdrViewport } : {}),
      // Loudness describes fields on existing answers (track cards, audio plans): stated by the server.
      ...(description.features.loudness ? { loudness: description.features.loudness } : {}),
      // Plugin levels describe answers to existing reads (rows per tab, children per role): stated by the server.
      ...(description.features.pluginLevels ? { pluginLevels: description.features.pluginLevels } : {}),
      // Multi-variant HLS for a client that adapts (Ether 0.3.25): a property of the server's plans, stated by it.
      ...(description.features.audioShaping ? { audioShaping: description.features.audioShaping } : {}),
      ...(description.features.adaptiveHLS ? { adaptiveHLS: description.features.adaptiveHLS } : {}),
    },
  };
}

/** The server's description, advertised for this adapter. */
export async function capabilitiesOf(adapter: ServerAdapter): Promise<V.ServerCapabilities> {
  return advertise(adapter, await adapter.describe());
}
