// Live TV for the signed-in server: one live controller (listings, the preview tile, zapping)
// per server and viewer with live TV, disposed when either changes. Full watch of a channel opens
// the watch route with `kind=channel`.
import { router } from './router';
import { useEffect, useState } from 'react';
import { viewerGuideView, type ArchiveRange, type Vela as Store } from '@vela/core';
import { sampleUIFrames } from '@vela/player';
import { LiveController, liveSource } from '@vela/skin/src/widgets/guide';
import { preferences } from './data/preferences';

// A player action updates the current route. Each request can start a fresh session even when it
// names the same programme again after Go live.
let playbackRequest = 0;

function openWatch(channelId: string, inPlace: boolean): void {
  const target = { pathname: '/watch/[id]' as const, params: { id: channelId, kind: 'channel' } };
  if (inPlace) router.setParams({
    ...target.params, channelId: undefined, from: undefined, startAt: undefined, durationSeconds: undefined,
    playbackRequest: String(++playbackRequest),
  });
  else router.push(target);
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

/** `session` changes with the server and viewer (the auth revision); null while signed out. */
export function useLiveController(store: Store, session: number | null, offered?: boolean): LiveController | null {
  const [entry, setEntry] = useState<{ session: number; controller: LiveController } | null>(null);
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
        if (!current || !access) return;
        made = new LiveController({
          source: liveSource(access.api, access.client),
          scope: access.scope,
          images: access.images,
          previewMode: access.previewMode,
          memory: preferences,
          guideView: viewerGuideView(store.getState()),
          onGuideView: change => store.guideViews.remember(change),
          openWatch,
          catchUp: access.catchUp,
          ...(access.catchUp.archive ? { openCatchUp } : {}),
          ...(access.recordings ? { recordings: access.recordings } : {}),
        });
        setEntry({ session, controller: made });
      },
      () => undefined,
    );
    return () => {
      current = false;
      made?.dispose();
      setEntry(null);
    };
  }, [store, session, withheld]);
  return entry && entry.session === session && !withheld ? entry.controller : null;
}
