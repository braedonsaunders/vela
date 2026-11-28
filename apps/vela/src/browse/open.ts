// Where a document's browse presses go: a library (a live library is Live TV), a collection, an
// extra played full screen, and a live hit from search (a channel's guide, or a programme: watched
// while it airs, else the guide at its time).
import { startTransition } from 'react';
import { router } from '../router';
import type { Vela as Store } from '@vela/core';
import { screenOf } from '../plugin-screens';
import { libraryOpenParams } from './library-query';

/** Row entries that open as a collection page rather than a title. */
export const COLLECTION_KINDS = ['collection', 'directory', 'playlist'];

/** A move between top-level sections renders as a transition: React draws it in slices between
 * frames, rather than in the press's own task, and the router dispatches it the same way. The
 * section on show stays until the next one is ready, which a retained section is at once. */
export function switchSection(go: (options: { inTransition: true }) => void): void {
  startTransition(() => go({ inTransition: true }));
}

/** A library from the shell or home, on the viewer's saved tab and sort. Moving between libraries
 * replaces the page, so Back is home. */
export function openLibrary(store: Store, id: string, fromRoute: string): void {
  const screen = screenOf(id);
  if (screen) {
    const target = { pathname: '/screen/[id]' as const, params: { id: screen } };
    if (fromRoute === 'library' || fromRoute === 'screen') switchSection(options => router.replace(target, options));
    else switchSection(options => router.push(target, options));
    return;
  }
  const destination = store.getState().libraries.value?.find(d => d.id === id);
  if (destination?.kind === 'live') {
    switchSection(options => router.push('/live', options));
    return;
  }
  const target = { pathname: '/library/[id]' as const, params: { id, ...libraryOpenParams(store, id) } };
  if (fromRoute === 'library') switchSection(options => router.replace(target, options));
  else switchSection(options => router.push(target, options));
}

export function openCollection(id: string, kind?: string): void {
  router.push({ pathname: '/collection/[id]', params: { id, ...(kind === 'playlist' ? { playlist: '1' } : {}) } });
}

/** `playExtra {extra.id}`: a trailer or featurette, played on the watch route. */
export function playExtra(id: string): void {
  if (id) router.push({ pathname: '/watch/[id]', params: { id, kind: 'extra' } });
}

/** The search hand-off can only open the guide within its six days ahead. */
const GUIDE_REACH_MS = 6 * 24 * 3600 * 1000;

/** `openHit {hit.ref}`: `channel|<id>` or `programme|<id>` from the open query's live hits. */
export function openHit(store: Store, ref: string): void {
  const [kind = '', id = ''] = ref.split('|');
  if (!id) return;
  if (kind === 'channel') {
    router.push({ pathname: '/live', params: { ch: id } });
    return;
  }
  if (kind !== 'programme') return;
  const programme = store.getState().search.fast.liveProgrammes.find(p => p.id === id);
  if (!programme) return;
  const now = Date.now();
  if (programme.startMs <= now && now < programme.endMs) {
    router.push({ pathname: '/watch/[id]', params: { id: programme.channelId, kind: 'channel' } });
  } else if (programme.startMs - now <= GUIDE_REACH_MS) {
    const params = { ch: programme.channelId, prog: programme.id, at: programme.startISO };
    router.push({ pathname: '/live', params });
  }
}
