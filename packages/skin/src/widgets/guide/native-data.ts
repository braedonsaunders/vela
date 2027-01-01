import * as core from '@vela/core';
import type { GuideChannel, GuideModel, GuideRunwayModel, RecordingMark } from '@vela/core';
import { androidGuideDrawing } from './drawing';
import type { GuideLook } from './look';
import { logoIdentity } from './logo';
import { prefetchRows } from './navigation';

/** Native event maps may carry a null drive when the viewport is at rest. */
export function nativeGuideMoving({ moving, drive }: { moving?: boolean | null; drive?: string | null }): boolean {
  return moving ?? (drive != null && drive !== 'rest');
}

/** Reserve the wide row band only on a host that reports when touch travel settles. */
export function settledTouchRowRunway({ capable, small, compact, nowList, moving, drive }: {
  capable?: boolean; small?: boolean; compact?: boolean; nowList?: boolean;
  moving?: boolean | null; drive?: string | null;
}): boolean {
  return capable === true && !small && !compact && !nowList && moving !== true && (drive == null || drive === 'rest');
}

/** Programme geometry crosses the bridge only for the retained time window. */
export function nativeGuideChannels(rows: GuideChannel[], from: number, to: number, android?: { epoch?: number }) {
  return rows.map(c => {
    const logo = c.logo;
    return { id: c.id, name: c.name, number: c.number, logo, logoKey: logoIdentity(c.id, logo), loaded: c.listingsLoaded, listed: c.listed, unavailable: Boolean(c.listingsUnavailable),
      ...(android && { android: nativeGuideRail(c, android.epoch) }),
      cells: c.programmes.filter(p => p.at + p.span > from && p.at < to).map(p => ({ id: p.id, at: p.at, span: p.span })) };
  });
}

/** Move a small priority answer into the mounted canvas's coordinate system. */
function nativeTvRunway(model: GuideRunwayModel, origin: number) {
  const offset = ((model.startsAt ?? origin) - origin) / 60000;
  const shifted = (ranges: NonNullable<GuideModel['loadedRanges']>) =>
    offset ? ranges.map(range => ({ from: range.from + offset, to: range.to + offset })) : ranges;
  const coverage = shifted(model.loadedRanges ?? []);
  const rowCoverage = new Map([...model.runwayRowCoverage].map(([id, ranges]) => [id, shifted(ranges)]));
  const rows = new Map(core.guideClockRows(model).map(row => [row.id, offset
    ? core.placeGuideChannel(row, row.listed, row.programmes.map(p => core.placeGuideProgramme(p, offset))) : row]));
  return { rows, coverage, rowCoverage,
    minutes: model.minutes + offset,
    ticks: model.ticks.map(tick => ({ ...tick, minute: tick.minute + offset })) };
}

const nativeTvRunways = new WeakMap<GuideModel, { origin: number; value: ReturnType<typeof nativeTvRunway> }>();
export function nativeTvRunwayAt(model: GuideRunwayModel, origin: number) {
  const saved = nativeTvRunways.get(model);
  if (saved?.origin === origin) return saved.value;
  const value = nativeTvRunway(model, origin);
  nativeTvRunways.set(model, { origin, value });
  return value;
}

export function nativeTvConfirmedRow(models: readonly GuideRunwayModel[], origin: number, id: string, minute: number): GuideChannel | undefined {
  for (let i = models.length - 1; i >= 0; i--) {
    const frame = nativeTvRunwayAt(models[i]!, origin);
    if (frame.rowCoverage.get(id)?.some(range => range.from <= minute && minute < range.to)) return frame.rows.get(id);
  }
}

const tvPaintRows = new WeakMap<GuideChannel, { runway: GuideChannel; coverage: GuideModel['loadedRanges']; row: GuideChannel }>();
export function mergeNativeTvGuideRow(base: GuideChannel | undefined, runway: GuideChannel,
  coverage: NonNullable<GuideModel['loadedRanges']>): GuideChannel {
  if (!base) return runway;
  const cached = tvPaintRows.get(base);
  if (cached?.runway === runway && cached.coverage === coverage) return cached.row;
  const ids = new Set(runway.programmes.map(programme => programme.id));
  const outside = base.programmes.filter(programme => !ids.has(programme.id) &&
    !coverage.some(range => range.from < programme.at + programme.span && range.to > programme.at));
  const programmes = [...outside, ...runway.programmes].sort((a, b) => a.at - b.at);
  const row = core.placeGuideChannel(base, programmes.length > 0, programmes);
  row.listingsLoaded = runway.listingsLoaded;
  row.listingsUnavailable = runway.listingsUnavailable;
  tvPaintRows.set(base, { runway, coverage, row });
  return row;
}

/** The row as the TV canvas paints it: the newest confirmed priority answer over the ordinary listings. */
export function nativeTvPaintedRow(base: GuideChannel, models: readonly GuideRunwayModel[], origin: number): GuideChannel {
  const model = models.at(-1);
  const runway = model && nativeTvRunwayAt(model, origin);
  const row = runway?.rows.get(base.id), coverage = runway?.rowCoverage.get(base.id);
  return row?.listingsLoaded && coverage?.length ? mergeNativeTvGuideRow(base, row, coverage) : base;
}

export function androidGuideRowCache(look: GuideLook, small: boolean, touch: boolean, scale: number, height: number, startsAt: number,
  compact = false, reuseDrawings = false) {
  const draw = androidGuideDrawing(look, small, touch, scale, height, startsAt);
  const prepare = (channel: GuideChannel, from: number, to: number, pending: boolean,
    programmes: GuideChannel['programmes'], recording: (RecordingMark | undefined)[], reminders: boolean[], coverage?: GuideModel['loadedRanges']) => {
    const raw = compact ? programmes.map(p => core.guideProgrammeFacts(p)) : undefined;
    const compactRow = raw?.every(Boolean);
    return {
      from, to, pending, programmes, recording, reminders, coverage,
      row: { id: channel.id, name: channel.name, number: channel.number, logo: channel.logo,
        logoKey: logoIdentity(channel.id, channel.logo), loaded: channel.listingsLoaded && !pending, listed: channel.listed,
        unavailable: Boolean(channel.listingsUnavailable),
        ...(coverage && { coverage }),
        android: { favourite: channel.favorite, group: channel.group, listed: channel.listed,
          unavailable: Boolean(channel.listingsUnavailable), progress: null },
        cells: programmes.map((p, index) => ({ id: p.id, at: p.at, span: p.span,
          ...(compactRow && { facts: raw![index], name: p.name, reminder: reminders[index] === true, tone: p.tone >= 0 && p.span * scale > 24 ? look.tone(p.tone) : '',
            recording: recording[index] }) })) },
      drawing: draw(channel, compactRow ? [] : programmes, from, to, recording, reminders),
    };
  };
  const cache = new WeakMap<GuideChannel, ReturnType<typeof prepare>[]>();
  // A listing page outside the paint window can replace the channel object
  // without changing what Android touch needs to draw.
  const recent = new Map<string, { channel: GuideChannel; entries: ReturnType<typeof prepare>[] }>();
  return (channel: GuideChannel, from: number, to: number, pendingTail: boolean, marks: ReadonlyMap<string, RecordingMark> | undefined, coverage?: GuideModel['loadedRanges'], reminderIds?: ReadonlySet<string>) => {
    const pending = pendingTail && channel.listingsLoaded;
    const entries = cache.get(channel) ?? [];
    const sameWindow = entries.find(entry => entry.from === from && entry.to === to && entry.pending === pending && entry.coverage === coverage);
    if (sameWindow && sameWindow.programmes.every((p, i) => sameWindow.recording[i] === marks?.get(p.id) && sameWindow.reminders[i] === (reminderIds?.has(p.id) === true))) return sameWindow;
    const programmes = sameWindow?.programmes ?? channel.programmes.filter(p => p.at + p.span > from && p.at < to);
    const last = reuseDrawings ? recent.get(channel.id) : undefined;
    const old = last?.channel;
    const compatible = old && old.name === channel.name && old.number === channel.number && old.logo === channel.logo &&
      old.favorite === channel.favorite && old.group === channel.group && old.archiveDays === channel.archiveDays &&
      old.listed === channel.listed && old.listingsLoaded === channel.listingsLoaded &&
      old.listingsUnavailable === channel.listingsUnavailable;
    const reused = compatible ? last.entries.find(entry => entry.from === from && entry.to === to && entry.pending === pending && entry.coverage === coverage &&
      entry.programmes.length === programmes.length &&
      entry.programmes.every((p, i) => p === programmes[i] && entry.recording[i] === marks?.get(p.id) && entry.reminders[i] === (reminderIds?.has(p.id) === true))) : undefined;
    const entry = reused ?? prepare(channel, from, to, pending, programmes, programmes.map(p => marks?.get(p.id)), programmes.map(p => reminderIds?.has(p.id) === true), coverage);
    const retained = [entry, ...entries.filter(item => item !== sameWindow).slice(0, 2)];
    cache.set(channel, retained);
    if (reuseDrawings) {
      recent.delete(channel.id);
      recent.set(channel.id, { channel, entries: retained });
      if (recent.size > 256) recent.delete(recent.keys().next().value!);
    }
    return entry;
  };
}

/** The native decoder keeps the last completed delivery and can skip superseded inputs. Omit a
 * row only when it was acknowledged and no outstanding write could have replaced that version. */
export function guideRowDelivery<T extends { id: string }>() {
  type Version = { value: T; revision: number };
  let confirmed = new Map<string, Version>();
  let acknowledged = 0;
  let delivery = 0;
  const pending = new Map<number, { rows: Map<string, Version>; writes: Map<string, Version> }>();
  let sent: { rows: readonly T[]; frame: string } | undefined;
  return {
    /** The page can render again right after a direct delivery. The view decodes its newest delivery
     * last, so sending the same rows and frame once more would only cost time. */
    repeats(rows: readonly T[], frame: string) {
      const same = sent !== undefined && sent.frame === frame && sent.rows.length === rows.length &&
        rows.every((row, i) => row === sent!.rows[i]);
      sent = { rows, frame };
      return same;
    },
    /** A delivery that never reached the view must not count as the one it shows. */
    lost() { sent = undefined; },
    send(current: readonly T[], full = false) {
      if (full || pending.size >= 8) {
        confirmed.clear();
        pending.clear();
        acknowledged = 0;
      }
      const revision = ++delivery;
      const dirty = new Set<string>();
      for (const packet of pending.values()) {
        for (const [id, write] of packet.writes) if (confirmed.get(id)?.revision !== write.revision) dirty.add(id);
      }
      const rows = new Map<string, Version>();
      const writes = new Map<string, Version>();
      const keep = new Map<string, number>();
      for (const value of current) {
        const previous = confirmed.get(value.id);
        if (previous?.value === value && !dirty.has(value.id)) {
          rows.set(value.id, previous);
          keep.set(value.id, previous.revision);
        } else {
          const next = { value, revision };
          rows.set(value.id, next);
          writes.set(value.id, next);
        }
      }
      pending.set(revision, { rows, writes });
      return { delivery: revision, base: acknowledged, keep: Object.fromEntries(keep),
        rows: [...writes.values()].map(write => write.value) };
    },
    acknowledge(serial: number, needsFull: boolean) {
      const packet = pending.get(serial);
      if (!packet) return false;
      if (needsFull) {
        sent = undefined;
        confirmed.clear();
        pending.clear();
        acknowledged = 0;
        return true;
      }
      confirmed = packet.rows;
      acknowledged = serial;
      for (const delivered of pending.keys()) if (delivered <= serial) pending.delete(delivered);
      return false;
    },
  };
}

/** Keep clock-dependent rail facts out of the lineup, which is shared across listing updates. */
export function nativeGuideRail(channel: GuideChannel, epoch?: number) {
  const clock = core.guideClockChannel(channel, epoch);
  return { favourite: channel.favorite, group: channel.group, listed: channel.listed,
    unavailable: Boolean(channel.listingsUnavailable), progress: clock.nowId ? clock.nowProgress : null };
}

const nativeIndices = new WeakMap<readonly { id: string }[], ReadonlyMap<string, number>>();

export function nativeGuideIndex(lineup: readonly { id: string }[]): ReadonlyMap<string, number> {
  let index = nativeIndices.get(lineup);
  if (!index) {
    const byId = new Map<string, number>();
    lineup.forEach((channel, position) => byId.set(channel.id, position));
    nativeIndices.set(lineup, index = byId);
  }
  return index;
}

/** Keep the first payload after a lineup replacement around the channel the native view is showing. */
export function nativeGuideWindowStart(window: { first: number; channel?: string }, index: ReadonlyMap<string, number>): number {
  return window.channel ? index.get(window.channel) ?? window.first : window.first;
}

/** Keep the Apple TV raster payload bounded and always include the visible viewport. */
export function appleGuidePaintRows(first: number, count: number, visible: number, direction: number) {
  const { start, end } = prefetchRows(first, count, visible, direction);
  const size = Math.min(64, end - start);
  const from = direction < 0 ? Math.min(first, end - size) : Math.max(start, Math.min(count, first + visible) - size);
  return { start: from, end: from + size };
}

/** Keep a TV row raster at the same origin across nearby focus steps. */
/**
 * Prepare whole three-hour buckets around the viewport. A view holding Right already reports its far edge three
 * hours ahead; its near edge stays at the ruler, so Left adds that lead here. Without it the view stops at the
 * long programme it keeps in reserve before the next bucket is asked for.
 */
export function tvGuideDrawingWindow(viewport: { from: number; to: number; drive?: string }, minutes: number, gutter = 60) {
  const bucket = 180;
  const lead = viewport.drive === 'left' ? bucket : 0;
  return {
    from: Math.max(0, Math.floor((viewport.from - gutter - lead) / bucket) * bucket),
    to: Math.min(minutes, Math.ceil((viewport.to + gutter) / bucket) * bucket),
  };
}

/** Keep a six-hour runway in the travel direction, with one hour for reversal. */
export function androidTVGuideDrawingWindow(
  viewport: { from: number; to: number; drive?: string },
  minutes: number,
) {
  const bucket = 180;
  const left = viewport.drive === 'left' ? 360 : 60;
  const right = viewport.drive === 'right' ? 360 : 60;
  return {
    from: Math.max(0, Math.floor((viewport.from - left) / bucket) * bucket),
    to: Math.min(minutes, Math.ceil((viewport.to + right) / bucket) * bucket),
  };
}

/** A report that says the viewer pressed or moved. New listings report the resting programme again. */
export function nativeCursorMoved(next: { channel: string; minute: number; press?: boolean },
  previous: { channel: string; minute: number }): boolean {
  return next.press === true || next.channel !== previous.channel || Math.abs(next.minute - previous.minute) >= 1;
}

type GuideTimeline = Pick<GuideModel, 'startsAt' | 'minutes' | 'day'>;

/** TV listings can extend the mounted canvas without waiting for the chrome to render another day. */
export function compatibleNativeGuideListings<T extends GuideTimeline>(
  rendered: GuideTimeline, listings: T | null, allowExtension: boolean,
): T | null {
  if (!listings || listings.startsAt !== rendered.startsAt) return null;
  if (listings.minutes === rendered.minutes) return listings;
  return allowExtension && listings.day === rendered.day && listings.minutes > rendered.minutes ? listings : null;
}

/** Keep programme drawings on both sides, plus the native gesture's predicted edge. */
export function nativeTouchDrawingWindow(viewport: { from: number; to: number; requestedMinute?: number | null },
  minutes: number, wide = false) {
  const { from, to, requestedMinute } = viewport;
  const ahead = Math.min(120, to - from);
  const first = requestedMinute == null ? from : Math.min(from, Math.max(from - ahead, requestedMinute));
  const last = requestedMinute == null ? to : Math.max(to, Math.min(to + ahead, requestedMinute));
  const gutter = wide ? 120 : 60;
  return { from: Math.max(0, first - gutter), to: Math.min(minutes, last + gutter) };
}

/** Stage one additional guide bucket for the next rightward iPad gesture. */
export function appleTabletGuideRead(viewport: { from: number; to: number }, minutes: number) {
  const blockMinutes = 180;
  const from = Math.floor((viewport.from - 120) / blockMinutes) * blockMinutes;
  const nearTo = Math.ceil((viewport.to + 120) / blockMinutes) * blockMinutes;
  return {
    from,
    to: nearTo + Math.max(0, Math.min(blockMinutes, minutes - nearTo)),
    near: { from, to: nearTo, blockMinutes },
  };
}

/** Send the prefetched cells to UIKit before the finger reaches them. */
export function appleTabletGuideDrawingWindow(viewport: { from: number; to: number; requestedMinute?: number | null },
  minutes: number) {
  const window = nativeTouchDrawingWindow(viewport, minutes);
  return { ...window, to: Math.min(minutes, window.to + 180) };
}

/**
 * Query the same three-hour buckets while the finger and fling stay nearby.
 * Extend beyond the predicted edge and keep a bucket behind for a reversal.
 */
export function nativeTouchTimeRead(viewport: { from: number; to: number; requestedMinute?: number | null },
  drive: 'left' | 'right') {
  const { from, to, requestedMinute } = viewport;
  const left = Math.floor(Math.min(from, requestedMinute ?? from) / 180) * 180;
  const right = Math.ceil(Math.max(to, requestedMinute ?? to) / 180) * 180;
  return { from: left - (drive === 'left' ? 360 : 180), to: right + (drive === 'right' ? 360 : 180) };
}

/** Paint the first fling and a reversal from the standing viewport. Bucket the
 * edges so routine finger movement can reuse the same prepared rows. */
export function androidTouchDrawingWindow(viewport: { from: number; to: number },
  minutes: number) {
  const bucket = 90;
  const runway = Math.max(90, (viewport.to - viewport.from) * 1.25);
  return {
    from: Math.max(0, Math.floor((viewport.from - runway) / bucket) * bucket),
    to: Math.min(minutes, Math.ceil((viewport.to + runway) / bucket) * bucket),
  };
}

type NativeChannel = { id: string; name: string; number: string; logo: string; logoKey: string; group?: string; favourite: boolean; failing?: GuideChannel['failing'] };
type CompareGuideRows = (previous: readonly GuideChannel[], next: readonly GuideChannel[]) => Iterable<number> | undefined;

// Older hosts don't expose the projected lineup's shared basis. Use the exact
// metadata comparison for those hosts and for filters that produce ordinary arrays.
const compareGuideRows = (core as typeof core & { guideRowsBetween?: CompareGuideRows }).guideRowsBetween;

/** Programme/cache updates preserve the native lineup when the rail facts and order agree. */
export function nativeGuideLineup(rows: readonly GuideChannel[], previous: NativeChannel[] = [], android = false,
  previousRows?: readonly GuideChannel[], compare = compareGuideRows, windowLogos = false): NativeChannel[] {
  if (rows === previousRows) return previous;
  const matches = (row: GuideChannel, i: number) => {
    const old = previous[i]!;
    return row.id === old.id && row.name === old.name && row.number === old.number && (windowLogos || row.logo === old.logo)
      && row.favorite === old.favourite && row.failing === old.failing && (!android || row.group === old.group);
  };
  if (rows.length === previous.length) {
    const changed = previousRows && compare?.(previousRows, rows);
    if (changed) {
      let same = true;
      for (const i of changed) {
        if (!matches(rows[i]!, i)) { same = false; break; }
      }
      if (same) return previous;
    } else if (rows.every(matches)) return previous;
  }
  return rows.map(c => {
    const logo = windowLogos ? '' : c.logo;
    return { id: c.id, name: c.name, number: c.number, logo, logoKey: windowLogos ? '' : logoIdentity(c.id, logo),
      favourite: c.favorite, ...(c.failing && { failing: c.failing }), ...(android && { group: c.group }) };
  });
}

/** Add already-fetched forward and backward rows before the viewport catches up. */
export function nativeGuidePayloadRows(lineup: readonly GuideChannel[], source: readonly GuideChannel[],
  index: ReadonlyMap<string, number>, start: number, end: number, prefetch: boolean): GuideChannel[] {
  const window = lineup.slice(start, end).map(row => core.guideRowById(source, row.id) ?? row);
  if (!prefetch) return window;
  const listed = core.guideListedRows(source);
  if (!listed) return window;
  const ahead = 36;
  for (const at of listed) {
    const row = source[at]!;
    const position = index.get(row.id);
    if (position !== undefined && (position >= start - ahead && position < start ||
        position >= end && position < end + ahead) && row.programmes.length) window.push(row);
  }
  return window;
}

/** A superseded decoder input can be dropped. Only confirmed, stable rows may be omitted. */
export function nativeGuideRowUpdates(current: ReadonlyMap<string, string>, confirmed: ReadonlyMap<string, string>,
  pending: Iterable<ReadonlyMap<string, string>>): ReadonlyMap<string, string> {
  const changing = new Set<string>();
  for (const batch of pending) for (const [id, body] of batch) {
    if (body !== confirmed.get(id)) changing.add(id);
  }
  return new Map([...current].filter(([id, body]) => confirmed.get(id) !== body || changing.has(id)));
}

/** Remote navigation retains its selected row. Touch time commands leave the scrolled row in place. */
export function nativeGuideCommandChannel(channel: string | undefined, touch: boolean, selfDrawn: boolean, focus: boolean,
  current: string, selected: string, index: ReadonlyMap<string, number>): string {
  if (selfDrawn && !touch) return channel || (index.has(current) ? current : selected);
  return channel ?? (touch && !focus ? '' : selected);
}

let guidePlaces = 0;
/** Unique across reloads of the bundle too: the native side may still hold an earlier guide's place. */
export const newGuidePlaceId = () => `${Date.now()}-${++guidePlaces}`;

/** Whether a row is wholly on screen. A surface without `visibleFirst` rounds `first` down to a multiple of four. */
export function guideRowInView(row: number, shown: { first: number; last: number; visibleFirst?: number }): boolean {
  return row >= (shown.visibleFirst ?? (shown.first ? shown.first + 3 : 0)) && row < Math.max(shown.first + 1, shown.last - 1);
}

export function nativeGuidePlaybackTarget(retain: boolean, watchedChannel: string, cursor: { channel: string; minute: number }) {
  if (retain) return { ...cursor, retainPosition: true };
  return { channel: watchedChannel, minute: cursor.minute, retainPosition: false };
}

export function nativeTouchChannelCount(count: number): string {
  return core.msg(`data.audioChannels.${core.plural(count)}`, { count: core.number(count) });
}
