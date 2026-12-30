import type { GuideChannel, GuideModel, GuideProgramme } from '@vela/core';
import { copyGuideRows, guideClockEpoch, guideClockSource, guideClockRows, guideRowById, guideClockSnapshot, guideRowsBasis, guideTicks, placeGuideChannel, placeGuideProgramme, setGuideRowsBasis } from '@vela/core';

export function timelineClock<T extends GuideModel>(guide: T, selected: GuideModel, today: GuideModel | undefined, now: number) {
  const start = guide.dayStarts?.[0];
  const minute = guide.startsAt === undefined ? -1 : (now - guide.startsAt) / 60000;
  const reservedNow = !today && start !== undefined && minute >= start && minute < guide.minutes ? minute : -1;
  return guideClockSnapshot(guide, now, {
    nowLabel: selected.nowLabel,
    nowMinute: today && today.nowMinute >= 0 ? (start ?? 0) + today.nowMinute : reservedNow,
    landing: (guide.dayStarts?.[selected.day] ?? 0) + selected.landing,
  });
}

import { coversRange } from './navigation';

/** Tomorrow has geometry before its displayed time has an answer. Use the regular row placeholder. */
export function guideTailPending(model: GuideModel, from: number, to: number): boolean {
  const start = model.dayStarts?.[1] ?? (model.nowMinute >= 0 && model.day < 0 ? model.dayStarts?.[0] : undefined);
  const end = Math.min(to, model.minutes);
  const today = model.dayStarts?.[0];
  if (model.day === 0 && model.dayStarts?.[-1] !== undefined && today !== undefined && from < today &&
    !coversRange(model.loadedRanges ?? [], from, Math.min(end, today))) return true;
  return start !== undefined && end > Math.max(from, start) &&
    !coversRange(model.loadedRanges ?? [], Math.max(from, start), end);
}

export interface GuideDayBounds { start: number; end: number; nextEnd: number; previousStart?: number }
type PendingGuideDay = { start: number; end: number; ticks: GuideModel['ticks'] };
export type GuideCalendarBlock = PendingGuideDay & { offset: number };

export function pendingGuideDay(bounds: Pick<GuideDayBounds, 'end' | 'nextEnd'>): PendingGuideDay {
  const { end: start, nextEnd: end } = bounds;
  return { start, end, ticks: guideTicks(start, end) };
}

const rows = new WeakMap<GuideChannel, { parts: (GuideChannel | undefined)[]; offsets: number[]; value: GuideChannel }>();
const placedCells = new WeakMap<GuideProgramme, { offset: number; value: GuideProgramme }>();

function timelineCell(programme: GuideProgramme, offset: number): GuideProgramme {
  if (!offset) return programme;
  const placed = placedCells.get(programme);
  if (placed?.offset === offset) return placed.value;
  const value = placeGuideProgramme(programme, offset);
  placedCells.set(programme, { offset, value });
  return value;
}

/**
 * Where a day starts on the timeline, or undefined until it's part of it. The selected day can still be loading
 * while another day's listings are shown, so the selection alone doesn't make minute 0 its start.
 */
export function guideDayStart(model: Pick<GuideModel, 'day' | 'dayStarts'>, day: number): number | undefined {
  return model.dayStarts ? model.dayStarts[day] : model.day === day ? 0 : undefined;
}

/** Defer listings refreshes within the same day. Day changes update the whole page together. */
export function guideRenderView<T extends { guide: { day: number } | null; day: number; tile: { fullscreen: boolean } }>(
  current: T, retained: T,
): T {
  if (!current.guide || !retained.guide || current.day !== retained.day || current.tile.fullscreen !== retained.tile.fullscreen ||
    current.guide.day !== retained.guide.day) return current;
  return retained;
}

/**
 * The day a guide page asks for as it comes on screen. Pages share the controller, and another one can have
 * left it on its own day: a page keeps the day it last showed, and a new one opens at now.
 */
export function guidePageDay(entering: boolean, shown: number, kept: number | undefined, handOffDay?: number): number {
  return entering ? kept ?? handOffDay ?? 0 : shown;
}

/** A Search hand-off to a channel and, when known, a programme at a time on its local day. */
export interface GuideFocus {
  channelId: string;
  programmeId: string;
  minute: number;
  day?: number;
}

export function guideHandOffKey(focus?: GuideFocus): string {
  return focus ? JSON.stringify([focus.channelId, focus.programmeId, focus.minute, focus.day ?? 0]) : '';
}

/** Resolve the target in the model's timeline only after that day's listings contain the programme. */
export function guideProgrammeLanding(model: GuideModel, focus: GuideFocus): number | undefined {
  if (focus.minute < 0) return undefined;
  const start = guideDayStart(model, focus.day ?? 0);
  if (start === undefined) return undefined;
  const minute = start + focus.minute;
  const channel = guideRowById(guideClockRows(model), focus.channelId);
  if (!channel?.listingsLoaded || channel.listingsUnavailable ||
      model.loadedRanges && !model.loadedRanges.some(range => range.from <= minute && minute < range.to) ||
      focus.programmeId && !channel.programmes.some(programme => programme.id === focus.programmeId)) return undefined;
  return minute;
}

export interface GuideGridVisit {
  mountKey: number;
  handOffKey: string;
  mode: 'now' | 'guide';
}

/** A link can select a destination in the mounted grid. Only an explicit opening creates a new grid. */
export function guideGridVisit(previous: GuideGridVisit | undefined, opening: number, handOffKey: string, timed: boolean): GuideGridVisit {
  if (previous?.mountKey === opening && previous.handOffKey === handOffKey) return previous;
  return {
    mountKey: opening,
    handOffKey,
    mode: timed && previous?.handOffKey !== handOffKey ? 'guide' : previous?.mode ?? 'now',
  };
}

/** Local-day blocks can land independently. Position each one by its absolute origin. */
export function timeline(blocks: ReadonlyMap<number, GuideModel>, selected: number, pending?: PendingGuideDay,
  previous?: PendingGuideDay, calendar?: readonly GuideCalendarBlock[]): GuideModel & { dayStarts: Record<number, number> } {
  const ordered = [...blocks.entries()].sort(([a], [b]) => a - b);
  if (!ordered.length) throw new Error('An empty guide has no timeline');
  const starts: Record<number, number> = {};
  const first = ordered[0]!;
  const prepend = previous && first[0] === 0 && first[1].startsAt === previous.end ? previous : undefined;
  const origin = prepend?.start ?? first[1].startsAt;
  if (prepend) starts[-1] = 0;
  let minutes = 0;
  for (const [day, block] of ordered) {
    const start = origin !== undefined && block.startsAt !== undefined ? (block.startsAt - origin) / 60000 : minutes;
    starts[day] = start;
    minutes = start + block.minutes;
  }
  const last = ordered.at(-1)![0];
  const pendingStart = pending && last <= 0 && origin !== undefined && pending.start === origin + minutes * 60000
    ? minutes : undefined;
  if (pendingStart !== undefined && pending) {
    starts[last + 1] = pendingStart;
    minutes += (pending.end - pending.start) / 60000;
  }
  const calendarTicks: GuideModel['ticks'] = [];
  if (origin !== undefined && calendar?.length) {
    for (const day of calendar) {
      if (day.start < origin || starts[day.offset] !== undefined) continue;
      const offset = (day.start - origin) / 60000;
      starts[day.offset] = offset;
      calendarTicks.push(...day.ticks.map(tick => ({ ...tick, minute: tick.minute + offset })));
    }
    minutes = Math.max(minutes, (calendar.at(-1)!.end - origin) / 60000);
  }
  const base = blocks.get(selected) ?? ordered[0]![1];
  const baseRows = guideClockRows(base);
  const indexed = ordered.map(([day, block]) => ({ offset: starts[day]!, block }));
  const now = indexed.find(({ block }) => block.nowMinute >= 0);
  const guide = {
    ...guideClockSource(base), day: selected, days: base.days, dayLabel: base.dayLabel, minutes, dayStarts: starts, startsAt: origin,
    loadedRanges: indexed.flatMap(({ offset, block }) => (block.loadedRanges ?? [{ from: 0, to: block.minutes }]).map(range => ({ from: range.from + offset, to: range.to + offset }))),
    nowMinute: now ? now.offset + now.block.nowMinute : -1,
    landing: (starts[base.day] ?? 0) + base.landing,
    ticks: [
      ...(prepend?.ticks ?? []),
      ...indexed.flatMap(({ offset, block }) => block.ticks.map(t => ({ ...t, minute: t.minute + offset }))),
      ...(pendingStart === undefined || !pending ? [] : pending.ticks.map(t => ({ ...t, minute: t.minute + pendingStart }))),
      ...calendarTicks,
    ].sort((a, b) => a.minute - b.minute),
    channels: indexed.length === 1 && indexed[0]!.offset === 0 ? baseRows : joinDays(baseRows, indexed),
  };
  const epoch = guideClockEpoch(base);
  return epoch === undefined ? guide : timelineClock(guide, base, blocks.get(0), epoch);
}

function joinDays(baseRows: GuideChannel[], days: { offset: number; block: GuideModel }[]): GuideChannel[] {
  const offsets = days.map(({ offset }) => offset);
  const lists = days.map(({ block }) => guideClockRows(block));
  const basis = guideRowsBasis(baseRows);
  const others = lists.map(guideRowsBasis);
  // Days of one lineup share its order: only the channels a day has listings for are joined.
  if (basis && others.every(other => other !== undefined)) {
    const changed = new Set<number>();
    for (const other of others) {
      if (!other) continue;
      for (const at of other.changed) {
        const position = other.base === basis.base ? at : basis.index.get(other.base[at]!.id);
        if (position !== undefined) changed.add(position);
      }
    }
    const joined = copyGuideRows(basis.base, true);
    for (const at of changed) {
      const channel = baseRows[at]!;
      const parts = lists.map((list, i) => {
        const other = others[i]!;
        const position = other.base === basis.base ? at : other.index.get(channel.id);
        return position === undefined ? undefined : list[position];
      });
      joined[at] = joinChannel(channel, parts, offsets);
    }
    setGuideRowsBasis(joined, { base: basis.base, changed, index: basis.index });
    return joined;
  }
  const indexed = lists.map(list => new Map(list.map(channel => [channel.id, channel])));
  return baseRows.map(channel => joinChannel(channel, indexed.map(channels => channels.get(channel.id)), offsets));
}

function joinChannel(channel: GuideChannel, parts: (GuideChannel | undefined)[], offsets: number[]): GuideChannel {
  const previous = rows.get(channel);
  if (previous && previous.parts.length === parts.length && parts.every((part, i) => part === previous.parts[i] && offsets[i] === previous.offsets[i])) return previous.value;
  const value = placeGuideChannel(channel, parts.some(part => part?.listed),
    parts.flatMap((part, i) => (part?.programmes ?? []).map(p => timelineCell(p, offsets[i]!))).reduce<GuideProgramme[]>((merged, p) => {
      const last = merged[merged.length - 1];
      if (last?.id === p.id && Math.abs(last.at + last.span - p.at) < 0.01) {
        const extended = placeGuideProgramme(last, 0);
        extended.span += p.span;
        merged[merged.length - 1] = extended;
      } else merged.push(p);
      return merged;
    }, []));
  rows.set(channel, { parts, offsets, value });
  return value;
}

/** Include adjacent days only inside the server's seven-day window. */
export function requestedDays(first: number, last: number, from: number, to: number, total: number, firstAvailable = 0): number[] {
  const days: number[] = [];
  if (from <= 180 && first > firstAvailable) days.push(first - 1);
  if (to >= total - 180 && last < 6) days.push(last + 1);
  return days;
}

/** Empty calendar geometry does not subscribe to listings until it enters the requested time range. */
export function guideViewportDays(model: Pick<GuideModel, 'dayStarts' | 'minutes'>, range: { from: number; to: number }) {
  const days = Object.entries(model.dayStarts ?? {}).map(([day, from]) => ({ day: Number(day), from }))
    .sort((a, b) => a.from - b.from);
  return days.flatMap(({ day, from }, index) =>
    from < range.to && (days[index + 1]?.from ?? model.minutes) > range.from ? [day] : []);
}

/** Predict a new day's offset from the retained timeline, which can start before today. */
export function guideDayOffset(model: GuideModel | null, day: number): number {
  if (!model) return day * 1440;
  const starts = model.dayStarts ?? { [model.day]: 0 };
  const existing = starts[day];
  if (existing !== undefined) return existing;
  const days = Object.keys(starts).map(Number);
  const first = Math.min(...days);
  const last = Math.max(...days);
  return day > last ? model.minutes + (day - last - 1) * 1440 : (day - first) * 1440;
}

/** Preserve the same point in time when new blocks are inserted to the left. */
export function prependOffset(oldStarts: Record<number, number>, newStarts: Record<number, number>, oldOrigin?: number, newOrigin?: number): number {
  if (oldOrigin !== undefined && newOrigin !== undefined) return (oldOrigin - newOrigin) / 60000;
  const anchor = Object.keys(oldStarts).map(Number).find(day => newStarts[day] !== undefined);
  return anchor === undefined ? 0 : newStarts[anchor]! - oldStarts[anchor]!;
}
