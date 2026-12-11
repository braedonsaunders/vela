import { useVelaState } from '@vela/core/react';
// The watch route: a title, a channel (`?kind=channel`) or an extra (`?kind=extra`) played full
// screen through VelaPlayerView, under the player chrome in the active document's look. Core's
// playback slice starts, follows and stops the session; this route is the trusted host that hands
// the server's media authorization to the player.
import { useIsFocused, useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { backToOrigin, router } from '../../src/router';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';
import { msg, type Person, type PlaybackTarget } from '@vela/core';
import { liveScrubSeek, onVideoBeneathPage, pictureInPicture, VelaPlayer, VelaPlayerView } from '@vela/player';
import type { DetailModel } from '@vela/skin';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { guidedTvFocus } from '@vela/skin/src/tv-focus';
import { initialWatchMute, useLiveContext, useLiveView, useLiveWatch } from '@vela/skin/src/widgets/guide';
import { playbackSuccessorSpoilerCard } from '@vela/skin/src/episode-spoilers';
import { backFromNavigation, nextTitleLabel, useBackHeld, useNextTitle, usePlaybackSession, WatchSurface, type NextEpisode } from '@vela/skin/src/widgets/player';
import { pausedCastSource } from '@vela/skin/src/widgets/player/paused-cast-model';
import { playerUsesHandheldGeometry } from '@vela/skin/src/widgets/player/look';
import { phoneControlLayout, watchSideInsets } from '@vela/skin/src/widgets/player/phone-layout';
import { requestPlaybackEndFocus } from '../../src/playback-end-focus';
import { startPosition } from '../../src/play-action';
import { markPlayStart } from '../../src/play-start';
import { watchAllowed } from '../../src/watch-gate';
import { TrailerEmbedWatch } from '../../src/trailer-embed';
import { useVela } from '../../src/vela';
import { extraWatchTitle, watchExtra } from '../../src/watch-extra';

/** "S1 · E2 · Name" for an episode, the name otherwise. */
function heading(detail: DetailModel | undefined): string {
  const title = detail?.title[0];
  if (!title) return msg('ui.nowPlaying');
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

function WatchPlayer({ extraTitle }: { extraTitle?: string }) {
  const interactive = useContext(LaunchInteractive);
  const { playActionId } = useLocalSearchParams<{ playActionId?: string }>();
  useLayoutEffect(() => {
    if (playActionId) markPlayStart(playActionId, 'watch_commit');
  }, [playActionId]);
  const { id = '', kind, libraryId, tab, mediaSourceId, audioTrackId, positionSeconds, versionId, channelId, from, showId, startAt, durationSeconds, playbackRequest } = useLocalSearchParams<{ id: string; kind?: string; libraryId?: string; tab?: string; mediaSourceId?: string; audioTrackId?: string; positionSeconds?: string; versionId?: string; channelId?: string; from?: string; showId?: string; startAt?: string; durationSeconds?: string; playbackRequest?: string }>();
  const { host, openTitle, store } = useVela();
  const navigation = useNavigation();
  const target = useMemo(() => ({ ...targetOf(kind, id, libraryId, tab, channelId, from, showId, startAt, durationSeconds), ...(kind !== 'channel' && kind !== 'extra' && kind !== 'library-live' && startPosition(positionSeconds) !== undefined ? { positionSeconds: startPosition(positionSeconds) } : {}), ...(mediaSourceId ? { mediaSourceId } : {}), ...(audioTrackId ? { audioTrackId } : {}), ...(versionId ? { versionId } : {}) }), [kind, id, libraryId, tab, mediaSourceId, audioTrackId, positionSeconds, versionId, channelId, from, showId, startAt, durationSeconds]);
  const live = useLiveContext();
  const liveView = useLiveView(target.kind === 'channel' || target.kind === 'programme');
  // A channel's session is the live controller's: its plan, its refusal (or a retry on the
  // server's terms) and Try again all come from the tile tuned to this channel.
  const tile = liveView.tile.channelId === id ? liveView.tile : null;
  const owned = target.kind === 'channel' && live ? {
    plan: tile?.plan ?? null,
    presented: tile?.presented,
    initialSound: { muted: initialWatchMute(tile) },
    defaultMuted: tile?.fullscreen ? false : undefined,
    failure: tile?.failure ?? null,
    retrying: tile?.retrying ?? null,
    snapshot: (value: Parameters<typeof live.controller.tileSnapshot>[0]) => live.controller.tileSnapshot(value, 'watch'),
    retry: () => live.controller.retryWatch(id),
    updatePlan: (plan: Parameters<typeof live.controller.updateWatchPlan>[0]) => live.controller.updateWatchPlan(plan),
  } : undefined;
  // Android's picture-in-picture window keeps the watch on screen while the app is in the background.
  const { width, height } = useWindowDimensions();
  const webPicture = Platform.OS === 'web' && phoneControlLayout(width, height, playerUsesHandheldGeometry(), false).compact;
  const focused = useIsFocused();
  const session = usePlaybackSession(target, owned, pictureInPicture, webPicture, playbackRequest, focused, playActionId);
  // The desktop shells draw their native video beneath the page while it plays.
  const [videoBeneathPage, setVideoBeneathPage] = useState(false);
  useEffect(() => onVideoBeneathPage(setVideoBeneathPage), []);
  const selectVersion = (versionId?: string) => router.setParams({ versionId, audioTrackId: undefined, mediaSourceId: undefined });
  const startVersion = session.chrome.startVersion ?? (target.kind === 'title' ? { selected: target.versionId, choose: selectVersion } : undefined);
  const useAutomatic = session.chrome.startVersion ? session.chrome.useAutomatic
    : target.kind === 'title' && target.versionId ? () => selectVersion() : undefined;
  const skin = host('watch', id);
  // The chrome can show startup, Retry and Close before a media plan or frame arrives.
  useWatchLaunchReady(!!skin);
  const sessionId = session.view.plan?.sessionId ?? '';
  const channels = liveView.guide?.channels;
  // A programme from the archive flicks channels too: up and down tune the neighbours live.
  useLiveWatch(focused && (target.kind === 'channel' || target.kind === 'programme'));
  useEffect(() => {
    if (!live || target.kind !== 'channel' || !focused || !id) return;
    live.controller.enterWatch(id);
    return () => { setTimeout(() => live.controller.leaveWatch(id), 0); };
  }, [live, focused, target.kind, id]);
  const [closing, setClosing] = useState(false);
  // A remote Back dismisses the chrome. The player's explicit Close can leave with chrome showing.
  const backHeld = useBackHeld();
  const allowClose = usePreventRemove(focused && backHeld && !closing, backFromNavigation);

  const local = session.view.plan?.sessionId.startsWith('local-') === true;
  const offline = useVelaState(state => state.auth.phase === 'offline');
  useEffect(() => (!offline && !store.downloads.isPlayable(id) && id && target.kind === 'title' ? openTitle(id) : undefined), [id, target.kind, openTitle, offline, store]);

  // Media authorization belongs to the signed-in session (src/media-access.ts), not to a watch.

  // The playback successor: the chrome offers it (and on the final credits, in place of Skip
  // credits). Starting it keeps this route, so the session in hand stops before the next begins.
  const detailTitle = skin?.env.detail?.title[0];
  const lookUpNext = !offline && !local && target.kind === 'title';
  const titleLoad = useVelaState(state => state.titles[id]?.load);
  const next = useNextTitle(lookUpNext && detailTitle?.id === id ? detailTitle : undefined);
  const nextEpisodePending = lookUpNext && (next === undefined
    || (detailTitle?.id !== id && titleLoad !== 'ready' && titleLoad !== 'failed'));
  const [episodeHandoff, setEpisodeHandoff] = useState<string | null>(null);
  const terminalPlaybackFailure = useVelaState(state => state.playback.target?.id === id &&
    state.playback.phase === 'failed' && state.playback.retryAfterSeconds === 0);
  useEffect(() => {
    if (episodeHandoff === id && (sessionId || terminalPlaybackFailure)) setEpisodeHandoff(null);
  }, [episodeHandoff, id, terminalPlaybackFailure, sessionId]);
  const episodeSpoilers = useVelaState(state => state.playerSettings.episodeSpoilers);
  const detail = skin?.env.detail;
  const playingDetail = target.kind === 'title' && detailTitle?.id === id ? detail : undefined;
  const castShowId = playingDetail && detailTitle?.kind === 'episode' ? detailTitle.showId || showId : undefined;
  const showDetail = useVelaState(state => castShowId ? state.titles[castShowId]?.value : undefined);
  const showCast = useVelaState(state => state.playerSettings.showCastWhenPaused);
  const castSource = pausedCastSource(playingDetail, episodeSpoilers);
  const castFallback = showCast && castSource === 'show' && castShowId && castShowId !== id ? castShowId : undefined;
  useEffect(() => {
    if (castFallback && !offline) return openTitle(castFallback);
  }, [castFallback, offline, openTitle]);
  const castDetail = castSource === 'show' ? (castFallback ? showDetail : undefined) : playingDetail;
  const castTitle = castDetail && castDetail.title[0];
  const cast = castTitle && castDetail && {
    people: castDetail.castPeople,
    openPerson: offline ? undefined : (person: Person) =>
      router.push({ pathname: '/person', params: { title: castTitle.id, name: person.name, library: libraryId ?? '' } }),
  };
  const nextDisplay = useMemo(() => next && playbackSuccessorSpoilerCard(next, episodeSpoilers), [next, episodeSpoilers]);
  const nextEpisode = useMemo<NextEpisode | null>(() => next && nextDisplay ? {
    episode: nextDisplay,
    label: nextTitleLabel(nextDisplay),
    play: completeEpisode => {
      // Keep the native window's mode request alive while the next plan is fetched.
      if (Platform.OS === 'android' && Platform.isTV) setEpisodeHandoff(next.id);
      if (completeEpisode) void store.playback.stop({ completeEpisode: id });
      router.setParams({ id: next.id, kind: undefined, positionSeconds: undefined, mediaSourceId: undefined,
        audioTrackId: undefined, versionId: undefined, showId: next.kind === 'episode' ? next.showId || undefined : undefined, libraryId: next.libraryId });
    },
  } : null, [id, next, nextDisplay, store]);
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
  const endReturn = target.kind === 'title' && detailTitle?.id === id
    ? { title: detailTitle, nextKnown: next !== undefined, open: openAfterEnd } : undefined;

  const liveChannelId = session.view.plan?.channelId || (target.kind === 'channel' ? id : '');
  const channel = liveChannelId ? channels?.find(c => c.id === liveChannelId) : undefined;
  const programmeChannel = target.kind === 'programme' ? channels?.find(c => c.id === target.channelId) : undefined;
  const title = channel
    ? `${channel.number} · ${channel.name}`
    : target.kind === 'programme'
      ? [session.view.plan?.title, !liveChannelId ? programmeChannel?.name : undefined].filter(Boolean).join(' · ') || msg('catchUp.fromArchive')
    : target.kind === 'library-live'
      ? session.view.plan?.title ?? 'Live'
    : target.kind === 'extra'
      ? extraTitle || session.view.plan?.title || msg('ui.nowPlaying')
      : heading(skin?.env.detail);
  // Now Playing (the system's controls): the heading the chrome shows, and the title's poster.
  const poster = target.kind === 'title' ? skin?.env.detail?.title[0]?.poster : undefined;
  const metadata = useMemo(() => ({ title, ...(poster ? { artworkUrl: poster } : {}) }), [title, poster]);
  if (!skin) return <View style={styles.stage} />;
  return (
    <RouteSurface host={skin} videoBeneathPage={videoBeneathPage} state={{ ...session.chrome, liveScrubSeek: liveScrubSeek(session.view), pipSupported: VelaPlayer.pipSupported?.(session.view), title, close, cast, nextEpisode, nextEpisodePending, endReturn, startVersion, useAutomatic, autoplaySleepEnded: !!sessionId && sleepingEnd.current === sessionId, routeFocused: focused, episode: target.kind === 'title' && skin.env.detail?.title[0]?.kind === 'episode' }}>
      {captionInsets => interactive && (session.view.plan || episodeHandoff !== null) ? (
        <View pointerEvents={guidedTvFocus() || Platform.OS === 'android' ? 'none' : 'box-none'} style={StyleSheet.absoluteFill}>
          <VelaPlayerView {...session.view} onSnapshot={onSnapshot} onObservation={onObservation} metadata={metadata} captionInsets={captionInsets} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
    </RouteSurface>
  );
}

type SurfaceProps = ComponentProps<typeof WatchSurface>;

function RouteSurface(props: SurfaceProps) {
  if (Platform.isTV || Platform.OS === 'web') return <WatchSurface {...props} />;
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
