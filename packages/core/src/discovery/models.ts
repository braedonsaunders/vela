// Projections of the wire's discovery data (home, rows, titles) into the display models of
// models.ts: labels formatted for the current locale, artwork sized for each slot.
import type * as V from '../wire';
import { isEtherNetwork } from '../adapter/ether/network-id';
import { slotSpec } from '../wire';
import type { ArtworkRef, Bootstrap, LibraryLiveItem, Row as WireRow, RowEntry, ScreenNavigationEntry, SurfaceContribution, SurfaceRow, Title, TitleDetail } from '../wire';
import type { Card, DetailModel, HeroAction, HomeModel, Person, PreviewGrant, Rating, Row, TitleGuide, TitleGuideCategory, TitleGuideItem } from '../models';
import { loudnessOf } from '../audio/sound';
import { artworkURL, type Images } from './artwork';
import { seriesOrder } from '../adapter/series';
import { clock, duration as timeLeft, minute, msg, number, percent, plural, localeContext, withLocale } from '../i18n';
import { dateText } from '../i18n/date';
import { libraryCardArtwork } from '../library-presentation';
import { pluginLevelsOf } from '../plugin-levels';
import { extraPlayback, hiddenExtra } from '../trailer-embed';
import { cardMedia, mediaCardKind, mediaFacts as mediaCardFacts, videoParents, videoRole } from '../media';

function picture(ref: ArtworkRef | undefined, width: number, height: number, images?: Images) {
  const url = ref && artworkURL(ref, width, height, images);
  if (url) return { url, fit: ref.fit === 'contain' || ref.fit === 'cover' ? ref.fit : undefined };
}

/** Ether marks a wide picture it drew the title on by its tag's first part. */
const titled = (ref: ArtworkRef | undefined) => typeof ref?.tag === 'string' && ref.tag.startsWith('widecard-');

function art(artwork: ArtworkRef[], kind: ArtworkRef['kind'], width: number, height: number, images?: Images) {
  return picture(artwork.find(item => item.kind === kind), width, height, images);
}

/** Poster, backdrop (or still), logo and accent for one set of artwork, sized from the display's art width. */
function pictures(artwork: ArtworkRef[], images: Images | undefined, artWidth: number, backdropWidth = artWidth, preferStill = false) {
  const posterWidth = Math.min(600, Math.ceil(artWidth / 6));
  const logoWidth = Math.min(800, Math.ceil(artWidth / 3));
  const landscape = (kind: ArtworkRef['kind']) => art(artwork, kind, backdropWidth, Math.ceil(backdropWidth * 9 / 16), images);
  const thumbnail = landscape('thumb');
  const poster = art(artwork, 'poster', posterWidth, Math.ceil(posterWidth * 1.5), images);
  // An episode often has only a still (a frame from it): that is its landscape art.
  const backdrop = landscape(preferStill ? 'still' : 'backdrop') ?? landscape(preferStill ? 'backdrop' : 'still') ?? thumbnail;
  return {
    thumbnail: thumbnail?.url ?? '',
    thumbnailFit: thumbnail?.fit,
    poster: poster?.url ?? '',
    posterFit: poster?.fit,
    backdrop: backdrop?.url ?? '',
    backdropFit: backdrop?.fit,
    ...(!preferStill && titled(artwork.find(item => item.kind === 'backdrop')) ? { backdropTitled: true as const } : {}),
    logo: art(artwork, 'logo', logoWidth, Math.ceil(logoWidth / 2), images)?.url ?? '',
    accent: artwork.find(a => a.color)?.color ?? '',
  };
}

let airDateFormat: { locale: string; formatter: Intl.DateTimeFormat } | undefined;

function airDateLabel(value?: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '';
  const locale = localeContext().formatLocale;
  if (airDateFormat?.locale !== locale) {
    airDateFormat = {
      locale,
      formatter: new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }),
    };
  }
  return airDateFormat.formatter.format(date);
}

const year = (value: number) => number(value, { useGrouping: false });

/** What a viewer may do with a title: the server's list, nothing for an event that is still to come (no copy to watch,
 * keep or download), undefined for the usual actions. */
export function viewerActions(title: Pick<Title, 'presentation' | 'event'>) {
  const listed = title.presentation?.viewerActions;
  return Array.isArray(listed) ? listed : title.event ? [] : undefined;
}

export function card(title: Title, receipt = '', images?: Images, artWidth = 2560, backdropWidth = artWidth): Card {
  const duration = knownPlaybackDuration(title.watch?.durationSeconds) ?? title.durationSeconds;
  const position = title.watch?.positionSeconds ?? 0;
  const durationLabel = duration ? minute(Math.round(duration / 60)) : '';
  const seasonYear = title.kind === 'season' && /^\d{4}-/.test(title.airDate ?? '') ? Number(title.airDate!.slice(0, 4)) : 0;
  const releaseYear = title.year || seasonYear;
  const yearLabel = releaseYear ? year(releaseYear) : '';
  const rating = displayRating(title.rating, title.ratingCountry);
  const media = cardMedia(title);
  const loudness = media ? undefined : loudnessOf(title.media?.loudness);
  // A plugin's video title (a concert) names its container (the artist): its byline, and a link back.
  const container = media ? undefined : videoParents(title)[0];
  const role = media ? '' : videoRole(title) || (projectedPluginContainer(title) ? title.level?.trim() : '');
  const shape = title.presentation?.cardShape;
  const actions = viewerActions(title);
  const artwork = pictures(title.artwork, images, artWidth, backdropWidth, title.kind === 'episode' && !media);
  return withContainer(withMedia(withDateDisplay({
    ...(role ? { videoRole: role } : {}),
    ...(loudness ? { loudness } : {}),
    ...(title.clientLaunch || title.media?.role === 'game' || title.level === 'game' ? { interactive: true } : {}),
    ...(title.libraryId ? { libraryId: title.libraryId } : {}),
    ...(title.event?.label ? { event: { label: title.event.label, startsAt: title.event.startsAt ?? '' } } : {}),
    ...(shape === 'poster' || shape === 'landscape' || shape === 'square' ? { cardShape: shape } : {}),
    ...(actions ? { viewerActions: actions } : {}),
    ...(media?.class === 'photo' && media.role === 'album' && title.media?.childCount !== undefined ? { itemCount: media.childCount } : {}),
    ...(title.kind === 'season' && title.episodeCount !== undefined ? { itemCount: title.episodeCount } : {}),
    id: title.id,
    kind: mediaCardKind(media, title.kind),
    name: title.name,
    summary: title.summary ?? '',
    // An event's is the day in the server's zone, kept for older apps: only `startsAt` says when it is.
    airDate: title.event ? '' : title.airDate ?? '',
    year: releaseYear,
    rating,
    durationSeconds: duration ?? 0,
    progressSeconds: position,
    played: title.watch?.played ?? false,
    favorite: title.watch?.favorite ?? false,
    watchlisted: title.watch?.watchlisted ?? false,
    ...(title.watch?.notInterested !== undefined ? { notInterested: title.watch.notInterested } : {}),
    ...(title.watch?.thumbsUp !== undefined ? { thumbsUp: title.watch.thumbsUp } : {}),
    lastViewedAt: title.watch?.lastViewedAt ?? '',
    showId: title.showId ?? '',
    showName: title.showName ?? '',
    episodeContext: [
      title.showName,
      title.seasonNumber !== undefined && title.episodeNumber !== undefined
        ? msg('detail.seasonEpisode', { season: year(title.seasonNumber), episode: year(title.episodeNumber) })
        : title.episodeNumber !== undefined ? msg('marquee.episodeNumber', { episode: year(title.episodeNumber) }) : '',
    ].filter(Boolean).join(' · '),
    contextParts: [
      ...(title.showName ? [{ label: title.showName, select: title.showId ? `${title.showId}|` : '' }] : []),
      ...(title.seasonNumber !== undefined ? [{ label: `${msg('ui.season')} ${year(title.seasonNumber)}`, select: title.showId ? `${title.seasonId || `@number:${title.seasonNumber}`}|season||${title.showId}` : '' }] : []),
      ...(title.episodeNumber !== undefined ? [{ label: msg('marquee.episodeNumber', { episode: year(title.episodeNumber) }), select: title.id ? `${title.id}|` : '' }] : []),
    ],
    seasonId: title.seasonId ?? '',
    seasonNumber: title.seasonNumber ?? 0,
    episodeNumber: title.episodeNumber ?? 0,
    genres: title.genres ?? [],
    durationLabel,
    yearLabel,
    progressLabel: duration ? percent(Math.min(1, Math.max(0, position / duration))) : '',
    seasonNumberLabel: title.seasonNumber ? number(title.seasonNumber) : '',
    episodeNumberLabel: title.episodeNumber ? number(title.episodeNumber) : '',
    facts: factsLine([title.kind === 'episode' ? airDateLabel(title.airDate) || yearLabel : yearLabel, rating, durationLabel]),
    ...artwork,
    ...(shape === 'landscape' && !artwork.poster ? {
      poster: artwork.thumbnail || artwork.backdrop,
      posterFit: artwork.thumbnail ? artwork.thumbnailFit : artwork.backdropFit,
    } : {}),
    receipt,
  }, title.dateDisplay), media, title), container);
}

/** A video child's card under its container: the container's name where a show's would stand. */
function withContainer(value: Card, parent: ReturnType<typeof videoParents>[number] | undefined): Card {
  if (!parent || value.showName) return value;
  return { ...value, episodeContext: parent.name, contextParts: [{ label: parent.name, select: `${parent.id}|${parent.role === 'item' ? '' : parent.role}` }] };
}

/** A media title's card: its role as kind, its cover shape and the facts a shelf of it shows. */
function withMedia(value: Card, media: ReturnType<typeof cardMedia>, title: Title): Card {
  if (!media) return value;
  const facts = mediaCardFacts(media, title);
  // Media covers are the poster art; landscape art falls back to it so a backdrop-less album still fills a hero.
  // The video projection's show/season/episode context does not apply: the byline replaces it.
  const artist = media.bylineTarget.startsWith('title:') ? media.bylineTarget.slice(6) : '';
  // An artist's own credit is its name: no byline under it.
  const byline = media.byline === value.name ? '' : media.byline;
  const contextParts = byline ? [{ label: byline, select: artist ? `${artist}|artist` : '' }] : [];
  return { ...value, media, shape: media.shape, facts, episodeContext: byline, contextParts,
    showId: '', showName: '', seasonId: '', seasonNumber: 0, episodeNumber: 0, seasonNumberLabel: '', episodeNumberLabel: '',
    progressLabel: media.readingFraction > 0 ? percent(media.readingFraction) : value.progressLabel,
    backdrop: value.backdrop || value.poster, backdropFit: value.backdrop ? value.backdropFit : value.posterFit,
    thumbnail: value.thumbnail || value.poster, thumbnailFit: value.thumbnail ? value.thumbnailFit : value.posterFit };
}

/** Ether may qualify a certification with its region (`gb/12A`); cards show the mark itself. */
/** The viewer's region from the locale ('en-GB' → 'GB'; a bare language has none). */
function viewerRegion(): string {
  const locale = localeContext().locale;
  return /^[a-z]{2,3}[-_](?:[a-z]{4}[-_])?([a-z]{2})\b/i.exec(locale)?.[1]?.toUpperCase() ?? '';
}

/** A certificate as the viewer reads it. One from another country than the viewer's says which
 * ("GB 15" beside "PG-13"), so mixed libraries are not a puzzle; one from the viewer's own
 * country, or of unknown origin, is the certificate alone. Plex writes the country as a prefix
 * ("gb/15"); Ether may name it in `ratingCountry`. */
export function displayRating(value: string | undefined, country?: string, region = viewerRegion()): string {
  let rating = value?.trim() ?? '';
  let from = country?.trim().toUpperCase() ?? '';
  const prefixed = /^([a-z]{2})\/(.+)$/i.exec(rating);
  if (prefixed) { from = prefixed[1]!.toUpperCase(); rating = prefixed[2]!.trim(); }
  else if (/^[a-z]{3}\//i.test(rating)) rating = rating.slice(rating.indexOf('/') + 1);
  if (!rating || !/^[A-Z]{2}$/.test(from) || from === region) return rating;
  return `${from === 'GB' ? 'UK' : from} ${rating}`;
}

/** A card's facts ("2012 · PG · 90 min"): a narrow card wraps between facts, never inside the
 * certificate or the running time, so "min" is not left alone on a line. */
export function factsLine([date, rating, length]: [string, string, string]): string {
  const whole = (part: string) => part.replace(/ /g, '\u00a0');
  return [date, whole(rating), whole(length)].filter(Boolean).join(' · ');
}

export function knownPlaybackDuration(seconds: number | undefined): number | undefined {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Reproject the time and progress of a card when its release supplies a running time. */
export function withPlaybackDuration(value: Card, seconds: number | undefined): Card {
  const duration = knownPlaybackDuration(seconds);
  if (duration === undefined || duration === value.durationSeconds) return value;
  const durationLabel = minute(Math.round(duration / 60));
  const date = value.kind === 'episode' && value.yearLabel !== value.airDate
    ? airDateLabel(value.airDate) || value.yearLabel : value.yearLabel;
  return { ...value, durationSeconds: duration, durationLabel, facts: factsLine([date, value.rating, durationLabel]),
    progressLabel: percent(Math.min(1, Math.max(0, value.progressSeconds / duration))) };
}

/** One shared library date rule for every card surface. Invalid/missing full dates fall back to year. */
export function withDateDisplay(value: Card, display: 'year' | 'date' | undefined): Card {
  if (display !== 'date') return value;
  const label = /^\d{4}-\d{2}-\d{2}$/.test(value.airDate) ? value.airDate : value.year > 0 ? year(value.year) : '';
  return { ...value, yearLabel: label, facts: factsLine([label, value.rating, value.durationLabel]) };
}

export function detailDateDisplay(value: DetailModel, display: 'year' | 'date' | undefined): DetailModel {
  if (display !== 'date') return value;
  const map = (item: Card) => withDateDisplay(item, display);
  return { ...value, title: value.title.map(map), seasons: value.seasons.map(map), episodes: value.episodes.map(map), nextUp: value.nextUp?.map(map),
    related: value.related.map(row => ({ ...row, items: row.items.map(map) })) };
}

/** A content-library live item uses ordinary static landscape card rendering, never a channel/guide card. */
export function libraryLiveCard(item: LibraryLiveItem, images?: Images, artWidth = 2560): Card {
  const art = pictures(item.artwork, images, artWidth, cardBackdropWidth(artWidth));
  const model = plainCard(item.id, 'library-live', item.title, '', art, '');
  model.posterFit = model.thumbnail ? model.thumbnailFit : model.backdrop ? model.backdropFit : model.posterFit;
  model.poster = model.thumbnail || model.backdrop || model.poster;
  model.summary = item.subtitle ?? '';
  model.contextParts = item.subtitle ? [{ label: item.subtitle, select: '' }] : [];
  model.episodeContext = item.subtitle ?? '';
  model.genres = item.tags ?? [];
  model.facts = [item.badge, item.viewers === undefined ? '' : `${number(item.viewers)} viewers`, ...(item.tags ?? []).slice(0, 1)].filter(Boolean).join(' · ');
  return model;
}

/** The widest shelf cards occupy about 40% of the display. Leave room for focus scale and
 * artwork crops without requesting a hero-sized bitmap for every card on smaller displays. */
function cardBackdropWidth(artWidth: number): number {
  return Math.min(1280, Math.ceil(artWidth / 2));
}

export function entry(item: RowEntry, images?: Images, artWidth = 2560): Card {
  const backdropWidth = cardBackdropWidth(artWidth);
  if (item.kind === 'title') {
    const model = card(item.title, item.receiptToken, images, artWidth, backdropWidth);
    const availability = (item as { availability?: unknown }).availability;
    if (availability === 'available' || availability === 'waiting') model.availability = availability;
    return model;
  }
  if (item.kind === 'channel') {
    const { id, name, rating, artwork, current } = item.channel;
    const channelArt = pictures(artwork, images, artWidth, backdropWidth);
    if (!channelArt.logo) {
      const logoWidth = Math.min(800, Math.ceil(artWidth / 3));
      channelArt.logo = picture(artwork.find(a => a.kind === 'channel'), logoWidth, Math.ceil(logoWidth / 2), images)?.url ?? '';
    }
    const model = plainCard(id, item.kind, name, rating ?? '', channelArt, item.receiptToken);
    if (current?.title) {
      model.contextParts = [{ label: current.title, select: '' }];
      model.episodeContext = current.title;
      const startMs = current.start ? Date.parse(current.start) : NaN;
      const endMs = current.end ? Date.parse(current.end) : NaN;
      const fmtTime = (ms: number) =>
        new Intl.DateTimeFormat(localeContext().formatLocale, { hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
      const span = Number.isFinite(startMs) && Number.isFinite(endMs)
        ? `${fmtTime(startMs)} – ${fmtTime(endMs)}`
        : '';
      const minsLeft = Number.isFinite(endMs) ? Math.max(0, Math.ceil((endMs - Date.now()) / 60000)) : 0;
      const left = minsLeft > 0 ? `${minute(minsLeft)} left` : '';
      model.facts = [span, left].filter(Boolean).join(' · ');
      if (current.summary) model.summary = current.summary;
    }
    return model;
  }
  if (item.kind === 'person') {
    const model = plainCard(item.person.id, 'person', item.person.name, '', pictures([], images, artWidth), item.receiptToken);
    const photo = picture(item.person.photo ?? undefined, 160, 160, images);
    model.poster = photo?.url ?? '';
    model.posterFit = photo?.fit;
    model.itemCount = item.itemCount;
    model.facts = msg(`data.collectionTitles.${plural(item.itemCount)}`, { count: number(item.itemCount) });
    return model;
  }
  const art = pictures(item.artwork, images, artWidth, backdropWidth);
  const model = plainCard(item.targetId, item.kind, item.name, '', art, item.receiptToken);
  const wordmark = typeof item.logoIsWordmark === 'boolean' ? item.logoIsWordmark : undefined;
  if (item.kind === 'collection' && (isEtherNetwork(item.targetId) || wordmark !== undefined)) {
    model.network = true;
    const logo = item.artwork.find(art => art.kind === 'logo');
    const brandColor = item.brandColor && /^#[0-9a-f]{6}$/i.test(item.brandColor) ? item.brandColor : '';
    // The widest tile draws a 167px wordmark. 640px covers 3x density
    // and a 4K TV without using the hero logo's cover-oriented sizing.
    const sizes = wordmark === undefined
      ? logo?.sizes.filter(size => size.height > 0 && size.width >= 1.5 * size.height)
      : logo?.sizes;
    const width = wordmark === false ? 256 : 640;
    model.logo = logo && sizes?.length ? artworkURL({ ...logo, sizes }, width, 1, images) ?? '' : '';
    model.networkLogoIsWordmark = model.logo ? wordmark : undefined;
    const color = logo?.color;
    model.accent = brandColor || (color && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : '');
  }
  if (item.kind === 'collection' && item.itemCount !== undefined) model.facts = msg(`data.collectionTitles.${plural(item.itemCount)}`, { count: number(item.itemCount) });
  return model;
}

/** A card for an entry that is not a title: a name and artwork, no facts. */
function plainCard(id: string, kind: string, name: string, rating: string, art: ReturnType<typeof pictures>, receipt: string): Card {
  return {
    id,
    kind,
    name,
    summary: '',
    facts: '',
    yearLabel: '',
    durationLabel: '',
    progressLabel: '',
    seasonNumberLabel: '',
    episodeNumberLabel: '',
    airDate: '',
    year: 0,
    rating,
    durationSeconds: 0,
    progressSeconds: 0,
    played: false,
    lastViewedAt: '',
    showId: '',
    showName: '',
    episodeContext: '',
    contextParts: [],
    seasonId: '',
    seasonNumber: 0,
    episodeNumber: 0,
    genres: [],
    ...art,
    receipt,
  };
}

const LAYOUTS: readonly V.RowLayout[] = ['standard', 'hero', 'wide', 'tiles', 'tracks'];
const CARDS: readonly V.RowCard[] = ['poster', 'landscape', 'square', 'round'];
const EXPERIENCES: readonly V.RowExperience[] = ['watch', 'listen', 'read', 'gallery', 'live'];
const known = <T extends string>(values: readonly T[], value: unknown): T | undefined => values.includes(value as T) ? value as T : undefined;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Older Ether servers may put a plugin contribution identifier in the display name. */
function rowLabel(name: string): string {
  if (typeof name !== 'string') return name;
  const slug = /^plugin:[a-z0-9][a-z0-9._-]*\/([\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*)$/iu.exec(name.trim())?.[1];
  if (!slug) return name;
  const label = slug.replace(/[-_]/g, ' ');
  return label.replace(/^\p{L}/u, first => first.toUpperCase());
}

/** A row as the skins read it. Presentation values Vela does not know read as a standard shelf; a
 * plugin surface's row (a stub in page order) keeps its plugin, surface and library, never its id's parts. */
export function feedRow(row: WireRow | SurfaceRow, images?: Images, artWidth = 2560, items?: Card[]): Row {
  if (isSurfaceRow(row)) {
    const library = text(row.library);
    return { id: text(row.id) ?? `surface:${row.surface}`, name: typeof row.name === 'string' ? row.name : '', purpose: 'recommendation', receipt: '', items: [], nextCursor: '',
      continuation: 'exhausted', previewOnFocus: false, presentation: '', layout: 'standard', personal: false,
      surface: row.surface, ...(text(row.plugin) ? { plugin: text(row.plugin) } : {}), ...(library ? { library } : {}) };
  }
  const name = rowLabel(row.name);
  const layout = known(LAYOUTS, row.layout) ?? 'standard';
  // A wide row is wide whatever shape its library's cards have.
  const card = layout === 'wide' ? 'landscape' : known(CARDS, row.card), role = text(row.role), library = text(row.library), experience = known(EXPERIENCES, row.experience);
  return {
    id: row.id,
    ...(typeof row.key === 'string' && row.key ? { key: row.key } : {}),
    name,
    ...(name !== row.name ? { sourceName: row.name } : {}),
    purpose: row.purpose,
    receipt: row.receiptToken,
    items: (items ?? (row.items ?? []).map(item => entry(item, images, artWidth))).map(item => libraryCardArtwork(item, card)),
    nextCursor: row.nextCursor ?? '',
    continuation: row.continuation,
    ...(row.collectionId ? { collectionId: row.collectionId } : {}),
    ...(text(row.seeAll?.href) ? { seeAll: row.seeAll } : {}),
    previewOnFocus: row.previewOnFocus ?? false,
    presentation: row.presentation === 'ranked' ? 'ranked' : '',
    layout,
    personal: row.personal === true,
    ...(card ? { card } : {}), ...(role ? { role } : {}), ...(library ? { library } : {}), ...(experience ? { experience } : {}),
  };
}

/** Whether a wire row is a plugin surface's stub. */
export const isSurfaceRow = (row: unknown): row is SurfaceRow =>
  !!row && typeof row === 'object' && (row as { kind?: unknown }).kind === 'surface' && typeof (row as { surface?: unknown }).surface === 'string';

type WireHero = NonNullable<Bootstrap['heroes']>[number];

function heroAction(hero: WireHero, rows: WireRow[]): HeroAction {
  const { title, reason } = hero;
  const rowEpisodes = rows.flatMap(row => row.items.flatMap(item => item.kind === 'title'
    && item.title.kind === 'episode' && item.title.showId === title.id && !item.title.watch?.played
    ? [{ title: item.title, row }] : []));
  const episode = title.kind === 'show'
    ? rowEpisodes.find(item => (item.title.watch?.positionSeconds ?? 0) > 0)?.title
      ?? rowEpisodes.find(item => item.row.purpose === 'nextUp')?.title
      ?? rowEpisodes[0]?.title
    : undefined;
  const action = episode ? { kind: (episode.watch?.positionSeconds ?? 0) > 0 ? 'resume' as const : 'play' as const, titleId: episode.id } : hero.action;
  const target = episode ?? title;
  // The decoration reads the playback target's own watch state. The action names no position;
  // the server resolves where to resume, so a cached Home never replays a stale position.
  const position = action.kind === 'resume' ? target.watch?.positionSeconds : undefined;
  const duration = knownPlaybackDuration(target.watch?.durationSeconds) ?? target.durationSeconds;
  const remaining = position !== undefined && duration !== undefined && duration > position && position >= 0
    ? duration - position
    : undefined;
  const episodeNumbered = target.kind === 'episode'
    && target.seasonNumber !== undefined && target.episodeNumber !== undefined;
  const actionLabel = episodeNumbered && action.kind !== 'details'
    ? msg(`hero.action.${action.kind === 'resume' ? 'resumeEpisode' : 'playEpisode'}`, {
      season: year(target.seasonNumber!),
      episode: year(target.episodeNumber!),
    })
    : msg(`hero.action.${action.kind}`);
  return {
    heroId: title.id,
    reason,
    reasonLabel: hero.label || msg(`hero.reason.${reason}`),
    action: action.kind,
    targetId: action.titleId,
    targetKind: target.kind,
    actionLabel,
    actionDetail: remaining !== undefined ? msg('hero.detail.remaining', { time: timeLeft(remaining) }) : '',
    progress: position !== undefined && duration && duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0,
  };
}

/** The viewer's avatar at a top-bar size. Only the server's own origin serves it, and an image
 * that is not there leaves the initial in its place. */
export function viewerAvatar(avatar: ArtworkRef | undefined, images?: Images): string {
  if (!avatar?.sizes?.length) return '';
  const url = artworkURL(avatar, 96, 96, images);
  if (!url) return '';
  if (!images) return url;
  try {
    return new URL(url).origin === new URL(images.origin).origin ? url : '';
  } catch { return ''; }
}

type HomeBootstrap = Bootstrap & Pick<HomeModel, 'homeMediaExcludes' | 'showHomeMedia'>;

export function homeModel(data: HomeBootstrap, images?: Images, artWidth = 2560): HomeModel {
  return assembleHome(data, images, (data.heroes ?? []).map(hero => card(hero.title, hero.receiptToken, images, artWidth)),
    data.rows.flatMap(row => isSurfaceRow(row) || row.items?.length > 0 ? [feedRow(row, images, artWidth)] : []));
}

/** Project a bounded batch of cards between input and paint tasks. The store still publishes a
 * complete home, so its progress ledger and shelf membership see one coherent layout. */
export async function homeModelInSlices(data: HomeBootstrap, images: Images | undefined, artWidth: number,
  budgetMs: number, signal: AbortSignal): Promise<HomeModel> {
  const locale = localeContext();
  const hero: Card[] = [];
  const rows: Row[] = [];
  let deadline = performance.now() + budgetMs;
  const pause = async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    deadline = performance.now() + budgetMs;
  };
  signal.throwIfAborted();
  for (const choice of data.heroes ?? []) {
    hero.push(withLocale(locale, () => card(choice.title, choice.receiptToken, images, artWidth)));
    if (performance.now() >= deadline) await pause();
  }
  for (const row of data.rows) {
    if (isSurfaceRow(row)) {
      rows.push(feedRow(row, images, artWidth));
      continue;
    }
    if (!row.items?.length) continue;
    const cards: Card[] = [];
    for (const item of row.items) {
      cards.push(withLocale(locale, () => entry(item, images, artWidth)));
      if (performance.now() >= deadline) await pause();
    }
    rows.push(feedRow(row, images, artWidth, cards));
  }
  return assembleHome(data, images, hero, rows);
}

function assembleHome(data: HomeBootstrap, images: Images | undefined, hero: Card[], rows: Row[]): HomeModel {
  // Every candidate, in rank order: Home shows the first six the viewer does not leave out.
  const heroes = data.heroes ?? [];
  const previews: PreviewGrant[] = [];
  const features = data.capabilities.features;
  const surfaces = surfaceContributions(data.surfaces);
  const titleRows = data.rows.filter((row): row is WireRow => !isSurfaceRow(row));
  return {
    viewer: data.viewer.name,
    ...(data.homeMediaExcludes && { homeMediaExcludes: data.homeMediaExcludes }),
    ...(data.showHomeMedia !== undefined && { showHomeMedia: data.showHomeMedia }),
    viewerAvatar: viewerAvatar(data.viewer.avatar, images),
    defaultSkinId: data.defaultSkinId,
    skins: data.capabilities.skins.map(s => s.id),
    hero,
    heroActions: heroes.map(choice => heroAction(choice, titleRows)),
    heroPreviewIds: heroes.filter(hero => hero.previewOnFocus === true).map(hero => hero.title.id),
    previews,
    // A row with nothing in it (no shows to continue, say) is a heading over an empty shelf: left out.
    // A plugin's Home-row surface keeps its place, drawn by the Home-row host from its document.
    // A plugin's surface row keeps its place in page order; its host draws it (or nothing).
    rows,
    nextCursor: data.nextCursor ?? '',
    liveAvailable: features.liveTV.available,
    libraryLiveAvailable: features.libraryLive?.available ?? false,
    aiAvailable: features.aiSearch.available,
    descriptiveAvailable: features.descriptiveSearch.available,
    trailerPreviewAvailable: features.trailerPreview?.available ?? false,
    screens: screenNavigation(data.navigation),
    surfaces,
    pluginLevels: pluginLevelsOf(features),
  };
}

/** Bootstrap navigation's plugin screens, once each, in the server's order. An entry without a
 * document (an Ether before plugin screens) or of an unknown kind is skipped: hard cut. */
export function screenNavigation(navigation: Bootstrap['navigation']): HomeModel['screens'] {
  const seen = new Set<string>();
  return (Array.isArray(navigation) ? navigation : []).flatMap(entry => {
    if (entry?.kind !== 'screen' || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)) return [];
    const document = (entry as Partial<ScreenNavigationEntry>).document;
    if (!document || typeof document.href !== 'string' || !document.href || typeof document.renderer !== 'number') return [];
    seen.add(entry.id);
    const page = typeof (entry as Partial<ScreenNavigationEntry>).page === 'string' && (entry as ScreenNavigationEntry).page ? (entry as ScreenNavigationEntry).page : 'index';
    return [{ id: entry.id, title: typeof entry.title === 'string' && entry.title ? entry.title : entry.id, icon: typeof entry.icon === 'string' ? entry.icon : '',
      page, ...(text(entry.library) ? { library: text(entry.library) } : {}), document: { href: document.href, renderer: document.renderer } }];
  });
}

const PRESENTATIONS = new Set(['playerOverlay', 'toast', 'homeRow', 'titlePanel', 'slot']);
const ANCHORS = new Set(['topLeft', 'topRight', 'bottom']);

/** Bootstrap's surfaces, each once, in Ether's order (it has capped and ordered them). One that is
 * unreadable, or a player overlay without an anchor or a switch, is left out. */
export function surfaceContributions(surfaces: Bootstrap['surfaces']): SurfaceContribution[] {
  const seen = new Set<string>();
  return (Array.isArray(surfaces) ? surfaces : []).flatMap(surface => {
    if (!surface || typeof surface.id !== 'string' || !surface.id || seen.has(surface.id) || !PRESENTATIONS.has(surface.presentation)) return [];
    if (!surface.document || typeof surface.document.href !== 'string' || !surface.document.href || typeof surface.document.renderer !== 'number') return [];
    if (surface.presentation === 'playerOverlay' && (!ANCHORS.has(surface.anchor ?? '') || !surface.setting || typeof surface.setting.id !== 'string')) return [];
    // A slot surface (renderer 20) fills a published slot this client knows; a player-overlay slot needs its switch too.
    if (surface.presentation === 'slot' && (!slotSpec(String(surface.slot ?? '')) || (String(surface.slot).startsWith('player.overlay.') && (!surface.setting || typeof surface.setting.id !== 'string')))) return [];
    seen.add(surface.id);
    // A player-overlay slot stands at the anchor its id names, as a playerOverlay does.
    const slotAnchor = surface.presentation === 'slot' ? /^player\.overlay\.(topLeft|topRight|bottom)$/.exec(String(surface.slot))?.[1] : undefined;
    return [slotAnchor ? { ...surface, anchor: slotAnchor as SurfaceContribution['anchor'] } : surface];
  });
}

/** A title's technical summary stays compact; individual tracks belong in the player menus. */
function mediaFacts(data: TitleDetail): string[] {
  const summary = data.mediaSummary;
  if (!summary) return [];
  const facts: string[] = [];
  const area = (v: { width?: number; height?: number }) => (v.width ?? 0) * (v.height ?? 0);
  const sized = summary.video.filter(v => (v.width ?? 0) > 0 && (v.height ?? 0) > 0);
  const video = sized.sort((a, b) => area(b) - area(a))[0] ?? summary.video[0];
  const width = video?.width ?? 0, height = video?.height ?? 0;
  // Cinema crops keep the encoded width's resolution class (3840 × 1600 is still 4K).
  const resolution = width >= 7680 || height >= 4320 ? '8K'
    : width >= 3840 || height >= 2160 ? '4K'
    : width >= 2560 || height >= 1440 ? '1440p'
    : width >= 1920 || height >= 1080 ? '1080p'
    : width >= 1280 || height >= 720 ? '720p' : height > 0 ? `${year(height)}p` : '';
  const transfer = video?.colorTransfer?.toLowerCase().replace(/[^a-z0-9+]/g, '');
  const range = video?.dolbyVisionProfile !== undefined || transfer === 'dolbyvision' ? 'Dolby Vision'
    : transfer === 'hdr10+' || transfer === 'hdr10plus' ? 'HDR10+'
    : transfer === 'smpte2084' || transfer === 'pq' || transfer === 'hdr10' ? 'HDR10'
    : transfer === 'aribstdb67' || transfer === 'hlg' ? 'HLG' : '';
  const picture = [resolution, range].filter(Boolean).join(' · ');
  if (picture) facts.push(picture);

  const audio = summary.audio.find(track => track.default) ?? summary.audio.find(track => track.codec || track.channels);
  if (audio) {
    const codec = audio.codec ? AUDIO_FORMATS[audio.codec.toLowerCase().replace(/[^a-z0-9]/g, '')] ?? audio.codec.toUpperCase() : '';
    const channels = audio.channels ? ({ 1: '1.0', 2: '2.0', 6: '5.1', 8: '7.1' } as Record<number, string>)[audio.channels]
      ?? msg(`data.audioChannels.${plural(audio.channels)}`, { count: number(audio.channels) }) : '';
    const sound = [codec, channels].filter(Boolean).join(' · ');
    if (sound) facts.push(sound);
  }

  // Older Ether summaries have no subtitle count: never infer zero from a missing field.
  const subtitles = summary.subtitleCount;
  const knownSubtitles = subtitles !== undefined && Number.isInteger(subtitles) && subtitles >= 0;
  if (summary.audio.length > 1 || (knownSubtitles && subtitles > 0)) {
    const counts = [
      summary.audio.length ? msg(`data.audioTracks.${plural(summary.audio.length)}`, { count: number(summary.audio.length) }) : '',
      knownSubtitles ? msg(`data.subtitleTracks.${plural(subtitles)}`, { count: number(subtitles) }) : '',
    ].filter(Boolean).join(' · ');
    if (counts) facts.push(counts);
  }
  return facts;
}

const AUDIO_FORMATS: Record<string, string> = {
  aac: 'AAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', truehd: 'TrueHD',
  dca: 'DTS', dts: 'DTS', dtshd: 'DTS-HD', dtshdma: 'DTS-HD MA',
  flac: 'FLAC', alac: 'ALAC', opus: 'Opus', mp3: 'MP3', pcm: 'PCM',
};

const RATING_LABELS: Record<string, string> = {
  tomatoes: 'ratings.tomatoes',
  popcorn: 'ratings.popcorn',
  imdb: 'ratings.imdb',
  metacritic: 'ratings.metacritic',
  tmdb: 'ratings.tmdb',
  letterboxd: 'ratings.letterboxd',
  trakt: 'ratings.trakt',
};

const RATING_ORDER: Record<string, number> = {
  'rt-critics': 0,
  tomatoes: 0,
  'rt-audience': 1,
  popcorn: 1,
  imdb: 2,
  metacritic: 3,
  letterboxd: 4,
  tmdb: 5,
  trakt: 6,
};

/** The scale each source is read on, whatever scale the server sent it in (MDBList sends TMDB out of 100). */
const DISPLAY_SCALE: Record<string, number> = { imdb: 10, tmdb: 10, letterboxd: 5 };

function ratings(title: Title): Rating[] {
  const valid = (title.ratings ?? []).filter(r =>
    Number.isFinite(r.value) && Number.isFinite(r.scale) && r.scale > 0 && r.value >= 0 && r.value <= r.scale);
  const mapped = valid.map((r, index) => {
    const percentage = r.source === 'tomatoes' || r.source === 'popcorn' || r.source === 'rt-critics' || r.source === 'rt-audience' || r.source === 'trakt';
    const displayScale = DISPLAY_SCALE[r.source];
    let source: string = r.source;
    if (r.source === 'tomatoes' && r.kind === 'critic') source = 'rt-critics';
    if (r.source === 'popcorn' && r.kind === 'audience') source = 'rt-audience';
    let value: string;
    if (percentage) value = percent(r.value / r.scale);
    else if (displayScale) value = number(r.value / r.scale * displayScale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    else value = number(r.value, { maximumFractionDigits: r.source === 'metacritic' ? 0 : 20 });
    const labelKey = RATING_LABELS[r.source]
      ?? (source === 'rt-critics' ? 'ratings.tomatoes' : source === 'rt-audience' ? 'ratings.popcorn' : undefined);
    const label = labelKey ? msg(labelKey) : r.source;
    return { item: { source, label, value, score: r.value / r.scale * 100, state: r.state ?? '' }, index };
  });
  const nonTmdb = mapped.filter(entry => entry.item.source !== 'tmdb').length;
  const visible = nonTmdb >= 2 ? mapped.filter(entry => entry.item.source !== 'tmdb') : mapped;
  return visible
    .sort((a, b) => (RATING_ORDER[a.item.source] ?? 7) - (RATING_ORDER[b.item.source] ?? 7) || a.index - b.index)
    .map(entry => entry.item);
}

/** Ether's theme music grant, only for series titles on Ether's own origin. */
function themeMusic(data: TitleDetail, images: Images | undefined, available: boolean): { url: string; expiresAt: number } {
  const none = { url: '', expiresAt: 0 };
  const grant = data.title.themeMusic;
  if (!available || !images || images.sized || !grant) return none;
  if (!['show', 'season', 'episode'].includes(data.title.kind)) return none;
  try {
    const url = new URL(grant.url, `${images.origin}/`);
    const expires = Date.parse(grant.expiresAt);
    const plain = !url.username && !url.password && !url.search && !url.hash;
    const path = /^\/vela\/v0\/themes\/[a-f0-9]{64}\/theme\.m4a$/.test(url.pathname);
    if (url.origin === images.origin && plain && path && Number.isFinite(expires) && expires > 0) {
      return { url: url.href, expiresAt: expires };
    }
  } catch {
    // An invalid optional theme grant is unavailable.
  }
  return none;
}

export function pluginVideoItem(title: Title): Title {
  if (title.media && title.media.class !== 'video') return title;
  return {
    ...title, kind: title.kind === 'episode' ? 'movie' : title.kind, showId: undefined, showName: undefined,
    seasonId: undefined, seasonNumber: undefined, episodeNumber: undefined, episodeCount: undefined,
  };
}

const SERIES_LEVELS = new Set(['show', 'series', 'season', 'episode']);

function seriesChild(title: Title): boolean {
  if (title.media && title.media.class !== 'video') return false;
  const level = title.level?.trim().toLowerCase();
  const role = videoRole(title).toLowerCase();
  if (level === 'season' || level === 'episode' || role === 'season' || role === 'episode') return true;
  // Plugin leaves can carry legacy episode numbers even when they represent games or concerts.
  if (role || (level && level !== 'item')) return false;
  return title.kind === 'season' || title.kind === 'episode';
}

/** A plugin's video hierarchy can arrive in Ether's legacy TV-shaped fields. */
function projectedPluginContainer(title: Title, detail?: TitleDetail): boolean {
  if ((title.kind !== 'show' && title.kind !== 'season') || (title.media && title.media.class !== 'video')) return false;
  const level = title.level?.trim().toLowerCase() ?? '';
  const role = videoRole(title).toLowerCase();
  return Boolean((level && level !== 'item') || role) && !SERIES_LEVELS.has(level) && !SERIES_LEVELS.has(role)
    && !detail?.seasons?.some(seriesChild) && !detail?.episodes?.some(seriesChild);
}

/** Keep child collections out of every series binding, including pending sections. */
export function withPluginChildren(detail: DetailModel, rows: Row[], videoContainer: boolean): DetailModel {
  return {
    ...detail, related: rows, seasons: [], episodes: [],
    ...(videoContainer ? { pluginContainer: true, nextUp: undefined } : {}),
    pending: detail.pending.filter(part => part !== 'seasons' && part !== 'episodes'),
  };
}

function guideText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const start = value.search(/\S/u);
  if (start === -1) return '';
  let end = start;
  for (let count = 0; count < max && end < value.length; count++) {
    end += value.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return value.slice(start, end).trimEnd();
}

/** Plugin detail sections as the title page shows them, bounded by Ether's wire limits. */
export function titleGuides(details: V.TitleDetail['titleDetails']): TitleGuide[] {
  if (!Array.isArray(details)) return [];
  const out: TitleGuide[] = [];
  for (const detail of details.slice(0, 3)) {
    const key = guideText(detail?.key, 120);
    const title = guideText(detail?.title, 120);
    if (!key || !title || !Array.isArray(detail.categories)) continue;
    const categories: TitleGuideCategory[] = [];
    let remaining = 200;
    for (const category of detail.categories.slice(0, 12)) {
      const name = guideText(category?.name, 120);
      if (!name) continue;
      const items: TitleGuideItem[] = [];
      if (remaining > 0 && Array.isArray(category.items)) {
        for (const item of category.items.slice(0, 200)) {
          const text = guideText(item?.text, 1200);
          if (!text) continue;
          items.push({ text, spoiler: item?.spoiler === true });
          if (--remaining === 0) break;
        }
      }
      categories.push({ key: guideText(category.key, 120) || name, name,
        severity: guideText(category.severity, 64), items });
    }
    if (!categories.length) continue;
    out.push({ key, title, summary: guideText(detail.summary, 1200),
      source: guideText(detail.source, 120), updatedAt: guideText(detail.updatedAt, 64), categories });
  }
  return out;
}

function crewPriority(role = ''): number {
  switch (role.trim().toLowerCase()) {
    case 'director':
    case 'directing':
      return 0;
    case 'writer':
    case 'writing':
    case 'screenplay':
    case 'teleplay':
    case 'story':
      return 1;
    default:
      return 2;
  }
}

export function detailModel(
  data: TitleDetail,
  images?: Images,
  artWidth = 2560,
  extraPlaybackFeature = false,
  themeAvailable = false,
  personFilmography = false,
  /** This device embeds trailers and the server allows it (trailerEmbedAllowed). */
  trailerEmbed = false,
): DetailModel {
  const related = Array.isArray(data.related) ? data.related : undefined;
  const person = (value: { id?: string; name: string; role?: string; artwork?: ArtworkRef }): Person => {
    let portrait = '';
    if (value.artwork) {
      try {
        portrait = artworkURL(value.artwork, 160, 160, images) ?? '';
      } catch {
        // Malformed optional artwork is unavailable.
      }
    }
    return { ...(value.id ? { id: value.id } : {}), ...(value.id && personFilmography ? { canOpen: true } : {}), name: value.name, role: value.role ?? '', portrait };
  };
  const credit = (c: { name: string; role?: string }) => (c.role ? `${c.name} (${c.role})` : c.name);
  const theme = themeMusic(data, images, themeAvailable);
  const extras = data.extras.map(e => ({ extra: e, playback: extraPlayback(e, { embeds: trailerEmbed, extraPlayback: extraPlaybackFeature }) }))
    .filter(({ extra, playback }) => !hiddenExtra(extra, playback));
  // Watch trailer: a trailer that plays here (embedded or on the server), else the server's first one.
  const trailers = extras.filter(({ extra }) => extra.kind === 'trailer');
  const trailer = trailers.find(({ playback }) => playback.kind !== 'none') ?? trailers.find(({ extra }) => extra.availability !== 'unavailable') ?? trailers[0];
  const position = data.title.watch?.positionSeconds ?? 0;
  const pluginContainer = projectedPluginContainer(data.title, data);
  // Ether supplies seasonNumber without seasonId. Resolve the relationship while the wire's
  // optional number is still distinguishable from the display model's default zero.
  const seasons = pluginContainer ? [] : data.title.kind === 'show' && (!data.title.media || data.title.media.class === 'video')
    ? seriesOrder(data.seasons ?? []) : data.seasons ?? [];
  const rowBackdropWidth = cardBackdropWidth(artWidth);
  const episodeCard = (episode: Title): Card => {
    const exact = seasons.find(season => season.id === episode.seasonId);
    const numbered = episode.seasonNumber === undefined ? [] : seasons.filter(season => season.seasonNumber === episode.seasonNumber);
    const parent = exact ?? (numbered.length === 1 ? numbered[0] : undefined);
    const seasonId = episode.seasonId || parent?.id || (data.title.kind === 'season' ? data.title.id : undefined);
    return card({ ...episode, seasonId }, '', images, artWidth, rowBackdropWidth);
  };
  const titleCard = card(pluginContainer ? pluginVideoItem(data.title) : data.title, '', images, artWidth);
  const declaredFacts = data.title.presentation?.detailFacts;
  const facts = Array.isArray(declaredFacts) ? declaredFacts
    .filter(fact => typeof fact?.label === 'string' && fact.label.trim() && typeof fact.value === 'string' && fact.value.trim())
    .map(fact => msg('detail.labelledFact', { label: fact.label, value: fact.value })) : [];
  // Title pages use the background; shelves and episode rows keep their landscape still.
  const backdrop = art(data.title.artwork, 'backdrop', artWidth, Math.ceil(artWidth * 9 / 16), images);
  const posterColor = data.title.artwork.find(item => item.kind === 'poster' && item.color)?.color;
  const resume = data.title.clientLaunch?.resume;
  const savedAt = typeof resume?.savedAt === 'string' ? Date.parse(resume.savedAt) : NaN;
  let clientResume: DetailModel['clientResume'];
  if (resume && Number.isFinite(savedAt)) {
    const { formatLocale, timeZone } = localeContext();
    const date = dateText(formatLocale, { dateStyle: 'medium', timeStyle: 'short', timeZone }, savedAt, 'minute');
    const device = typeof resume.deviceName === 'string' ? Array.from(resume.deviceName).slice(0, 80).join('').trim() : '';
    let thumbnail = '';
    try {
      if (resume.thumbnail?.kind === 'resume') thumbnail = artworkURL(resume.thumbnail, 256, 144, images) ?? '';
    } catch { /* A malformed optional thumbnail cannot hide the checkpoint. */ }
    clientResume = {
      label: device ? msg('detail.clientResumeDevice', { date, device }) : msg('detail.clientResumeSaved', { date }),
      thumbnail,
    };
  }
  const model: DetailModel = {
    title: [backdrop ? { ...titleCard, backdrop: backdrop.url, backdropFit: backdrop.fit } : titleCard],
    ...(data.title.disc ? { disc: data.title.disc } : {}),
    ...(posterColor ? { posterColor } : {}),
    ratings: ratings(data.title),
    trailerId: trailer?.extra.id ?? '',
    trailerReady: !!trailer && (trailer.playback.kind === 'embed' || (extraPlaybackFeature && trailer.extra.availability !== 'unavailable')),
    themeMusicUrl: theme.url,
    themeMusicExpiresAt: theme.expiresAt,
    related: related?.filter(row => row.items?.length > 0).map(row => feedRow(row, images, artWidth)) ?? [],
    ...(related ? { relatedFromTitle: true } : {}),
    ...(data.pending?.includes('related') ? { relatedPending: true } : {}),
    mediaFacts: [...facts, ...mediaFacts(data)],
    titleGuides: titleGuides(data.titleDetails),
    resumePosition: clock(position),
    crew: (data.crew ?? []).map(credit),
    crewPeople: [...(data.crew ?? [])].sort((a, b) => crewPriority(a.role) - crewPriority(b.role)).map(person),
    canPlay: data.canPlay ?? false,
    ...(clientResume ? { clientResume } : {}),
    resumeSeconds: position,
    seasons: seasons.map(t => {
      const season = card(t, '', images, artWidth, rowBackdropWidth);
      if (season.kind !== 'season' || season.poster) return season;
      return { ...season, poster: titleCard.poster, posterFit: titleCard.posterFit };
    }),
    nextUp: pluginContainer || data.nextUp === undefined ? undefined : data.nextUp ? [episodeCard(data.nextUp)] : [],
    episodes: pluginContainer ? [] : (data.episodes ?? []).map(episodeCard),
    extras: extras.map(({ extra, playback }) => ({
      id: extra.id,
      name: extra.name,
      kind: extra.kind,
      ready: playback.kind !== 'none',
      ...(playback.kind === 'embed' ? { embed: { ...playback.embed, fallback: playback.fallback } } : {}),
    })),
    cast: data.cast.map(credit),
    castPeople: data.cast.map(person),
    pending: data.pending ?? [],
    ...(titleCard.media && data.chapters?.length ? { chapters: data.chapters } : {}),
  };
  if (!pluginContainer) return model;
  // Ether sends a show's direct children in seasons and a season's direct
  // children in episodes. Level-aware paging can replace this preview later.
  const primary = data.title.kind === 'show' ? data.seasons : data.episodes;
  const fallback = data.title.kind === 'show' ? data.episodes : data.seasons;
  const children = primary?.length ? primary : fallback ?? [];
  return withPluginChildren(model, children.length ? [feedRow({
    id: `${data.title.id}:items`, library: data.title.libraryId, name: msg('media.ui.titles'),
    purpose: 'recommendation', continuation: 'exhausted', receiptToken: '',
    items: children.map(title => ({ id: title.id, kind: 'title', title: pluginVideoItem(title), receiptToken: '' })),
  }, images, artWidth)] : [], true);
}
