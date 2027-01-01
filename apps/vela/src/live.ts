// Live TV for the signed-in server: one live controller (listings, the preview tile, zapping)
// per server and viewer with live TV, disposed when either changes. Full watch of a channel opens
// the watch route with `kind=channel`.
import { router } from './router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { viewerGuideView, type ArchiveRange, type Vela as Store } from '@vela/core';
import { sampleUIFrames } from '@vela/player';
import { LiveController, liveSource } from '@vela/skin/src/widgets/guide';
import { isTvFormFactor } from '@vela/skin/src/tv-focus';
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { readPreviewMute } from '@vela/skin/src/widgets/guide/tile';
import { preferences, readPreference } from './data/preferences';
import { notePreviewActivity, notePreviewSound } from './preview-activity';

const PREVIEW_SOUND = 'guide-preview-audio';

function listening(store: Store): boolean {
  const phase = store.getState().audio.phase;
  return phase === 'playing' || phase === 'buffering' || phase === 'loading';
}

function browserSoundAllowed(): boolean {
  // Sticky activation covers a tune that completes after the original gesture.
  // The web player also handles a browser rejecting the eventual play request.
  return typeof navigator !== 'undefined' && navigator.userActivation?.hasBeenActive !== false;
}

const androidTv = Platform.OS === 'android' && Platform.isTV;
const nativeGuide = Platform.OS === 'ios' || Platform.OS === 'android' ? requireOptionalNativeModule<{
  readOpeningLineup?(): string | null;
  writeOpeningLineup?(value: string): void;
  readScopedOpeningLineup?(scope: string): string | null;
  writeScopedOpeningLineup?(scope: string, value: string): void;
  clearScopedOpeningLineup?(scope: string): void;
}>('VelaGuide') : null;
const openingLineup = Platform.OS === 'ios' || androidTv ? nativeGuide : null;

// A player action updates the current route. Each request can start a fresh session even when it
// names the same programme again after Go live.
let playbackRequest = 0;

function openWatch(channelId: string, inPlace: boolean, promote?: boolean, origin?: import('@vela/skin/src/widgets/guide/phone-activation').GuideWatchOrigin): void {
  const target = { pathname: '/watch/[id]' as const, params: { id: channelId, kind: 'channel' } };
  if (inPlace) router.setParams({
    ...target.params, channelId: undefined, from: undefined, startAt: undefined, durationSeconds: undefined, reminderStart: undefined,
    playbackRequest: String(++playbackRequest),
  });
  else router.push({ ...target, params: { ...target.params,
    ...(promote && { guidePicture: '1' }), ...(origin && { guideWatch: origin }),
  } });
}

function openCatchUp(channelId: string, programmeId: string, from: 'start' | undefined, inPlace: boolean, range?: ArchiveRange): void {
  const params = {
    id: programmeId, kind: 'programme', channelId, from,
    startAt: range?.startAt, durationSeconds: range ? String(range.durationSeconds) : undefined,
  };
  if (inPlace) router.setParams({ ...params, reminderStart: undefined, playbackRequest: String(++playbackRequest) });
  else router.push({ pathname: '/watch/[id]', params: {
    id: params.id, kind: params.kind, channelId,
    ...(from ? { from } : {}), ...(range ? { startAt: range.startAt, durationSeconds: params.durationSeconds } : {}),
  } });
}

/** `session` changes with the server and viewer (the auth revision); null while signed out. `pending`
 * is true until this session either has its controller or turns out to have none. */
export function useLiveController(store: Store, session: number | null, offered?: boolean, rowBudgetMs?: number): { controller: LiveController | null; pending: boolean } {
  const [entry, setEntry] = useState<{ session: number; controller: LiveController | null } | null>(null);
  useEffect(() => {
    if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS !== '1') return;
    const root = globalThis as typeof globalThis & { __velaGuideUIFrames?: typeof sampleUIFrames };
    root.__velaGuideUIFrames = sampleUIFrames;
    return () => { delete root.__velaGuideUIFrames; void sampleUIFrames(false); };
  }, []);
  // Learning that live TV is offered must not replace a controller that is already tuning.
  const withheld = offered === false;
  useEffect(() => {
    if (session === null || withheld) return;
    let made: LiveController | null = null;
    let current = true;
    let unsubscribeAudio: (() => void) | undefined;
    let unsubscribeSound: (() => void) | undefined;
    let choice: boolean | null | undefined;
    // Start alongside controller discovery. If storage is still pending at playback,
    // the first picture can start silently and the choice applies at the next tune.
    void readPreference(PREVIEW_SOUND).then(readPreviewMute, () => null).then(value => {
      choice = value;
      if (current) made?.restorePreviewMute(value);
    });
    store.live.access().then(
      access => {
        if (!current) return;
        if (!access) return setEntry({ session, controller: null });
        made = new LiveController({
          source: liveSource(access.api, access.client),
          rowBudgetMs,
          nativeTvGuide: androidTv && rowBudgetMs === undefined,
          nativeGuideTime: nativeGuide !== null,
          scope: access.scope,
          ...(store.getState().auth.serverKind === 'ether' ? { watchLineup: () => store.appearance.watchLineup() } : {}),
          images: access.images,
          previewMode: access.previewMode,
          memory: preferences,
          previewAudio: {
            defaultMuted: !isTvFormFactor() || quietPlayback(),
            choice,
            save: muted => {
              try { preferences.set(PREVIEW_SOUND, muted ? 'muted' : 'audible'); } catch { /* Retain the choice in memory. */ }
            },
            pauseListening: () => store.audio.pause(),
            ...(Platform.OS === 'web' && { canAutoplaySound: browserSoundAllowed }),
          },
          ...(openingLineup ? { openingMemory: {
            read: () => openingLineup.readScopedOpeningLineup?.(access.scope) ?? openingLineup.readOpeningLineup?.() ?? null,
            clear: () => {
              if (openingLineup.clearScopedOpeningLineup) openingLineup.clearScopedOpeningLineup(access.scope);
              else if (openingLineup.writeScopedOpeningLineup) openingLineup.writeScopedOpeningLineup(access.scope, 'null');
              else openingLineup.writeOpeningLineup?.('null');
            },
            write: (value: string) => {
              if (openingLineup.writeScopedOpeningLineup) openingLineup.writeScopedOpeningLineup(access.scope, value);
              else openingLineup.writeOpeningLineup?.(value);
            },
          } } : {}),
          guideView: viewerGuideView(store.getState()),
          onGuideView: change => store.guideViews.remember(change),
          onActivity: notePreviewActivity,
          openWatch,
          openGuide: () => router.navigate('/live'),
          catchUp: access.catchUp,
          ...(access.catchUp.archive ? { openCatchUp } : {}),
          ...(access.recordings ? { recordings: access.recordings } : {}),
        });
        const updateListening = () => made?.setListening(listening(store));
        updateListening();
        unsubscribeAudio = store.subscribe(updateListening);
        const controller = made;
        unsubscribeSound = controller.subscribe(() => {
          const { tile } = controller.view();
          notePreviewSound(!tile.fullscreen && !tile.muted && tile.state === 'playing');
        });
        setEntry({ session, controller: made });
      },
      () => { if (current) setEntry({ session, controller: null }); },
    );
    return () => {
      current = false;
      unsubscribeAudio?.();
      unsubscribeSound?.();
      notePreviewSound(false);
      made?.dispose();
      setEntry(null);
    };
  }, [store, session, withheld, rowBudgetMs]);
  const settled = session === null || withheld || entry?.session === session;
  return { controller: !withheld && entry?.session === session ? entry.controller : null, pending: !settled };
}
