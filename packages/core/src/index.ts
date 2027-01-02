// @vela/core: server adapters, sessions and the server registry, discovery models, search,
// live TV, telemetry, appearance and the string catalogs. No React, no DOM, no React Native;
// the React bindings are `@vela/core/react`.
export { artworkURL, type Images } from './discovery/artwork';
export { card, detailDateDisplay, detailModel, entry, feedRow, homeModel, libraryLiveCard, viewerAvatar, withDateDisplay, withPlaybackDuration } from './discovery/models';
export { adoptRows, drawnAs, refreshCards, refreshRows } from './discovery/progress';
export { clock, duration, localeContext, minute, msg, number, numeral, percent, plural, relativeTime, second, setLocale, time, withLocale } from './i18n';
export { calendarDay, dateText } from './i18n/date';
export type { LocaleContext } from './i18n';
export { VelaError } from './adapter/errors';
export type { FailureKind } from './store/state';
export { advanceGuideClock, guideCalendarDays, guideFocus, guideOpeningFrame, guideOpeningRows, guideTicks, liveIdentity, loadGuide, loadGuideRunway, refreshGuideLineup, sameGuideClockDay, warmGuideListings } from './live/guide';
export { beginGuideUpdate, followsGuideUpdates, guideLineupReading, guideListingsStale, guideUpdateImmediate, guideUpdatePending, guideViewportLineup, hasGuideUpdateSupport, subscribeGuideUpdates } from './live/guide';
export { guideModelTrace, setGuideTraceSink } from './live/diagnostics';
export {
  guideClockChannel, guideClockChannelById, guideClockEpoch, guideClockProgramme, guideClockReplay,
  guideClockRows, guideClockSnapshot, guideClockSource, guideProgrammeAt, guideProgrammeFacts, placeGuideChannel, placeGuideProgramme,
  type GuideProgrammeFacts,
} from './live/guide-clock';
export { copyGuideRows, guideListedRows, guideFavouriteRows, guideGroupRows, projectedGuideGroup, guideRailAt, guideRowById, guideRowIndex, guideRowsBasis, guideRowsBetween, keepGuideRows, restoredGuideRow, setGuideRowsBasis } from './live/guide-rows';
export { guideRetry } from './live/retry';
export { liveSearch } from './live/search';
export { catchUpErrorMessage, catchUpOffer, catchUpPictureTime, catchUpRefusal, catchUpRefusalMessage, catchUpRequest, clampSeek, delayedScores, delayLabel, LIVE_SLACK_SECONDS, pictureTime, programmeCatchUp, SPOILER_DELAY_SECONDS, stepLandsLive, timeshiftWindow, watchFromStart, windowFraction, type ArchiveRange, type CatchUpKind, type CatchUpOffer, type CatchUpRefusal, type DelayedScores, type EngineWindow, type TimeshiftWindow } from './live/timeshift';
export { LiveRecordings, recordable, recordingActions, recordingMark, recordingMarkLabel, recordingsWindow, type RecordableProgramme, type RecordingAction, type RecordingMark, type RecordingOffer, type RecordingsApi, type RecordingsView } from './live/recordings';
export { consoleURL, pageServerOrigin, parseWebHandoff } from './session/web-handoff';
export { randomId } from './protocol/id';
export { queryString } from './query-string';
export * from './models';
export { acceptClientPlayback, acceptEmbedOriginOverride, EMBED_ENDED, EMBED_LISTENING, EMBED_START_TIMEOUT_MS, embedFrameUrl, embedOutcome, embedPlayerUrl, extraPlayback, hiddenExtra, isYoutubeVideoId, nativeEmbedHostOrigin, nativeEmbedPage, nextEmbedPhase, parseEmbedMessage, platformEmbedsTrailers, serverAllowsTrailerEmbed, serverPlaysExtra, trailerEmbedAllowed, YOUTUBE_EMBED_ORIGIN, youtubeEmbedUrl, type EmbedOutcome, type EmbedPhase, type EmbedSignal, type ExtraPlayback, type TrailerEmbed } from './trailer-embed';
export { createVela, type Vela, type VelaOptions, type VelaState } from './store';
export type { MediaCapabilities, VelaPlatform } from './store/platform';
export type { Load, Loadable } from './store/state';
export type { AuthPhase, AuthState, QuickCode } from './store/auth';
export { ViewerSignInNeeded } from './store/auth';
export type { PlexChoiceOption, PlexLinkView, ProbeResult, ServerOption, ServerResult, ServersState } from './store/servers';
export type { HomeState } from './store/home';
export { personSectionLabels, libraryKey, needsRelatedRows, type CollectionPage, type LibraryQuery, type LibraryScope } from './store/catalogue';
export type { LiveChannelResult, LiveProgrammeResult, SearchLane, SearchState } from './store/search';
export { currentSearchTrace, markSearchInput, markSearchTiming, searchProfileEnabled, searchTimingEnabled } from './store/search-timing';
export { namesTitle, normalizeQuery, readsAsDescription, searchList, wantsDescription, type SearchList } from './store/search-list';
export { hasResumePosition } from './store/playback';
export { audioClockProgress, type AudioClock } from './store/stall';
export type { MediaAccessGrant, PlaybackPhase, PlaybackState, PlaybackTarget } from './store/playback';
export { sendKeepalive, stopSessionsOnPageHide } from './store/unload';
export { hasUnloadStop, type UnloadRequest, type UnloadStop } from './adapter/capabilities';
export { hasMediaDownloads, hasOfflineProgress, type DownloadResolution, type DownloadSidecar, type MediaDownloads, type OfflineProgress, type OfflineProgressEntry, type ResolveDownloadOptions } from './adapter/capabilities';
export { allowsOfflineRoute, autoResumable, awaitingElsewhere, checkDownloadSpace, DEFAULT_DOWNLOAD_SETTINGS, DEFAULT_DOWNLOAD_TRAITS, downloadFileName, downloadFilePaths, downloadOffer, downloadOfferReason, downloadPathSegments, downloadTraits, reserveFor, validDownloadsBase, WEB_RESERVE_MIN_BYTES, downloadedDetailModel, downloadNeedsReplacement, downloadPercent, formatDownloadBytes, FREE_SPACE_RESERVE_BYTES, initialDownloads, isPlayableDownload, localPlaybackPlan, resolveDownloadFileUrl, storedDownloadSettings, totalDownloadedBytes, visibleDownloads, type DownloadErrorCode, type DownloadFileResolver, type DownloadOffer, type DownloadRecord, type DownloadSaveRequest, type DownloadsStorage, type DownloadsTraits, type DownloadsPort, type DownloadsSettings, type DownloadsSnapshot, type DownloadsState, type DownloadStatus, type DownloadTransferProgress, type DownloadTransferRequest, type SpaceCheckResult, type VerifiedDownloadCopy } from './store/downloads';
export { trickplayCell, type TrickplayCell, type TrickplayFrame } from './protocol/trickplay';
export { markerAt, skipAction, skipMarkers, type SkipAction } from './protocol/markers';
export type { EpisodeRef } from './adapter/series';
export { coldVersion, hasColdVersion, withSessionVersions, type SessionVersions } from './store/session-versions';
export { playingRelease, withPlaying } from './store/playing-release';
export { commandOrigin, type CommandOrigin } from './store/command-failure';
export { isUnreleased, releaseLabel, unreleasedMessage } from './release-date';
export { finalRefusal, serverRefused, startRefusal, startRetry, versionUnavailableReason, type StartRefusal } from './store/start-retry';
export type { DownloadOptions, WatchRequest, VersionItem, TitleVersions, RememberedVersionChoice, ClearVersionChoiceResponse, HistoryRecapPeriod, PlaylistImportFormat, ImportSource, PlaylistImportUnmatched } from './wire';
export { reminderNow, type RemindersState } from './store/reminders';
export type { ReminderMode, ReminderLeadMinutes, ReminderNotice, ReminderPreferences } from './wire';
export type { LiveState, LiveTvAccess } from './store/live';
export { backoffMs } from './live/events';
export { liveEventRef } from './protocol/events';
export { busyKey, documentMatches, documentProblem, type LiveStreamPhase, type OptimisticPatch, type PageHandle, type ScreenActionCall, type ScreensState } from './store/screens';
export { changedParams, cleanParams, pageKey, sameTarget, screenDocumentHref, serverContext, type PageRequest, type ScreenTarget } from './screens/keys';
export { isRecordRef, linkHrefs, mergeRecords, recordRefs, RecordStore, setPath } from './screens/records';
export { eagerSources, sourceDeps, sourcesToReread } from './screens/deps';
export { chooseTopics, MAX_TOPICS, readScreenMessage, streamSearch, type ScreenStreamMessage, type ScreenStreamQuery } from './screens/stream';
export type { RecordPool, ScreenPageState } from './screens/types';
export { hasPluginScreens, type PluginScreens, type ScreenDataRead } from './adapter/capabilities';
export { hasMultiview, type Multiview } from './adapter/capabilities';
export { importLinkFromSources, playlistImportSources, type PlaylistImportSources } from './adapter/capabilities';
export type * from './live-events-wire';
export type { PreviewContext, PreviewState } from './store/previews';
export type { PlaylistsState } from './store/playlists';
export type { ReceiptKind } from './store/receipts';
export type { AppearanceModel, DocEntryModel } from './appearance';
export { launchDestination, liveTvDestination, LIVE_TV_ENTRY_TIMEOUT_MS, readLaunchSettings, readLiveTvEntry, saveLaunchSettings, saveLiveTvEntry, type LaunchSettings, type LiveTvEntry } from './live/launch';
export type { GuideApi, GuideChannel, GuideModel, GuideProgramme, GuideRunwayModel } from './live/guide';
export type { SecretStore } from './session';
export { cachedSecretStore } from './session/cached-store';
export type { ServerKind } from './session/servers';
export type { SavedAccount, SavedProfile, ViewerSelection } from './session/viewers';
export type { Credentials, MediaAccess, ServerAdapter } from './adapter';
export { sendCommand } from './adapter/commands';

export type { TitleActions, MediaVersion, RemoteSubtitle, SubtitleSearchResult, SubtitleLanguages } from './adapter/media-actions';
export { languageLabel, orderSubtitleLanguages, type SubtitleLanguage } from './subtitle-languages';
export { watchStateFacet, parseFacetCollectionId, facetCollectionQuery, libraryCardArtwork, libraryCard, libraryCardRatio, classExperience, libraryExperience, libraryHomeTab, libraryTabs, VELA_EXPERIENCES, type VelaExperience } from './library-presentation';

export { canSeeAll } from './store/rows';
export { authFlow, initialAuthFlow, selectedAuthFlow, type AuthFlow, type AuthFlowEvent, type AuthStep } from './store/auth-flow';
export { cardMedia, durationLabel, isAudioRole, mediaClass, mediaRole, mediaCardKind, opensMediaPage, podcastOrder, shapeOf, videoParents, videoRole, MEDIA_PAGE_KINDS, MEDIA_PAGE_ROLES, type CardMedia, type CardShape, type MediaCredit, type MediaParent } from './media';
export type { ChildrenModel, MediaFeatures } from './store/media';
export { AUDIO_RATES, chapterEnd, preloadLead, type AudioEngine, type AudioEngineEvent, type AudioPreload, type AudioSound, type AudioPhase, type AudioRequest, type AudioState, type SleepMode } from './store/audio';
export { AWAKE, holdsNext, sleepDue, sleepFrom, sleepLeftMs, type Sleep } from './sleep';
export { adaptivePath, deliveryEvidence, deliveryWatch, heardDelivery, measuredThroughput, pathRate, playerAdapts, recoveredPath, stepDown, TV_DESKTOP_FLOOR_BPS, type DeliveryWatch, type StepDown, type StepOptions } from './delivery';
export { DEFAULT_STREAMING, STREAMING_LIMITS, STREAMING_QUALITIES, streamingSettings, type StreamingQuality, type StreamingSettings } from './streaming';
export { storedPlayerSettings, defaultPlaybackChoices, SKIP_MODES, SEEK_STEP_SECONDS, UP_NEXT_SECONDS, type PlaybackChoices, type EpisodeSpoilerSettings, type UpNextSeconds, type PictureFit, type PlayerSettingsState, type StoredPlayerSettings } from './store/player-settings';
export { matchSeriesTracks, matchTrack, MAX_SERIES_TRACKS, parseSeriesTrackKey, pruneSeriesTracks, removeServerSeriesTracks, seriesTrackKey, storedSeriesTracks, trackChoiceOf, trackCodecFamily, type SeriesTrackChoice, type SeriesTrackMap, type SeriesTrackMatch, type SeriesTrackPreference } from './series-tracks';
export type { SeriesTracksState } from './store/series-tracks';
export { arrangeLibraries, libraryQualifiers, orderLibraries, shownHeroCards, withoutHiddenLibraries, type LibraryOrder, type LibraryQualifier, type OrderedLibrary } from './library-order';
export { homeHiddenLibraries, LIVE_TV_DESTINATION_ID, manageableLibraries, viewerLibraryOrder, type LibraryOrdersState } from './store/library-orders';
export { libraryFilters, libraryViewKey, viewerLibraryView, type LibraryFilters, type LibraryViewChoice } from './store/library-views';
export { DEFAULT_GUIDE_VIEW, guideViewChoice, guideViewKey, guideViewOf, guideScaleOf, storedGuideViews, viewerGuideView, type GuideView, type GuideViewChoice, type GuideViewsState, type GuideScale, type GuideZoom } from './store/guide-views';
export { autoplayNext, current as currentInQueue, queuedNext, sourceNext, upNext, type AudioQueue, type RepeatMode } from './audio/queue';
export { albumOrder, audioCardsOf, listenFrom, playStart, resumePoint } from './audio/cards';
export { audioKey, isLiked, likedTitleIds, nextRate, playingItem, runAudioKey, setTitleLiked, type AudioKeyCommand, type AudioKeyInput } from './audio/keys';
export { formatFirstPlayLabel, formatRecapSummary, recapChartBuckets, recapKey, recapLabels, recapStatCards, type DuplicateGroupModel, type DuplicateGroupsList, type HistoryRecapModel, type LikedList, type Lyrics as MusicLyrics, type PickedPlaylistImportFile, type PlaylistImportMatchModel, type PlaylistImportModel, type PlaylistImportUnmatchedModel, type RecapChartBucket, type RecapEntryModel, type RecapLabels, type RecentContext, type RecordingReleasesModel } from './store/music';
export { biquad, biquadResponseDb, chainResponseDb, crossfadeGains, eqChain, EQ_Q, type Biquad, type EqChain, type EqFilter, type FilterType } from './audio/eq';
export { albumInOrder, DEFAULT_SOUND, EQ_BANDS_HZ, EQ_PRESETS, EQ_RANGE_DB, LEVELLING_MODES, levellingGain, loudnessOf, PREAMP_RANGE_DB, presetOf, soundSettings, transitionBetween, TRANSITION_LENGTHS, withBand, withPreset, type LevellingMode, type Levelling, type SoundSettings, type Transition, type TransitionLength } from './audio/sound';
export { childCountsLine, childCountsOf, childrenKey, childSectionLabel, childSections, childSectionsWait, recommendationTabWaits, settledPluginLevels, videoRoleLabel, pluginLevelsOf, recommendationTab, tabCard, type PluginLevels } from './plugin-levels';

export { resultKey, searchServers, type SearchSection, type SearchResult } from './store/multi-search';

export { hasDiscMenus, type DiscMenus } from './adapter/capabilities';
export { nextButton, spriteFrame, type DiscDirection } from './disc/scene';
export type { DiscOpenOptions, DiscStoreState } from './store/disc';
export type { DiscFormat, DiscInput, DiscKey, DiscMenusFeature, DiscSession, DiscSessionRequest, DiscState, DiscStream, MenuButton, MenuScene, TitleDisc, Rect, Sprite } from './wire';

export { discReachedEnd, discTerminalReport, discTitleDuration } from './disc/playback-end';

export { CALENDAR_FILTERS, calendarFirstDay, calendarToday, calendarWindow, parseDay, stepCalendar, type CalendarView } from './calendar';
export { calendarOffered, calendarPage, calendarQueryKey, type CalendarItem } from './store/calendar';
export { adjustWatchlist, offersWatchlist, watchlistAvailable, watchlistBootstrap, watchlistVisible, type WatchlistState } from './store/watchlist';
export { WATCHLIST_ID, watchlistWireQuery } from './watchlist';
export { hasViewerWatchlist, type ViewerWatchlist } from './adapter/capabilities';

export { clientLaunchOrigin, clientLaunchRetryRequest } from './client-launch';
export type { ClientLaunch, ClientLaunchAction } from './wire';
export { ImageSubtitleFallback, ImageSubtitleSource, PgsSubtitlePlayback, VobSubSubtitlePlayback } from './protocol/image-subtitles';

export type { SwitchableProfile } from './wire';
export { AdaptiveWarmGate, adaptiveVod, adaptiveVodPolicy, adaptiveRungs, canChangeRungHeight, canCommitFirstTarget, encoderCanUpgrade, encoderPace, encoderPacedResponse, firstUpgradeBudget, mayAbandonOpeningLoad, openingTranscodeQueueFull, queuedRepairRetainMs, shouldRetreatFromEncoderUpgrade, rungSwitchBufferMs, rungCanKeepUp, transcodeCanGrow, type AdaptiveRungFact } from './adaptive-vod';

export { AUDIO_SHAPING_ALL, AUDIO_SHAPING_OFF, AUDIO_SHAPING_KEYS, audioShapingDSP, shapingActive, shapingFor, type AudioShapingRoutes } from './audio/shaping';

export { diagnosticOffer, type DiagnosticHostFacts } from './diagnostics';
export * from './android-update';
export * from './android-update-controller';

export { LivePace, type LivePaceDecision, type LivePaceReading } from './live/pace';
export { FrozenLivePicture, hasLivePictureRecovery, livePictureDiagnostic, LIVE_PICTURE_REPORT_GRACE_MS, LIVE_PICTURE_TRIAL_MS, type LivePictureAction } from './live/frozen-picture';
export { LiveReconnect, sourceSilent } from './store/silent-source';

export { message as displayErrorMessage } from './store/state';
export { APP_SETTINGS_RETRY_MS, APP_SETTINGS_SAVE_DELAY_MS, AppSettingsSync, appSettingsChanges, appSettingsFrom, appSettingsParts, appSettingsScope, mergeAppSettings, remainingAppSettings, sameAppSettings, serverAppSettings, type AppPlayerSettings, type AppSettings, type AppSettingsPatch, type AppSettingsSyncHost, type AppSettingsSyncMode, type AppSettingsSyncState, type ServerAppSettings } from './app-settings';
