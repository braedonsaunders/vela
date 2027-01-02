// Guide grid geometry in points. Zoom fits the selected duration between the channel rail and
// the right edge of the timeline. Phones keep one scale.
import { keepGuideRows, type GuideChannel, type GuideProgramme, type GuideScale } from '@vela/core';
import { fittingLines } from '../../vertical-fit';

export type Zoom = 0 | 1 | 2;

export const RULER = 44;

/** A short landscape phone viewport leaves the guide more room with details beside it. */
export function isLandscapePhone(width: number, height: number, largeDevice = false): boolean {
  return !largeDevice && width > height && width <= 1000 && height > 0 && height < 500;
}

export const GUIDE_TIME_RESERVE = 120;

const ZOOM_MINUTES = [270, 180, 120] as const;

export function minuteWidth(small: boolean, zoom: Zoom, timelineWidth: number): number {
  if (small) return 4;
  return (timelineWidth > 0 ? timelineWidth : 1080) / ZOOM_MINUTES[zoom];
}

export function rowHeight(small: boolean, tv = false, phone = false): number {
  return tv ? 96 : phone ? 58 : small ? 68 : 72;
}

export function railWidth(small: boolean, tv = false): number {
  return tv ? 320 : small ? 84 : 288;
}

/** The page gutter: 16 on phones, else 4% of the width, at least 28. */
export function gutter(small: boolean, width: number): number {
  return small ? 16 : Math.max(28, width * 0.04);
}

/** The largest visible time span at a zoom, before a surface reports its measured width. */
export function guideVisibleMinutes(zoom: Zoom, width = 640): number {
  return width < 640 ? Math.max(30, (width - railWidth(true)) / minuteWidth(true, zoom, width)) : ZOOM_MINUTES[zoom];
}

export type GuideDrive = 'rest' | 'up' | 'down' | 'left' | 'right';

/** Only channels near the viewport are drawn; reads lead movement by a full queued round trip. */
export function guideReadRows(first: number, count: number, visible: number, speed: number, latency: number, drive?: GuideDrive) {
  if (drive) {
    // A remote hold starts moving before a request can complete. Keep a runway
    // while at rest, then spend the same bounded batch in the direction of motion.
    const anchor = Math.floor(first / 10) * 10;
    const time = drive === 'left' || drive === 'right';
    const behind = time ? 4 : drive === 'up' ? 70 : drive === 'rest' ? 20 : 12;
    const ahead = time ? 4 : drive === 'up' ? 12 : drive === 'rest' ? 64 : 72;
    return {
      start: Math.max(0, anchor - behind),
      end: Math.min(count, anchor + visible + ahead + 9),
    };
  }
  const lead = Math.min(Math.max(12, 79 - visible), Math.max(12, Math.ceil(Math.abs(speed) * (2 * latency + 200) / 1000)));
  const anchor = (speed < 0 ? Math.ceil(first / 10) : Math.floor(first / 10)) * 10;
  return {
    start: Math.max(0, anchor - (speed < 0 ? lead : 12)),
    end: Math.min(count, anchor + visible + (speed > 0 ? lead : 12) + 9),
  };
}

/** The minute to show at the panel's left edge so `minute` sits a third of the way across. */
export function leftFor(minute: number, visibleMinutes: number, dayMinutes: number): number {
  return Math.max(0, Math.min(dayMinutes - visibleMinutes, minute - visibleMinutes / 3));
}

/** Where an opening grid stands: as it is while `minute` shows, else around it. */
export function openingLeft(left: number, minute: number, visible: number, total: number): number {
  return minute >= left && minute < left + visible ? left : leftFor(minute, visible, total);
}

/** Open with at least the previous half-hour of listings in view. */
export function liveGuideLeft(now: number): number {
  return Math.max(0, Math.floor((now - 30) / 30) * 30);
}

/** Keep the same clock time at the left edge when the origin or scale changes. */
export function rebasedGuideLeft(left: number, added: number, visible: number, total: number): number {
  return Math.max(0, Math.min(total - visible, left + added));
}

/** Keep a row above the opening channel when there is room and fill the viewport at the end. */
export function openingGuideTop(index: number, row: number, count: number, viewport: number): number {
  return Math.max(0, Math.min((index - 1) * row, count * row - viewport));
}

/** Quantize painting to half-hours without moving the scroll position. */
export function guideColumn(offset: number, scale: number): number {
  'worklet';
  return Math.max(0, Math.floor(offset / scale / 30));
}

/** Layout events can describe the previous canvas while Fabric mounts a new one. */
export function guideScrollLayoutReady(content: number, expected: number, viewport: number): boolean {
  return viewport > 0 && content > 0 && Math.abs(content - expected) <= 1;
}

export function guideScrollCommandReady(
  command: { serial: number; animated: boolean } | null,
  pendingSerial: number | undefined,
  paintedSerial: number,
  hasRows: boolean,
): boolean {
  return !!command && command.serial === pendingSerial &&
    (command.animated || !hasRows || command.serial === paintedSerial);
}

export interface GuidePaintWindow {
  from: number;
  to: number;
  previous?: { from: number; to: number };
}

/** An instant native jump draws both bounded windows while the old offset is still visible. */
export function guidePaints(window: GuidePaintWindow, start: number, end: number): boolean {
  const previous = window.previous;
  return end > window.from && start < window.to ||
    !!previous && end > previous.from && start < previous.to;
}

/** Keep the focused host in time order, even when a listing response omits it. */
export function guideRowProgrammes(programmes: readonly GuideProgramme[], window: GuidePaintWindow,
  selected: string, destination?: string, focused?: GuideProgramme): GuideProgramme[] {
  const painted = programmes.filter(p => p.id === selected || p.id === destination ||
    p.id === focused?.id || guidePaints(window, p.at, p.at + p.span));
  return retainFocusedCell(painted, focused, programme => programme.id);
}

export interface GuideGap { at: number; span: number }

export function guideRowGaps(gap?: GuideGap, focused?: GuideGap): GuideGap[] {
  return retainFocusedCell(gap ? [gap] : [], focused, gap => gap.at);
}

function retainFocusedCell<T extends { at: number }>(cells: T[], focused: T | undefined, key: (cell: T) => string | number): T[] {
  if (focused && !cells.some(cell => key(cell) === key(focused))) {
    // Keep the existing host in place until another cell takes focus.
    const next = cells.findIndex(cell => cell.at > focused.at);
    cells.splice(next < 0 ? cells.length : next, 0, focused);
  }
  return cells;
}

/** The mounted time window follows the landing or the current viewport across a timeline rebase. */
export function guideColumnMinute(column: number, openingMinute: number, originShift: number): number {
  const minute = column < 0 ? openingMinute : column * 30 + originShift;
  return guideColumn(minute, 1) * 30;
}

/** Reveal a chip with the smallest scroll that fits it inside the strip. */
export function dayChipOffset(start: number, size: number, offset: number, width: number, content: number): number {
  const nearest = size >= width ? start : Math.min(start, Math.max(offset, start + size - width));
  return Math.max(0, Math.min(content - width, nearest));
}

/** The programme under `minute` in a row, else the next one, else the last. */
export function programmeAt(channel: GuideChannel, minute: number): GuideProgramme | undefined {
  const list = channel.programmes;
  return list.find(p => p.at + p.span > minute) ?? list[list.length - 1];
}

export type ChannelFilter = 'all' | 'favourites' | 'listed' | `group:${string}`;

/** Wide TV guides need a search entry button, while regular desktop guides show the field directly. */
export function wideGuideSearchControls(wideTvToolbar: boolean, searchVisible: boolean) {
  return wideTvToolbar
    ? { toggle: true, toolbarField: false, expandedField: searchVisible }
    : { toggle: false, toolbarField: true, expandedField: false };
}

/** The rows for a remembered filter and tab, falling back to All channels when none match
 * (no favourites left, or a named Guide that is gone), so the guide never opens empty. The
 * stored choice itself is left alone. */
/** The channels a filter keeps. The whole lineup comes back as it is; a group or a named Guide is
 * picked once per lineup, and only "with listings" reads what each answer brings. */
export function keptGuideRows(channels: GuideChannel[], filter: ChannelFilter, tab: string): GuideChannel[] {
  if (filter === 'all' && !tab) return channels;
  const keep = (channel: GuideChannel) => keeps(channel, filter, tab);
  return filter === 'listed' ? channels.filter(keep) : keepGuideRows(channels, `${filter}|${tab}`, keep);
}

export function visibleGuideRows(channels: GuideChannel[], filter: ChannelFilter, tab: string): GuideChannel[] {
  const kept = keptGuideRows(channels, filter, tab);
  return kept.length ? kept : channels;
}

export function keeps(channel: GuideChannel, filter: ChannelFilter, tab: string): boolean {
  if (tab && !channel.guideIds.includes(tab)) return false;
  if (filter === 'favourites') return channel.favorite;
  if (filter === 'listed') return !channel.listingsLoaded || channel.listed;
  if (filter.startsWith('group:')) return channel.group === filter.slice(6);
  return true;
}

type ChannelSearchable = Pick<GuideChannel, 'name' | 'number' | 'group' | 'guideIds' | 'now' | 'next' | 'nextLabel' | 'nowEpisode' | 'nowGenre' | 'programmes'>;

export interface GuideChannelSearchIndex {
  channels: GuideChannel[];
  searchable: readonly string[];
}

function searchText(parts: readonly (string | undefined)[]): string {
  return parts.filter(Boolean).join(' ').toLowerCase();
}

function channelSearchParts(channel: ChannelSearchable, guideNames?: ReadonlyMap<string, string>) {
  const identity = [channel.name, channel.number, channel.group];
  const programming = [channel.now, channel.next, channel.nextLabel, channel.nowEpisode, channel.nowGenre];
  if (guideNames) for (const id of channel.guideIds) {
    const label = guideNames.get(id);
    if (label) identity.push(label);
  }
  for (const programme of channel.programmes) {
    if (programme.guideGap) continue;
    programming.push(programme.name, programme.episode, programme.genre);
  }
  return { identity: searchText(identity), programming: searchText(programming) };
}

function textMatches(haystack: string, tokens: readonly string[]): boolean {
  return tokens.every(token => haystack.includes(token));
}

/** Matches channel identity and high-signal programme information. */
export function matchesChannelSearch(channel: ChannelSearchable, query: string, guideNames?: ReadonlyMap<string, string>): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const parts = channelSearchParts(channel, guideNames);
  return textMatches(`${parts.identity} ${parts.programming}`, tokens);
}

/** Build once for a lineup and Guide list; per-keystroke filtering only scans normalized strings. */
export function indexGuideChannelSearch(channels: GuideChannel[], guides?: readonly { id: string; name: string }[]): GuideChannelSearchIndex {
  const guideNames = guides?.length ? new Map(guides.map(guide => [guide.id, guide.name])) : undefined;
  const indexed = channels.map(channel => channelSearchParts(channel, guideNames));
  return { channels, searchable: indexed.map(item => `${item.identity} ${item.programming}`) };
}

/** Filters channels by all searchable metadata and loaded guide programmes, keeping identity when idle. */
export function filterGuideChannels(
  channels: GuideChannel[],
  query: string,
  guides?: readonly { id: string; name: string }[],
): GuideChannel[] {
  if (!query.trim()) return channels;
  return searchGuideChannelIndex(indexGuideChannelSearch(channels, guides), query);
}

export function searchGuideChannelIndex(index: GuideChannelSearchIndex, query: string): GuideChannel[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return index.channels;
  return index.channels.filter((_, i) => textMatches(index.searchable[i]!, tokens));
}

/** A channel's two-letter monogram, for a channel without a logo. */
export function monogram(name: string): string {
  return name.slice(0, 2).toUpperCase();
}

export const cellId = (programmeId: string, channelId: string) => `guide-programme-${encodeURIComponent(channelId)}|${encodeURIComponent(programmeId)}`;
export const railId = (channelId: string) => `guide-rail-${channelId}`;

/** A floating shell must clear navigation on every guide mode, including the grid. */
export function guideTop(flowHeader: boolean, small: boolean, insetTop: number): number {
  return flowHeader ? 0 : (small ? 108 : 68) + insetTop;
}

const STACKED_COPY = 120;

/** Cinematic's band uses the available route area, leaving controls and rows below it.
 * Portrait phones stack the picture above compact copy; short landscape uses two columns. */
export function guideBand(width: number, height: number, top: number, side: number) {
  const available = Math.max(0, height - top);
  const stacked = width < 640 && height > width;
  const bandHeight = Math.round(available * (stacked ? 0.46 : 0.38));
  const gap = stacked ? 8 : 16;
  // A stacked band keeps room under the picture for its copy (the live line, title, Start over and
  // episode line, about 112px): on a short phone (375x667) 88px let the picture cover the live line.
  const pictureHeight = Math.max(0, Math.min(
    stacked ? bandHeight - STACKED_COPY : bandHeight - gap * 2,
    (width - side * 2) * (stacked ? 1 : 0.46) * 9 / 16,
  ));
  return { height: bandHeight, pictureHeight, stacked, gap };
}

export const GUIDE_COPY_GAP = 10;
const GUIDE_COPY_TOP_RATIO = 0.08;

export function guideCopyTop(height: number): number {
  return Math.min(40, height * GUIDE_COPY_TOP_RATIO);
}

/** Let wrapped controls borrow space from the grid once the synopsis has no rows left. */
export function guideHeaderHeight(preferred: number, required: number, bottom: number): number {
  const content = required + bottom;
  return Math.max(preferred, Math.ceil(Math.min(content + 40, content / (1 - GUIDE_COPY_TOP_RATIO))));
}

/** Reserve the complete heading and action groups before allocating synopsis rows. */
export function guideDescriptionLines(height: number, heading: number, actions: number, lineHeight: number): number {
  const textPadding = 4;
  return fittingLines(height - heading - actions - 2 * GUIDE_COPY_GAP - textPadding, lineHeight, 3);
}

/** Only cells crossing the left viewport edge need a per-frame sliding label. */
export function labelFollows(at: number, span: number, visibleFrom: number): boolean {
  return at < visibleFrom + 30 && at + span > visibleFrom;
}

export function programmeOverlapping(channel: GuideChannel, minute: number): GuideProgramme | undefined {
  return channel.programmes.find(p => p.at <= minute && p.at + p.span > minute);
}

/** Empty time keeps its own geometry instead of moving focus to a distant programme. */
export function programmeGap(channel: GuideChannel, minute: number, minutes: number): GuideGap | undefined {
  let from = 0, to = minutes;
  for (const programme of channel.programmes) {
    const end = programme.at + programme.span;
    if (programme.at <= minute && end > minute) return undefined;
    if (end <= minute) from = Math.max(from, end);
    else if (programme.at > minute) { to = Math.min(to, programme.at); break; }
  }
  return to > from ? { at: from, span: to - from } : undefined;
}
export const gapId = (channelId: string, at: number) => `guide-gap-${encodeURIComponent(channelId)}|${at}`;

/** Keep the complete clock pill inside the visible ruler while its line stays at the real time. */
export function nowPillOffset(position: number, viewport: number, width: number): number {
  'worklet';
  return Math.max(4, Math.min(Math.max(4, viewport - width - 4), position - width / 2));
}

/** A ruler label is hidden while the now chip occupies the same horizontal space. */
export function rulerLabelVisible(labelLeft: number, labelWidth: number, pillLeft: number, pillWidth: number): boolean {
  'worklet';
  return labelLeft + labelWidth <= pillLeft - 4 || labelLeft >= pillLeft + pillWidth + 4;
}

/** A programme's box inside its row. Low rows give up margin before text room. */
export function programmeBox(row: number): { top: number; height: number } {
  const top = Math.min(5, Math.floor((row - 40) / 2));
  return { top, height: row - 2 * top - 1 };
}

/** The empty space between two programmes: each cell stays 2 px inside its times. */
export const PROGRAMME_GAP = 4;

/** Crop at time-window edges before lifting. A small gutter contains the shadow;
 * clamping the spring itself also keeps overshoot out of the channel layer. Sideways the frame may
 * grow only into its own half of the gap, never over the neighbouring programme. */
export function programmeFocusFrame(left: number, width: number, viewportLeft: number, viewportWidth: number, lift: number, shadowGutter = 6) {
  'worklet';
  const gutter = Math.min(shadowGutter, Math.max(0, viewportWidth / 4));
  const start = Math.max(left, viewportLeft + gutter);
  const end = Math.min(left + width, viewportLeft + viewportWidth - gutter);
  const visibleWidth = Math.max(0, end - start);
  const scale = Math.max(0.98, Math.min(1.045, lift));
  const scaleX = visibleWidth > 0 ? Math.min(scale, 1 + PROGRAMME_GAP / visibleWidth, Math.max(1, (viewportWidth - 2 * gutter) / visibleWidth)) : 0;
  const half = visibleWidth * scaleX / 2;
  const centre = Math.max(viewportLeft + gutter + half, Math.min(viewportLeft + viewportWidth - gutter - half, (start + end) / 2));
  return { left: start, width: visibleWidth, scaleX, scaleY: scale, translateX: centre - (start + visibleWidth / 2) };
}

/** An open menu's height: what it wants, held to the room between its top and the screen's end. */
export function menuRoom(wanted: number, screenBottom: number, top: number): number {
  return Math.max(120, Math.min(wanted, Math.floor(screenBottom - top - 12)));
}

/** Where the chosen programme's times stand in the ruler: right of the clock, or left of it when the
 * right has no room. With the clock out of view (null) they have no place: the half hours say what
 * the timeline shows. */
export function rulerTimesOffset(clock: number | null, clockWidth: number, width: number, viewport: number): number | null {
  'worklet';
  if (clock === null) return null;
  const gap = 6;
  const right = clock + clockWidth + gap;
  if (right + width <= viewport) return right;
  const left = clock - width - gap;
  return left >= 0 ? left : null;
}


/** Ten average-width characters plus the cell's horizontal padding. */
const GUIDE_HALF_HOUR_WIDTH = 88;

export function guideScaleMinutes(programmeWidth: number, preference: GuideScale, normalTv = false): number {
  const periods = Math.floor(programmeWidth / GUIDE_HALF_HOUR_WIDTH);
  const automatic = normalTv ? 180 : Math.max(90, Math.min(270, periods * 30));
  const bias = preference === 'wider' ? 30 : preference === 'closer' ? -30 : 0;
  return Math.max(90, Math.min(270, automatic + bias));
}

/** A narrow cell spends its width on the title before showing replay or recording marks. */
export const GUIDE_COMPACT_CELL_WIDTH = 64;
export function guideCellInset(width: number) {
  return width < GUIDE_COMPACT_CELL_WIDTH ? 5 : 12;
}
export function guideCellTitleFits(width: number, fontSize: number) {
  return width - 2 * guideCellInset(width) >= 2.25 * fontSize;
}
