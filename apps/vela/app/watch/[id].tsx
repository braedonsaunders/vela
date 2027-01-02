import { NativeControlsButton, NativeControlsLayer, NativeControlsVolume, NativePlayerControls } from '@vela/controls-native';
import { fetch as fetchMedia } from 'expo/fetch';
import { useVelaState } from '@vela/core/react';
// The watch route: a title, a channel (`?kind=channel`) or an extra (`?kind=extra`) played full
// screen through VelaPlayerView, under the player chrome in the active document's look. Core's
// playback slice starts, follows and stops the session; this route is the trusted host that hands
// the server's media authorization to the player.
import { useIsFocused, useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { launchLiveGuide } from '../../src/open-on-launch';
import { liveLaunchOutcome } from '../../src/live-launch-outcome';
import { backToOrigin, router } from '../../src/router';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { Dimensions, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';
import { guideClockRows, guideRowById, msg, type Card, type Person, type PlaybackTarget } from '@vela/core';
import { liveScrubSeek, pictureInPicture, sessionHandoffSupported, VelaPlayer } from '@vela/player';
import type { BufferedSeek, CaptionInsets, PlayerViewHandle, VelaPlayerViewProps } from '@vela/player-api';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { PhoneGuideWatchSlot, usePhoneGuidePicture } from '@vela/skin/src/widgets/guide/phone-picture';
import { guidePhoneOrientation } from '@vela/skin/src/widgets/guide/phone-layout';
import { guideRotationAction, type GuideWatchOrigin } from '@vela/skin/src/widgets/guide/phone-activation';
import { watchPictureFrame } from '@vela/skin/src/widgets/player/fold-layout';
import { guidedTvFocus } from '@vela/skin/src/tv-focus';
import { initialWatchMute, useLiveContext, useLivePending, useLiveView, useLiveWatch, type LiveController } from '@vela/skin/src/widgets/guide';
import { episodeSpoilerCard, playbackSuccessorSpoilerCard } from '@vela/skin/src/episode-spoilers';
import { removalIsBack } from '@vela/skin/src/back-holds';
import { backFromNavigation, nextTitleLabel, playQueueEpisodes, ScopedBackProvider, useBackHeld, useNextEpisodes, useScopedBack, useScopedBackHost, useNextTitle, usePlaybackSession, WatchSurface, type NextEpisode, type PlayQueue } from '@vela/skin/src/widgets/player';
import { mergeCastPeople } from '@vela/skin/src/widgets/player/paused-cast-model';
import { phoneControlLayout, watchSideInsets } from '@vela/skin/src/widgets/player/phone-layout';
import { requestPlaybackEndFocus } from '../../src/playback-end-focus';
import { startPosition } from '../../src/play-action';
import { reportWatchPlayback, watchPlaybackOf } from '../../src/system-search';
import { markPlayStart } from '../../src/play-start';
import { watchAllowed } from '../../src/watch-gate';
import { TrailerEmbedWatch } from '../../src/trailer-embed';
import { useVela } from '../../src/vela';
import { extraWatchTitle, watchExtra } from '../../src/watch-extra';
import { WatchSessionHandoff } from '../../src/watch-session-handoff';
import { desktopMediaSession, useDesktopPreviousEpisode, useDesktopVideo } from '../../src/media/desktop-session';

/** "S1 · E2 · Name" for an episode, the name otherwise. */
function heading(title: Card | undefined, fallback: string): string {
  if (!title) return fallback;
  if (title.kind === 'episode' && title.seasonNumber > 0 && title.episodeNumber > 0) {
    const numbers = { season: title.seasonNumberLabel, episode: title.episodeNumberLabel };
    return msg('ui.sSeasonEEpisodeTitle', { ...numbers, title: title.name });
  }
  return title.name;
}

function targetOf(kind: string | undefined, id: string, libraryId?: string, tab?: string, channelId?: string, from?: string, showId?: string, startAt?: string, durationSeconds?: string): PlaybackTarget {
  if (kind === 'channel') return { kind: 'channel', id };
  // A programme from the channel's archive: ended (catch-up), or on air from its start.
  if (kind === 'programme' && channelId) {
    const duration = Number(durationSeconds);
    const range = startAt && Number.isFinite(Date.parse(startAt)) && Number.isFinite(duration) && duration > 0
      ? { startAt, durationSeconds: duration } : undefined;
    return { kind: 'programme', id, channelId, ...(range ? { range } : from === 'start' ? { from } : {}) };
  }
  if (kind === 'extra') return { kind: 'extra', id };
  if (kind === 'library-live' && libraryId) return { kind: 'library-live', id, libraryId, tab };
  return { kind: 'title', id, ...(showId ? { showId } : {}) };
}

export default function Watch() {
  const { id, kind } = useLocalSearchParams<{ id: string; kind?: string }>();
  const phase = useVelaState(state => state.auth.phase);
  const hydrated = useVelaState(state => state.downloads.hydrated);
  // The active viewer's download (or, signed out after a refused session, the one kept for them).
  const record = useVelaState(state => state.downloads.items.find(item => item.titleId === id));
  if (!watchAllowed(phase, hydrated, kind, record)) {
    return <View style={styles.stage} />;
  }
  if (kind === 'extra' && id) return <ExtraWatch id={id} />;
  return <WatchPlayer />;
}

function useWatchLaunchReady(ready: boolean) {
  const { setWatchReady } = useVela();
  const focused = useIsFocused();
  useLayoutEffect(() => {
    if (!focused || !ready) return;
    setWatchReady(true);
    return () => setWatchReady(false);
  }, [focused, ready, setWatchReady]);
}

/** An extra: in YouTube's privacy-enhanced embed when its title offers one on this device (never on a TV),
 * else, or once the embed fails, the server-played extra as before. */
function ExtraWatch({ id }: { id: string }) {
  const interactive = useContext(LaunchInteractive);
  const titles = useVelaState(state => state.titles);
  const info = useMemo(() => watchExtra(titles, id), [titles, id]);
  const extra = info?.extra;
  const title = extra && extraWatchTitle(extra, info?.title);
  const [served, setServed] = useState('');
  useWatchLaunchReady(!!extra?.embed && served !== id);
  const close = useCallback(() => backToOrigin(), []);
  const fallback = useCallback(() => setServed(id), [id]);
  if (!extra?.embed || served === id) return <WatchPlayer extraTitle={title} />;
  if (!interactive) return <View style={styles.stage} />;
  const surface = <TrailerEmbedWatch extra={{ ...extra, embed: extra.embed }} close={close} onFallback={fallback} />;
  // A full-screen modal owns its own UIKit/Android view and system bars.
  return Platform.OS === 'web' ? surface : <SafeAreaProvider>{surface}</SafeAreaProvider>;
}

const noLiveSubscription = () => () => {};

function useWatchTile(controller: LiveController | undefined, id: string) {
  const read = useMemo(() => {
    let previous: ReturnType<LiveController['view']>['tile'] | null = null;
    return () => {
      const next = controller?.view().tile;
      if (!next || next.channelId !== id) return previous = null;
      if (!previous || previous.plan !== next.plan || previous.presented !== next.presented ||
          previous.viewerMuted !== next.viewerMuted || previous.fullscreen !== next.fullscreen ||
          previous.state !== next.state || previous.failure !== next.failure ||
          previous.retrying?.seconds !== next.retrying?.seconds || previous.retrying?.message !== next.retrying?.message) {
        previous = next;
      }
      return previous;
    };
  }, [controller, id]);
  return useSyncExternalStore(controller?.subscribe ?? noLiveSubscription, read, read);
}

function useWatchChannelLabel(controller: LiveController | undefined, id: string, includeNumber: boolean) {
  const read = useCallback(() => {
    const guide = id && controller?.view().guide;
    const channel = guide ? guideRowById(guideClockRows(guide), id) : undefined;
    if (!channel) return '';
    return includeNumber ? `${channel.number} · ${channel.name}` : channel.name;
  }, [controller, id, includeNumber]);
  return useSyncExternalStore(id ? controller?.subscribe ?? noLiveSubscription : noLiveSubscription, read, read);
}

function WatchPlayer({ extraTitle }: { extraTitle?: string }) {
  const interactive = useContext(LaunchInteractive);
  const { playActionId, launch, guidePicture, guideWatch } = useLocalSearchParams<{ playActionId?: string; launch?: string; guidePicture?: string; guideWatch?: GuideWatchOrigin }>();
  const picture = usePhoneGuidePicture();
  useLayoutEffect(() => {
    if (playActionId) markPlayStart(playActionId, 'watch_commit');
  }, [playActionId]);
  const { id = '', kind, libraryId, tab, mediaSourceId, audioTrackId, positionSeconds, versionId, channelId, from, showId, startAt, durationSeconds, playbackRequest, reminderStart } = useLocalSearchParams<{ id: string; kind?: string; libraryId?: string; tab?: string; mediaSourceId?: string; audioTrackId?: string; positionSeconds?: string; versionId?: string; channelId?: string; from?: string; showId?: string; startAt?: string; durationSeconds?: string; playbackRequest?: string; reminderStart?: string }>();
  const { host, openTitle, store } = useVela();
  const navigation = useNavigation();
  const target = useMemo(() => ({ ...targetOf(kind, id, libraryId, tab, channelId, from, showId, startAt, durationSeconds), ...(kind !== 'channel' && kind !== 'extra' && kind !== 'library-live' && startPosition(positionSeconds) !== undefined ? { positionSeconds: startPosition(positionSeconds) } : {}), ...(mediaSourceId ? { mediaSourceId } : {}), ...(audioTrackId ? { audioTrackId } : {}), ...(versionId ? { versionId } : {}) }), [kind, id, libraryId, tab, mediaSourceId, audioTrackId, positionSeconds, versionId, channelId, from, showId, startAt, durationSeconds]);
  const live = useLiveContext();
  const livePending = useLivePending();
  const retainGuide = live?.GuideSurface?.retainWhileCovered === true;
  const liveView = useLiveView(!retainGuide && (target.kind === 'channel' || target.kind === 'programme'));
  // A channel's session is the live controller's: its plan, its refusal (or a retry on the
  // server's terms) and Try again all come from the tile tuned to this channel. While the controller
  // is still being made the page waits for it: starting the channel itself would ask for it twice.
  const retainedTile = useWatchTile(retainGuide && target.kind === 'channel' ? live?.controller : undefined, id);
  const tile = retainGuide ? retainedTile : liveView.tile.channelId === id ? liveView.tile : null;
  const owned = !reminderStart && target.kind === 'channel' && (live || livePending) ? {
    plan: tile?.plan ?? null,
    presented: tile?.presented,
    picturePresented: tile?.picturePresented,
    initialSound: { muted: initialWatchMute(tile) },
    defaultMuted: tile?.fullscreen ? false : undefined,
    failure: tile?.failure ?? null,
    retrying: tile?.retrying ?? null,
    snapshot: (value: Parameters<LiveController['tileSnapshot']>[0]) => live?.controller.tileSnapshot(value, 'watch'),
    retry: () => live?.controller.retryWatch(id),
    updatePlan: (plan: Parameters<LiveController['updateWatchPlan']>[0]) => live?.controller.updateWatchPlan(plan),
  } : undefined;
  // Android's picture-in-picture window keeps the watch on screen while the app is in the background.
  const { width, height } = useWindowDimensions();
  const skin = host('watch', id);
  const webPicture = Platform.OS === 'web' && phoneControlLayout(width, height, skin?.primaryInput === 'touch', false).compact;
  const focused = useIsFocused();
  const playerView = useRef<PlayerViewHandle>(null);
  const bufferedSeek = useCallback((seek: BufferedSeek) => playerView.current?.bufferedSeek?.(seek), []);
  const session = usePlaybackSession(target, owned, pictureInPicture, webPicture, playbackRequest, focused, playActionId, fetchMedia, bufferedSeek, !!NativePlayerControls, retainGuide,
    guidePicture === '1' ? picture?.lastCommandId() : undefined, reminderStart);
  const handoffFrom = useVelaState(state => state.playback.handoffFrom);
  const stageReplacement = focused && !owned && target.kind === 'title' && sessionHandoffSupported();
  useEffect(() => stageReplacement ? store.playback.enableSessionHandoff() : undefined, [stageReplacement, store]);
  const previousChrome = useRef(session.chrome);
  const oldPlan = previousChrome.current.plan;
  const holdingPicture = stageReplacement && !!handoffFrom && oldPlan?.sessionId === handoffFrom &&
    session.chrome.snapshot?.sessionId !== session.view.plan?.sessionId;
  const previewFrame = guidePicture === '1' && !session.chrome.snapshot
    ? picture?.lastPreviewSnapshot(tile?.plan ?? null) : undefined;
  const chrome = holdingPicture ? { ...session.chrome, plan: oldPlan, snapshot: previousChrome.current.snapshot }
    : previewFrame ? { ...session.chrome, plan: session.chrome.plan ?? tile?.plan ?? null, snapshot: previewFrame }
    : session.chrome;
  if (!holdingPicture) previousChrome.current = session.chrome;
  // The desktop shells draw their native video beneath the page while it plays.
  const selectVersion = (versionId?: string) => router.setParams({ versionId, audioTrackId: undefined, mediaSourceId: undefined });
  const startVersion = session.chrome.startVersion ?? (target.kind === 'title' ? { selected: target.versionId, choose: selectVersion } : undefined);
  const useAutomatic = session.chrome.startVersion ? session.chrome.useAutomatic
    : target.kind === 'title' && target.versionId ? () => selectVersion() : undefined;
  // The chrome can show startup, Retry and Close before a media plan or frame arrives.
  useWatchLaunchReady(!!skin);
  // Apple TV's system search waits until this watch's playback is under way (system-search.ts).
  const playerState = watchPlaybackOf(session.chrome.snapshot, session.chrome.plan);
  const searchOwner = useRef({});
  useEffect(() => {
    if (!focused) return;
    const owner = searchOwner.current;
    reportWatchPlayback(owner, playerState);
    return () => reportWatchPlayback(owner, undefined, true);
  }, [focused, playerState]);
  const sessionId = session.view.plan?.sessionId ?? '';
  // A programme from the archive flicks channels too: up and down tune the neighbours live.
  useLiveWatch(focused && (target.kind === 'channel' || target.kind === 'programme'));
  const liveController = live?.controller;
  const guideOrientation = guidePhoneOrientation(skin?.env, Dimensions.get('screen'));
  const sidewaysGuideReturn = useRef(false);
  sidewaysGuideReturn.current = !!guideWatch && guideOrientation === 'sideways' && liveController?.guidePreviewEnabled === true;
  useEffect(() => {
    if (reminderStart || !liveController || target.kind !== 'channel' || !focused || !id) return;
    liveController.enterWatch(id);
    return () => {
      const sideways = sidewaysGuideReturn.current;
      setTimeout(() => liveController.leaveWatch(id, sideways), 0);
    };
  }, [liveController, focused, target.kind, id, reminderStart]);
  const openingTune = useRef(launch === '1');
  const openingOutcome = liveLaunchOutcome(tile, session.chrome.failure);
  useEffect(() => {
    if (!openingTune.current || !focused || openingOutcome === 'waiting') return;
    openingTune.current = false;
    if (openingOutcome === 'guide') router.replace(launchLiveGuide);
  }, [focused, openingOutcome]);
  const [closing, setClosing] = useState(false);
  // A remote Back dismisses the chrome. The player's explicit Close can leave with chrome showing.
  const backHeld = useBackHeld();
  // Pushed over a page, this route hosts its player's scoped Back (Apple TV, back-holds.ts): while that player
  // is in front and reports its presses, its completed Menu presses act, the route prevents its removal
  // throughout, and it closes itself, once, when a press finds nothing to take it; a removal none of its
  // presses accounts for acts as a Back of its own. Back outside that scoped path goes to the holds.
  // App navigation such as opening multiview can leave even while Back is held.
  const closeRef = useRef<() => void>(() => {});
  const canGoBack = navigation.canGoBack();
  const scopedHost = useScopedBackHost(focused && !closing && canGoBack, () => closeRef.current());
  const scopedBack = useScopedBack(scopedHost);
  const allowClose = usePreventRemove(focused && (backHeld || scopedBack) && !closing, event => {
    if (!removalIsBack(event.data.action)) {
      setClosing(true);
      event.repeat();
      return;
    }
    if (backFromNavigation(event) === 'pass') event.repeat();
  });

  const local = session.view.plan?.sessionId.startsWith('local-') === true;
  const offline = useVelaState(state => state.auth.phase === 'offline');
  useEffect(() => (!offline && !store.downloads.isPlayable(id) && id && target.kind === 'title' ? openTitle(id) : undefined), [id, target.kind, openTitle, offline, store]);

  // Media authorization belongs to the signed-in session (src/media-access.ts), not to a watch.

  // Read the watch route's own catalogue entry, with card facts available before that read settles.
  const titleEntry = useVelaState(state => target.kind === 'title' ? state.titles[id] : undefined);
  const detail = titleEntry?.value;
  const detailTitle = detail?.title[0]?.id === id ? detail.title[0] : undefined;
  const queuedTitle = useRef<Card>(undefined);
  const home = useVelaState(state => target.kind === 'title' ? state.home.value : undefined);
  const homeTitle = useMemo(() => home?.hero.find(card => card.id === id) ??
    home?.rows.flatMap(row => row.items).find(card => card.id === id), [home, id]);
  const startingCard = target.kind === 'title' && queuedTitle.current?.id === id ? queuedTitle.current : homeTitle;
  const playingCard = detailTitle ?? startingCard;
  // Starting a successor keeps this route and replaces the current playback session.
  const lookUpNext = !offline && !local && target.kind === 'title';
  const titleLoad = titleEntry?.load;
  const next = useNextTitle(lookUpNext ? detailTitle : undefined);
  const upcoming = useNextEpisodes(lookUpNext ? detailTitle : undefined);
  const nextEpisodePending = lookUpNext && (next === undefined
    || (!detailTitle && titleLoad !== 'ready' && titleLoad !== 'failed'));
  const [episodeHandoff, setEpisodeHandoff] = useState<string | null>(null);
  const terminalPlaybackFailure = useVelaState(state => state.playback.target?.id === id &&
    state.playback.phase === 'failed' && state.playback.retryAfterSeconds === 0);
  useEffect(() => {
    if (episodeHandoff === id && (sessionId || terminalPlaybackFailure)) setEpisodeHandoff(null);
  }, [episodeHandoff, id, terminalPlaybackFailure, sessionId]);
  const episodeSpoilers = useVelaState(state => state.playerSettings.episodeSpoilers);
  const playingDetail = detailTitle ? detail : undefined;
  const showCast = useVelaState(state => state.playerSettings.showCastWhenPaused);
  const parentShowId = playingCard?.kind === 'episode' || (!playingCard && target.kind === 'title')
    ? playingCard?.showId || startingCard?.showId || showId : undefined;
  const castShowId = showCast && parentShowId !== id ? parentShowId : undefined;
  const artworkShowId = parentShowId !== id && (!playingCard?.logo || !playingCard.showName) ? parentShowId : undefined;
  const readShowId = castShowId || artworkShowId;
  const showDetail = useVelaState(state => parentShowId && parentShowId !== id ? state.titles[parentShowId]?.value : undefined);
  useEffect(() => {
    if (readShowId && !offline) return openTitle(readShowId);
  }, [readShowId, offline, openTitle]);
  const castDetail = castShowId && showDetail?.title[0]?.id === castShowId ? showDetail : undefined;
  const cast = useMemo(() => playingDetail && showCast ? {
    people: mergeCastPeople(playingDetail, castDetail, episodeSpoilers),
    openPerson: offline ? undefined : (person: Person) => {
      const title = castDetail?.castPeople.includes(person) ? castShowId : id;
      const personId = parentShowId ? person.id : undefined;
      router.push({ pathname: '/person', params: { title, name: person.name, library: libraryId ?? '', ...(personId ? { id: personId } : {}) } });
    },
  } : undefined, [playingDetail, showCast, castDetail, episodeSpoilers, offline, castShowId, id, parentShowId, libraryId]);
  const startNextTitle = useCallback((targetTitle: Card, completeEpisode?: boolean) => {
    queuedTitle.current = targetTitle;
    // Keep the native window's mode request alive while the next plan is fetched.
    if (Platform.OS === 'android' && Platform.isTV) setEpisodeHandoff(targetTitle.id);
    if (completeEpisode) void store.playback.stop({ completeEpisode: id });
    router.setParams({
      id: targetTitle.id, kind: undefined, positionSeconds: undefined, mediaSourceId: undefined,
      audioTrackId: undefined, versionId: undefined,
      showId: targetTitle.kind === 'episode' ? targetTitle.showId || undefined : undefined,
      libraryId: targetTitle.libraryId,
    });
  }, [id, store]);
  const nextDisplay = useMemo(() => next && playbackSuccessorSpoilerCard(next, episodeSpoilers), [next, episodeSpoilers]);
  const nextEpisode = useMemo<NextEpisode | null>(() => next && nextDisplay ? {
    episode: nextDisplay,
    label: nextTitleLabel(nextDisplay),
    play: completeEpisode => startNextTitle(next, completeEpisode),
  } : null, [next, nextDisplay, startNextTitle]);
  const queueRaw = useMemo(() => playQueueEpisodes(upcoming, next), [upcoming, next]);
  const playQueue = useMemo<PlayQueue | null>(() => {
    if (!queueRaw.length) return null;
    const byId = new Map(queueRaw.map(item => [item.id, item]));
    return {
      episodes: queueRaw.map(item => episodeSpoilerCard(item, episodeSpoilers)),
      play: chosen => startNextTitle(byId.get(chosen.id) ?? chosen),
    };
  }, [episodeSpoilers, queueRaw, startNextTitle]);
  const plex = useVelaState(state => state.servers.list.some(server => server.selected && server.kind === 'plex'));
  const sleepingEnd = useRef('');
  type ObservationEvent = Parameters<NonNullable<typeof session.view.onObservation>>[0];
  const lastReport = useRef<ObservationEvent | null>(null);
  const onObservation = (event: ObservationEvent) => {
    if (event.sessionId !== sessionId) return;
    lastReport.current = event;
    session.view.onObservation?.(event);
  };
  const onSnapshot: typeof session.view.onSnapshot = snapshot => {
    // The session clears its sleep timer on the final snapshot.
    if (snapshot.state === 'ended' && sessionId && snapshot.sessionId === sessionId &&
      session.chrome.sleep && session.chrome.sleep.value.mode !== 'off') sleepingEnd.current = sessionId;
    session.view.onSnapshot?.(snapshot);
    if (snapshot.state !== 'ended' || !sessionId || snapshot.sessionId !== sessionId) return;
    if (Platform.OS !== 'web' || !plex || target.kind !== 'title' || local || !snapshot.sourceId) return;
    const { sourceGeneration, seekGeneration, position, sourceId } = snapshot;
    // Web emits snapshots before observations. If its progress throttle skipped this final report,
    // forward the terminal snapshot once the player's synchronous observation handler has run.
    queueMicrotask(() => {
      const plan = store.getState().playback.plan;
      if (plan?.sessionId !== sessionId || plan.state === 'ended' ||
        plan.sourceGeneration !== sourceGeneration || plan.seekGeneration !== seekGeneration) return;
      const last = lastReport.current?.sessionId === sessionId ? lastReport.current.observation : undefined;
      if (last?.state === 'ended' && last.sourceGeneration === sourceGeneration && last.seekGeneration === seekGeneration) return;
      const sequence = (last?.sequence ?? 0) + 1;
      onObservation({ sessionId, observation: {
        idempotencyKey: `${sessionId}:${sourceGeneration}:${seekGeneration}:${sequence}`,
        sourceGeneration, seekGeneration, sequence, state: 'ended', observedAt: new Date().toISOString(),
        positionSeconds: position, selectedPathId: sourceId, playableRanges: [],
      } });
    });
  };

  const { stop } = session;
  const close = useCallback(() => {
    setClosing(true);
    allowClose();
    stop();
    backToOrigin(offline || local ? '/downloads' : '/');
  }, [allowClose, stop, offline, local]);
  closeRef.current = close;
  const menu = useCallback(() => { if (backFromNavigation(MENU) === 'dropped') closeRef.current(); }, []);
  useLayoutEffect(() => {
    if (!focused || closing || !guideWatch || !liveController || target.kind !== 'channel') return;
    const tile = liveController.view().tile;
    if (guideRotationAction('sideways', guideOrientation, liveController.guidePreviewEnabled, tile, guideWatch) === 'return') close();
  }, [focused, closing, guideOrientation, guideWatch, liveController, target.kind, close]);

  const openAfterEnd = async (titleId: string, endedSessionId: string) => {
    if (!navigation.isFocused() || store.getState().playback.sessionId !== endedSessionId) return;
    await store.playback.stop();
    const { auth, playback } = store.getState();
    if (!navigation.isFocused() || playback.target) return;
    setClosing(true);
    allowClose();
    // Downloads is the available destination when the route guard requires an online detail page.
    if (auth.phase === 'offline' || auth.phase === 'signed-out') {
      router.dismissTo('/downloads');
      return;
    }
    const stack = navigation.getState();
    const previous = stack?.routes[stack.index - 1];
    requestPlaybackEndFocus(titleId);
    if (previous?.name === 'title/[id]' && (previous.params as { id?: string } | undefined)?.id === titleId) {
      router.back();
    } else {
      router.replace({ pathname: '/title/[id]', params: { id: titleId } });
    }
  };
  const endReturn = detailTitle
    ? { title: detailTitle, nextKnown: next !== undefined, open: openAfterEnd } : undefined;

  const liveChannelId = session.view.plan?.channelId || (target.kind === 'channel' ? id : '');
  const labelChannelId = liveChannelId || (target.kind === 'programme' ? target.channelId : '');
  const retainedLabel = useWatchChannelLabel(live?.controller, retainGuide ? labelChannelId : '', !!liveChannelId);
  const channel = !retainGuide && labelChannelId ? liveView.guide?.channels.find(c => c.id === labelChannelId) : undefined;
  const channelLabel = retainGuide ? retainedLabel : channel ? liveChannelId ? `${channel.number} · ${channel.name}` : channel.name : '';
  const title = liveChannelId && channelLabel
    ? channelLabel
    : target.kind === 'programme'
      ? [session.view.plan?.title, !liveChannelId ? channelLabel : undefined].filter(Boolean).join(' · ') || msg('catchUp.fromArchive')
    : target.kind === 'library-live'
      ? session.view.plan?.title ?? 'Live'
    : target.kind === 'extra'
      ? extraTitle || session.view.plan?.title || msg('ui.nowPlaying')
      : heading(playingCard, session.chrome.plan?.title || msg('ui.nowPlaying'));
  // Now Playing (the system's controls): the heading the chrome shows, and the title's poster.
  const poster = target.kind === 'title' ? playingCard?.poster : undefined;
  const metadata = useMemo(() => ({ title, ...(poster ? { artworkUrl: poster } : {}) }), [title, poster]);
  const desktopVideo = focused && interactive && !!skin && !closing;
  const previousEpisode = useDesktopPreviousEpisode(store, detailTitle?.kind === 'episode' ? detailTitle : undefined,
    desktopVideo && lookUpNext && !!desktopMediaSession());
  useDesktopVideo({
    state: session.chrome, title, artwork: poster, active: desktopVideo, close,
    next: nextEpisode ? () => nextEpisode.play(false) : undefined,
    previous: previousEpisode ? () => startNextTitle(previousEpisode) : undefined,
  });
  if (!skin) return <View style={styles.stage} />;
  const state = { ...chrome, NativeControlsButton, NativeControlsLayer, NativeControlsVolume, NativePlayerControls, liveScrubSeek: liveScrubSeek(session.view), pipSupported: VelaPlayer.pipSupported?.(session.view), title: holdingPicture ? oldPlan?.title || msg('ui.nowPlaying') : title, close, cast, nextEpisode, nextEpisodePending, playQueue, endReturn, startVersion, useAutomatic, autoplaySleepEnded: !!sessionId && sleepingEnd.current === sessionId, routeFocused: focused, backExits: launch === '1', episode: playingCard?.kind === 'episode',
        playingTitle: target.kind === 'title' && !holdingPicture ? {
          title: detailTitle, card: startingCard, showId: parentShowId, show: showDetail?.title[0],
        } : undefined,
  };
  if (guidePicture === '1' && picture) return focused && interactive ? <PromotedWatch
    host={skin} state={state} scopedHost={scopedHost} onMenu={menu}
    view={{ ...session.view, ref: playerView, onSnapshot, onObservation, metadata }} /> : null;
  return (
    <ScopedBackProvider value={scopedHost}>
      <RouteSurface host={skin} state={state}>
        {captionInsets => interactive && (session.view.plan || episodeHandoff !== null) ? (
          <View pointerEvents={guidedTvFocus() || Platform.OS === 'android' ? 'none' : 'box-none'} style={StyleSheet.absoluteFill}>
            <WatchSessionHandoff {...session.view} ref={playerView} handoffFrom={stageReplacement ? handoffFrom : undefined}
              onSnapshot={onSnapshot} onObservation={onObservation} metadata={metadata} captionInsets={captionInsets} />
          </View>
        ) : null}
      </RouteSurface>
    </ScopedBackProvider>
  );
}

type SurfaceProps = ComponentProps<typeof WatchSurface>;

/** tvOS's Menu in the picture above the pages, as the native stack reports it for a page of its own. */
const MENU = { data: { action: { type: 'POP' } } };

function PromotedWatch({ host, state, scopedHost, view, onMenu }: {
  host: SurfaceProps['host'];
  state: SurfaceProps['state'];
  scopedHost: ComponentProps<typeof ScopedBackProvider>['value'];
  view: VelaPlayerViewProps;
  onMenu(): void;
}) {
  const [captionInsets, setCaptionInsets] = useState<CaptionInsets>();
  const frame = watchPictureFrame(host.viewport, state.pictureInPictureWindow);
  return <PhoneGuideWatchSlot view={{ ...view, captionInsets }} frame={frame} onMenu={onMenu} chrome={
    <ScopedBackProvider value={scopedHost}>
      <RouteSurface host={host} state={state} externalPicture>
        {insets => <WatchPictureInsets insets={insets} onChange={setCaptionInsets} />}
      </RouteSurface>
    </ScopedBackProvider>
  } />;
}

function WatchPictureInsets({ insets, onChange }: {
  insets: CaptionInsets | undefined; onChange(value: CaptionInsets | undefined): void;
}) {
  useLayoutEffect(() => { onChange(insets); }, [insets, onChange]);
  return null;
}

function RouteSurface(props: SurfaceProps) {
  if (Platform.isTV || Platform.OS === 'web') return <WatchSurface {...props} />;
  if (props.externalPicture) return <NativeWatchSurface {...props} />;
  // A full-screen modal owns its own UIKit/Android view and system bars.
  return <SafeAreaProvider><NativeWatchSurface {...props} /></SafeAreaProvider>;
}

function NativeWatchSurface({ host, ...props }: SurfaceProps) {
  const { width, height } = useSafeAreaFrame();
  const safe = useSafeAreaInsets();
  const { top, bottom } = safe;
  const { left, right } = watchSideInsets(width, height, Platform.OS === 'ios' && !Platform.isPad, safe.left, safe.right);
  const watchHost = useMemo(() => ({
    ...host,
    viewport: {
      ...host.viewport,
      width: width - left - right,
      height,
      insets: { top, right: 0, bottom, left: 0 },
      sides: { left, right },
    },
  }), [host, width, height, top, right, bottom, left]);
  return <WatchSurface {...props} host={watchHost} />;
}

const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: '#000' },
});
