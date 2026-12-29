// Where a document's browse presses go: a library (a live library is Live TV), a collection, an
// extra played full screen, or a live hit from search.
import { router } from '../router';
import type { Vela as Store } from '@vela/core';
import { calendarOffered } from '@vela/core';
import { screenOf } from '../plugin-screens';
import { CALENDAR_DESTINATION, isLiveDestination } from '../navigation';
import { liveHitTarget } from './live-hit';
import { libraryOpenParams } from './library-query';
import { switchSection } from '../section-route';
import type { LiveController } from '@vela/skin/src/widgets/guide';

/** Row entries that open as a collection page rather than a title. */
export const COLLECTION_KINDS = ['collection', 'directory', 'playlist'];

/** A library from the shell or home, on the viewer's saved tab and sort. Moving between libraries
 * replaces the page, so Back is home. */
export function openLibrary(store: Store, id: string, fromRoute: string, openLive?: () => void): void {
  if (id === CALENDAR_DESTINATION) {
    if (fromRoute !== 'calendar' && calendarOffered(store.getState())) switchSection(options => router.push('/calendar', options));
    return;
  }
  const screen = screenOf(id);
  if (screen) {
    const target = { pathname: '/screen/[id]' as const, params: { id: screen } };
    if (fromRoute === 'library' || fromRoute === 'screen') switchSection(options => router.replace(target, options));
    else switchSection(options => router.push(target, options));
    return;
  }
  if (isLiveDestination(store.getState().libraries.value, id)) {
    // A Live library is an in-app Live TV entry; without a caller-supplied entry it opens the guide.
    if (openLive) openLive();
    else switchSection(options => router.push('/live', options));
    return;
  }
  const target = { pathname: '/library/[id]' as const, params: { id, ...libraryOpenParams(store, id) } };
  if (fromRoute === 'library') switchSection(options => router.replace(target, options));
  else switchSection(options => router.push(target, options));
}

export function openCollection(id: string, kind?: string, row?: string): void {
  router.push({ pathname: '/collection/[id]', params: { id, ...(kind === 'playlist' ? { playlist: '1' } : {}), ...(row ? { row } : {}) } });
}

/** `playExtra {extra.id}`: a trailer or featurette, played on the watch route. */
export function playExtra(id: string): void {
  if (id) router.push({ pathname: '/watch/[id]', params: { id, kind: 'extra' } });
}

const searchLandings = new WeakMap<Store, object>();

/** `openHit {hit.ref}`: `channel|<id>` or `programme|<id>` from the open query's live hits. */
export function openHit(store: Store, ref: string, live: LiveController | null): void {
  const search = store.getState().search;
  const target = liveHitTarget(ref, search.fast.liveProgrammes, Date.now());
  if (!target) return;
  const request = {};
  searchLandings.set(store, request);
  if (target.pathname !== '/live' || !live) {
    router.push(target);
    return;
  }
  const { ch, prog, at } = target.params;
  void live.prepareProgrammeGuide(ch, prog, at).then(() => {
    if (searchLandings.get(store) !== request || store.getState().search.generation !== search.generation) return;
    switchSection(options => router.push(target, options));
  });
}
