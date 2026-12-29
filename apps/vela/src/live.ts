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
import { preferences } from './data/preferences';
import { notePreviewActivity } from './preview-activity';

const androidTv = Platform.OS === 'android' && Platform.isTV;
const openingLineup = Platform.OS === 'ios' || androidTv ? requireOptionalNativeModule<{
  readOpeningLineup?(): string | null;
  writeOpeningLineup?(value: string): void;
  readScopedOpeningLineup?(scope: string): string | null;
  writeScopedOpeningLineup?(scope: string, value: string): void;
  clearScopedOpeningLineup?(scope: string): void;
}>('VelaGuide') : null;

// A player action updates the current route. Each request can start a fresh session even when it
// names the same programme again after Go live.
let playbackRequest = 0;

function openWatch(channelId: string, inPlace: boolean, promote?: boolean): void {
  const target = { pathname: '/watch/[id]' as const, params: { id: channelId, kind: 'channel' } };
  if (inPlace) router.setParams({
    ...target.params, channelId: undefined, from: undefined, startAt: undefined, durationSeconds: undefined,
    playbackRequest: String(++playbackRequest),
  });
  else router.push(promote ? { ...target, params: { ...target.params, guidePicture: '1' } } : target);
}

function openCatchUp(channelId: string, programmeId: string, from: 'start' | undefined, inPlace: boolean, range?: ArchiveRange): void {
  const params = {
    id: programmeId, kind: 'programme', channelId, from,
    startAt: range?.startAt, durationSeconds: range ? String(range.durationSeconds) : undefined,
  };
  if (inPlace) router.setParams({ ...params, playbackRequest: String(++playbackRequest) });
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
    store.live.access().then(
      access => {
        if (!current) return;
        if (!access) return setEntry({ session, controller: null });
        made = new LiveController({
          source: liveSource(access.api, access.client),
          rowBudgetMs,
          nativeTvGuide: androidTv && rowBudgetMs === undefined,
          scope: access.scope,
          ...(store.getState().auth.serverKind === 'ether' ? { watchLineup: () => store.appearance.watchLineup() } : {}),
          images: access.images,
          previewMode: access.previewMode,
          memory: preferences,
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
        setEntry({ session, controller: made });
      },
      () => { if (current) setEntry({ session, controller: null }); },
    );
    return () => {
      current = false;
      made?.dispose();
      setEntry(null);
    };
  }, [store, session, withheld, rowBudgetMs]);
  const settled = session === null || withheld || entry?.session === session;
  return { controller: !withheld && entry?.session === session ? entry.controller : null, pending: !settled };
}
