// Search's vocabulary (docs/skin-schema.md): the one list's state and size, a live hit's fields,
// and the collections routes.search repeats over. `search.titles` is the one list (titles by name,
// or by description as a fallback); `search.descriptive` stays empty, so a document drawing the
// two lanes it once had draws one list. The semantics are those of the Contract
// renderer's table (tools/renderer.ts at afc4578), key for key.
import { eventCard } from '../../event-card';
import { selectEnv } from '../../host-source';
import { cardFacts, joinMeta } from '../../meta-line';
import { msg, resultKey } from '@vela/core';
import type { Accessor, Ctx, Env } from '../../vocabulary';
import type { Hit, LiveChannelHit, LiveProgrammeHit, SearchView } from './model';

export const searchOption = (value: string | { id: string; label?: string }) => {
  const id = typeof value === 'string' ? value : value.id;
  return { id, label: (typeof value === 'string' ? undefined : value.label) ?? id.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) };
};

const yes = (value: boolean) => (value ? 'true' : 'false');

/** A key over the open query's search view; nothing while no query is open. */
function over(read: (s: SearchView) => string): Accessor {
  return (_, e) => (e.search ? read(e.search) : '');
}

/** A key over the live hit in context: one reader for a channel, one for a programme. */
function hit(channel: (x: LiveChannelHit) => string, programme: (x: LiveProgrammeHit) => string): Accessor {
  return c => {
    if (!c.hit) return '';
    return c.hit.kind === 'channel' ? channel(c.hit.channel) : programme(c.hit.programme);
  };
}

const ready = (s: SearchView) => s.titles.state === 'ready';
const airing = (s: SearchView) => (ready(s) ? s.titles.programmes.filter(p => p.airing) : []);
const upcoming = (s: SearchView) => (ready(s) ? s.titles.programmes.filter(p => !p.airing) : []);
const channels = (s: SearchView) => (ready(s) ? s.titles.channels : []);
const titles = (s: SearchView) => (ready(s) ? s.titles.items : []);
const descriptive = (s: SearchView) => s.descriptive.items;
const discovered = (s: SearchView) => (s.ai.state === 'off' ? [] : s.ai.items);

/** The list matches a description; when empty, the query asked for one, so the answer is about the mood. */
const describing = (s: SearchView) => !!s.byDescription;

export function searchResultAnnouncement(s: SearchView): string {
  if (s.sections) {
    const total = s.sections.reduce((count, section) => count + section.results.length, 0);
    if (!total && s.sections.some(section => section.status === 'loading')) return `Searching for ${s.query}`;
    return `${total} ${total === 1 ? 'result' : 'results'} for ${s.query}`;
  }
  if (s.titles.state === 'loading' || (s.refreshing && !titles(s).length)) return `Searching for ${s.query}`;
  if (s.titles.state === 'failed') return `Search failed for ${s.query}`;
  const count = (s.sources?.reduce((total, source) => total + source.items.length, 0) ?? 0) + titles(s).length + descriptive(s).length + discovered(s).length
    + channels(s).length + airing(s).length + upcoming(s).length;
  return `${count} ${count === 1 ? 'result' : 'results'} for ${s.query}`;
}

/** What each result's press does (`action:arg`, as the renderer tracks drawn presses), in the
 * order the results stand: the list's cards, then the live hits (on now, then coming up). */
export function searchResultPresses(s: SearchView): string[] {
  if (s.sections) return [
    ...s.sections.flatMap(section => section.results.map(result => `openSearchResult:${result.ref}`)),
    ...s.sections.filter(section => section.status === 'failed' || section.status === 'timed-out')
      .map(section => `searchServerPage:${section.id}`),
  ];
  const card = (x: { id: string; kind: string; receipt: string }) => `select:${x.id}|${x.kind}|${x.receipt}`;
  return [
    ...(s.sources?.filter(source => source.placement === 'lead').flatMap(source => source.items.map(card)) ?? []),
    ...[...titles(s), ...descriptive(s), ...discovered(s)].map(card),
    ...(s.sources?.filter(source => source.placement !== 'lead').flatMap(source => source.items.map(card)) ?? []),
    ...channels(s).map(x => `openHit:channel|${x.id}`),
    ...airing(s).map(x => `openHit:programme|${x.id}`),
    ...upcoming(s).map(x => `openHit:programme|${x.id}`),
  ];
}

/** A programme's channel line: its episode, then the channel. */
const programmeLine = (x: LiveProgrammeHit) => (x.episode !== '' ? `${x.episode} · ${x.channelName}` : x.channelName);

export const SEARCH_VOCABULARY: Record<string, Accessor> = {
  'search.canSearchAll': over(s => yes(!!s.canSearchAll || !!s.sections)),
  'search.allServers': over(s => yes(!!s.sections)),
  'search.filtering': over(s => yes(!!s.filtering)),
  'search.waitingForSources': over(s => yes(!!s.typeAhead && !!s.refreshing)),
  'search.sourceCount': over(s => String(s.sources?.reduce((count, source) => count + source.items.length, 0) ?? 0)),
  'search.sourceName': c => c.searchSource?.label ?? '',
  'search.sourceLoading': c => yes(c.searchSource?.state === 'loading'),
  'search.sourceHasCards': c => yes(!!c.searchSource?.items.length),
  'search.serverId': c => c.searchSection?.id ?? '',
  'search.serverName': c => c.searchSection?.name ?? '',
  'search.serverStatus': c => c.searchSection?.status ?? '',
  'search.serverError': c => yes(c.searchSection?.status === 'failed' || c.searchSection?.status === 'timed-out'),
  'search.cardFacts': (c, e) => {
    if (!c.card) return '';
    const short = e.small && (c.searchSection?.results.length ?? 0) >= 3;
    const card = eventCard(c.card);
    const parts = short ? [card.yearLabel, card.durationLabel] : [card.facts];
    // A phone's narrow cards wrap their facts between facts; wider and TV layouts keep the one line.
    return e.small && !e.tv ? cardFacts(parts, short ? '' : c.card.rating) : joinMeta(parts);
  },
  'search.phoneColumns': c => (c.searchSection?.results.length ?? 0) >= 3 ? '3' : '2',
  'search.serverHasResults': c => yes(!!c.searchSection?.results.length),
  'search.serverAction': c => yes(c.searchSection?.status === 'failed' || c.searchSection?.status === 'timed-out'
    || (c.searchSection?.status === 'ready' && !!c.searchSection.nextCursor)),
  'search.episodeContext': c => joinMeta([c.card?.episodeContext]),
  'search.serverEmpty': c => yes(c.searchSection?.status === 'ready' && !c.searchSection.results.length),
  'search.serverMore': c => yes(c.searchSection?.status === 'ready' && !!c.searchSection.nextCursor),
  'search.resultRef': c => c.searchResult?.ref ?? '',
  'search.resultId': c => c.searchSection && c.searchResult ? resultKey(c.searchSection.id, c.searchResult) : '',
  'search.libraryCount': (_, e) => String(e.search?.controls?.searchLibraries ? e.libraries?.length ?? 0 : 0),
  'search.library': over(s => s.controls?.library ?? ''),
  'search.sortCount': over(s => String(s.controls?.searchSorts?.length ?? 0)),
  'search.kindCount': over(s => String(s.controls?.searchKinds?.length ?? 0)),
  'search.kindOn': (c, e) => yes((c.opt?.id ?? '') === (e.search?.controls?.kind ?? '')),
  'search.sort': over(s => s.controls?.sort ?? ''),
  'search.direction': over(s => s.controls?.direction ?? ''),
  'search.kind': over(s => s.controls?.kind ?? ''),
  // A kind or library restriction is on: an empty answer is about the filters, not the words.
  'search.filtered': over(s => yes(!!s.controls?.kind || !!s.controls?.library)),
  'search.directionCount': over(s => String(s.controls?.searchSorts?.find(x => x.id === s.controls?.sort)?.directions.length ?? 0)),
  'search.moreFast': over(s => yes(!!s.more?.fast)),
  'search.moreDescriptive': over(s => yes(!!s.more?.descriptive)),
  // With no query open the title lane reads ready and empty.
  'env.search': (_, e) => e.search?.titles.state ?? 'ready',
  'search.titleCount': over(s => String(titles(s).length)),
  'search.describing': over(s => yes(describing(s))),
  'search.descriptiveState': over(s => s.descriptive.state),
  'search.descriptiveCount': over(s => String(descriptive(s).length)),
  'search.canRetry': over(s => yes(s.descriptive.state === 'failed' && s.descriptive.canRetry)),
  'search.aiState': over(s => s.ai.state),
  'search.aiCount': over(s => String(discovered(s).length)),
  'search.onNowCount': over(s => String(channels(s).length + airing(s).length)),
  'search.comingUpCount': over(s => String(upcoming(s).length)),
  'search.announcement': over(searchResultAnnouncement),

  'hit.id': hit(x => x.id, x => x.id),
  'hit.kind': c => c.hit?.kind ?? '',
  'hit.ref': hit(x => `channel|${x.id}`, x => `programme|${x.id}`),
  'hit.name': hit(x => (x.nowTitle !== '' ? x.nowTitle : x.name), x => x.name),
  'hit.channelName': hit(x => x.name, x => x.channelName),
  'hit.channelNumber': hit(x => x.number, () => ''),
  'hit.logo': hit(x => x.logo, x => x.channelLogo),
  'hit.artwork': hit(() => '', x => x.artwork),
  'hit.episode': hit(() => '', x => x.episode),
  'hit.live': hit(x => yes(x.nowTitle !== ''), x => yes(x.airing)),
  'hit.progressPct': hit(x => String(x.nowProgress * 100), x => String(x.progress * 100)),
  'hit.detail': hit(
    x => (x.nowEndLabel !== ''
      ? msg('search.live.until', { channel: x.name, time: x.nowEndLabel })
      : msg('search.live.channel', { number: x.number })),
    x => (x.airing ? msg('search.live.until', { channel: programmeLine(x), time: x.endLabel }) : programmeLine(x)),
  ),
  'hit.chip': hit(() => '', x => (x.airing ? '' : x.startsInLabel !== '' ? x.startsInLabel : x.startLabel)),
  'hit.navigable': hit(() => 'true', x => yes(x.navigable)),
};

/** The items a `repeat` over a search collection draws, or undefined for any other collection. */
export function searchCollection(over: string, c: Ctx, e: Env, limit: number): Ctx[] | undefined {
  if (!over.startsWith('search.')) return undefined;
  const cards = (list: Ctx['card'][], searchTitle?: boolean) => list.slice(0, limit).map((card, index) => (
    { ...c, card, index, searchTitle, key: card && JSON.stringify([card.kind, card.id]) }
  ));
  if (over === 'search.titles') {
    const cardsForGrid = selectEnv(e, 'search', 'title-grid-items', s => s?.titles.state === 'ready' ? s.titles.items : undefined);
    return cardsForGrid ? cards(cardsForGrid, true) : [];
  }
  const s = e.search;
  if (!s) return [];
  const hits = (list: Hit[]) => list.slice(0, limit).map((h, index) => ({ ...c, hit: h, index }));
  const programme = (p: LiveProgrammeHit): Hit => ({ kind: 'programme', programme: p });
  switch (over) {
    case 'search.libraries': return (s.controls?.searchLibraries ? [{ id: '', label: msg('search.allLibraries') }, ...(e.libraries ?? []).map(l => ({ id: l.id, label: l.name }))] : []).map((opt, index) => ({ ...c, index, opt: { ...opt, of: 'kind' as const } }));
    case 'search.kinds': return [{ id: '', label: msg('library.filter.all') }, ...(s.controls?.searchKinds ?? []).map(searchOption)].map((opt, index) => ({ ...c, index, opt: { ...opt, of: 'kind' as const } }));
    case 'search.sorts': return (s.controls?.searchSorts ?? []).map(searchOption).map((opt, index) => ({ ...c, index, opt: { ...opt, of: 'sort' as const } }));
    case 'search.directions': return (s.controls?.searchSorts?.find(x => x.id === s.controls?.sort)?.directions ?? []).map((id, index) => ({ ...c, index, opt: { of: 'sort' as const, id, label: msg(id === 'asc' ? 'library.ascending' : 'library.descending') } }));
    case 'search.leadSources':
    case 'search.afterSources':
      return (s.sources ?? []).filter(source => over === 'search.leadSources'
        ? source.placement === 'lead' && (source.state === 'loading' || source.items.length)
        : source.placement !== 'lead' && source.items.length)
        .slice(0, limit).map((searchSource, index) => ({ ...c, searchSource, index, key: searchSource.id }));
    case 'search.sourceCards': return cards(c.searchSource?.items ?? []);
    case 'search.sections': return (s.sections ?? []).slice(0, limit).map((searchSection, index) =>
      ({ ...c, searchSection, index, key: searchSection.id }));
    case 'search.sectionResults': return (c.searchSection?.results ?? []).slice(0, limit).map((searchResult, index) =>
      ({ ...c, searchResult, card: searchResult.card, index, key: resultKey(c.searchSection!.id, searchResult) }));
    case 'search.descriptive': return cards(descriptive(s));
    case 'search.ai': return cards(discovered(s));
    case 'search.onNow': return hits([
      ...channels(s).map((channel): Hit => ({ kind: 'channel', channel })),
      ...airing(s).map(programme),
    ]);
    case 'search.comingUp': return hits(upcoming(s).map(programme));
    default: return [];
  }
}
