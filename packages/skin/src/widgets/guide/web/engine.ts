import type { GuideChannelFailure } from '../channel-failure';
import { restoredGuideRow } from '@vela/core';
import type { NativeGuideProps } from '../native-grid';
import type { RowDrawing } from '../drawing';
import { bandOffset } from '../navigation';

type Data = NativeGuideProps['data'];
export type Channel = NativeGuideProps['channels'][number];
export type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'PageUp' | 'PageDown';
export type Window = Parameters<NativeGuideProps['onWindow']>[0]['nativeEvent'];
type Range = { from: number; to: number };
export type Cell = RowDrawing['cells'][number] & Range;
export type Row = {
  cells: Cell[];
  ends: number[];
  coverage: Range[];
  unavailable: Range[];
  listed: boolean;
  progress: number | null;
  favourite?: boolean;
};
const MINUTE = 60_000;
const HOLD = 125;
const ROWS_PER_SECOND = 8;
const MINUTES_PER_SECOND = 100;
const ROW_CACHE = 320;
const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));
const covers = (ranges: readonly Range[], from: number, to = from + 0.000001) =>
  ranges.some(range => range.from <= from && range.to >= to);
const sameRanges = (a: readonly Range[], b: readonly Range[]) =>
  a.length === b.length && a.every((range, i) => range.from === b[i]!.from && range.to === b[i]!.to);
const sameCell = (a: Cell, b: Cell) => a.id === b.id && a.from === b.from && a.to === b.to &&
  a.airing === b.airing && a.elapsed === b.elapsed && a.title === b.title && a.detail === b.detail &&
  a.tone === b.tone && a.label === b.label && a.ended === b.ended && a.replay === b.replay && a.recording === b.recording && a.reminder === b.reminder;

function include(ranges: Range[], from: number, to: number) {
  if (to <= from) return;
  let first = ranges.findIndex(range => range.to >= from);
  if (first < 0) first = ranges.length;
  let last = first;
  while (last < ranges.length && ranges[last]!.from <= to) {
    const range = ranges[last++]!;
    from = Math.min(from, range.from);
    to = Math.max(to, range.to);
  }
  ranges.splice(first, last - first, { from, to });
}

function remove(ranges: Range[], from: number, to: number) {
  for (let i = ranges.length - 1; i >= 0; i--) {
    const range = ranges[i]!;
    if (range.to <= from || range.from >= to) continue;
    const parts: Range[] = [];
    if (range.from < from) parts.push({ from: range.from, to: from });
    if (range.to > to) parts.push({ from: to, to: range.to });
    ranges.splice(i, 1, ...parts);
  }
}

export function firstEndingAfter(ends: readonly number[], minute: number) {
  let low = 0, high = ends.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (ends[mid]! <= minute) low = mid + 1;
    else high = mid;
  }
  return low;
}

// The Vega guide stores time in absolute minutes so an archive-day prepend
// does not invalidate rows from the current day. Partial responses only add
// data. A completed window can replace entries wholly within its coverage.
export function mergeRow(previous: Row | undefined, row: Data['rows'][number], drawing: RowDrawing,
  origin: number, scale: number, loaded?: readonly Range[]): Row {
  const geometry = new Map(row.cells.map(cell => [cell.id, cell]));
  const incoming: Cell[] = [];
  for (const cell of drawing.cells) {
    const slot = geometry.get(cell.id);
    if (slot) incoming.push({ ...cell, from: slot.at + origin, to: slot.at + slot.span + origin });
  }
  const ids = new Set(incoming.map(cell => cell.id));
  const from = drawing.originX / scale, to = from + drawing.width / scale;
  const source = row;
  const confirm = source.loaded || source.unavailable;
  const cells = (previous?.cells ?? []).filter(cell => {
    if (ids.has(cell.id)) return false;
    if (!source.loaded || source.unavailable) return true;
    const start = cell.from - origin, end = cell.to - origin;
    return start < from || end > to || !!loaded && !covers(loaded, start, end);
  });
  cells.push(...incoming);
  cells.sort((a, b) => a.from - b.from);
  let end = -Infinity;
  const coverage = previous?.coverage.slice() ?? [];
  const unavailable = previous?.unavailable.slice() ?? [];
  if (confirm) {
    for (const range of loaded ?? [{ from, to }]) {
      const start = Math.max(from, range.from) + origin, end = Math.min(to, range.to) + origin;
      include(coverage, start, end);
      if (source.unavailable) include(unavailable, start, end);
      else remove(unavailable, start, end);
    }
  }
  const listed = confirm ? Boolean(source.listed) : previous?.listed ?? Boolean(incoming.length);
  const progress = source.android?.progress == null ? null : source.android.progress / 100;
  const favourite = source.android?.favourite;
  if (previous && previous.listed === listed && previous.progress === progress && previous.favourite === favourite &&
      sameRanges(previous.coverage, coverage) && sameRanges(previous.unavailable, unavailable) &&
      previous.cells.length === cells.length && previous.cells.every((cell, i) => sameCell(cell, cells[i]!))) return previous;
  return { cells, ends: cells.map(cell => end = Math.max(end, cell.to)), coverage, unavailable, listed, progress, favourite };
}

const channelIndexes = new WeakMap<Readonly<NativeGuideProps['channels']>, Map<string, number>>();

export class GuideEngine {
  data: Data | undefined;
  channels: readonly Channel[] = [];
  readonly rows = new Map<string, Row>();
  width = 0;
  height = 0;
  x = 0;
  y = 0;
  minute = 0;
  index = 0;
  requested: number | undefined;
  private lineup = new Map<string, number>();
  private glide: { key: Direction; frame: number; position: number } | undefined;
  private targetX: number | undefined;
  private targetY: number | undefined;
  private command: NativeGuideProps['command'] | undefined;
  private pendingStep: number | undefined;
  private serial: number | undefined;
  private positioned = false;
  private textScale = 1;
  private openingAiring = false;

  get origin() { return (this.data?.startsAt ?? 0) / MINUTE; }
  get rail() { return this.data?.rail ?? 0; }
  get ruler() { return Math.round((this.data?.web?.ruler ?? this.data?.android?.ruler ?? 44) * Math.max(1, this.textScale)); }
  get rowHeight() { return Math.round((this.data?.row ?? 1) * Math.max(1, this.textScale)); }
  get scale() { return this.data?.scale ?? 1; }
  get timeline() { return Math.max(0, this.width - this.rail); }
  get body() { return Math.max(0, this.height - this.ruler); }
  get maxX() { return Math.max(0, (this.data?.minutes ?? 0) * this.scale - this.timeline); }
  get maxY() { return Math.max(0, this.channels.length * this.rowHeight - this.body); }
  get channel() { return this.channels[this.index]; }
  get moving() { return !!this.glide || this.targetX !== undefined || this.targetY !== undefined; }
  get waitingForStep() { return this.pendingStep !== undefined; }
  get waitingForOpening() { return this.openingAiring; }

  setChannels(channels: readonly Channel[]) {
    if (channels === this.channels) return;
    const previous = this.channels;
    const oldIndex = this.index;
    const first = Math.floor(this.y / this.rowHeight);
    const selectedOnScreen = oldIndex >= first && oldIndex * this.rowHeight < this.y + this.body;
    this.channels = channels;
    let indexed = channelIndexes.get(channels);
    if (!indexed) {
      indexed = new Map(channels.map((channel, index) => [channel.id, index]));
      channelIndexes.set(channels, indexed);
    }
    this.lineup = indexed;
    const indexOf = (id: string) => this.lineup.get(id);
    this.index = Math.max(0, restoredGuideRow(previous, oldIndex, channels.length, indexOf));
    const anchor = selectedOnScreen ? oldIndex : first;
    const next = selectedOnScreen ? this.index : restoredGuideRow(previous, first, channels.length, indexOf);
    const shift = (Math.max(0, next) - anchor) * this.rowHeight;
    this.y += shift;
    const oldChannel = previous[oldIndex];
    if (oldChannel && !this.lineup.has(oldChannel.id)) this.stop();
    if (this.targetY !== undefined) this.targetY += shift;
    if (this.glide) this.glide.position += this.index - oldIndex;
    this.layout();
  }

  setData(data: Data) {
    if (this.data === data) return;
    const before = this.data;
    const oldOrigin = this.origin;
    this.data = data;
    if (before) {
      const delta = oldOrigin - this.origin;
      this.minute += delta;
      this.x = (this.x / before.scale + delta) * data.scale;
      if (this.targetX !== undefined) this.targetX = (this.targetX / before.scale + delta) * data.scale;
      if (this.requested !== undefined) this.requested += delta;
      if (this.pendingStep !== undefined) this.pendingStep += delta;
      this.y *= data.row / before.row;
    }
    const drawings = new Map(data.drawings.map(row => [row.channelId, row]));
    for (const row of data.rows) {
      const drawing = drawings.get(row.id);
      if (!drawing) continue;
      const next = mergeRow(this.rows.get(row.id), row, drawing, this.origin, data.scale, data.loadedRanges);
      this.rows.delete(row.id);
      this.rows.set(row.id, next);
    }
    while (this.rows.size > ROW_CACHE) this.rows.delete(this.rows.keys().next().value!);
    if (this.pendingStep !== undefined && this.available(this.pendingStep)) {
      this.minute = this.pendingStep;
      this.pendingStep = this.requested = undefined;
      this.followTime();
    }
    this.layout();
  }

  resize(width: number, height: number, textScale = this.textScale) {
    const row = this.rowHeight;
    this.textScale = textScale;
    const rowRatio = this.rowHeight / row;
    this.y *= rowRatio;
    if (this.targetY !== undefined) this.targetY *= rowRatio;
    this.width = width;
    this.height = height;
    this.layout();
  }

  setCommand(command: NativeGuideProps['command']) {
    if (command.serial === this.serial) return false;
    this.serial = command.serial;
    this.command = command;
    if (!command.retainPosition) {
      this.openingAiring = false;
      this.stop();
    }
    this.layout();
    return true;
  }

  private layout() {
    const command = this.command;
    if (command && this.width > 0 && this.height > 0 && this.data && this.channel) {
      this.command = undefined;
      if (!command.retainPosition || !this.positioned) {
        this.index = this.lineup.get(command.channel) ?? this.index;
        const delta = command.startsAt === undefined ? 0 : command.startsAt / MINUTE - this.origin;
        this.minute = command.minute + delta;
        this.x = command.left === undefined
          ? this.minute * this.scale - this.timeline / 3
          : (command.left + delta) * this.scale;
        this.y = Math.max(0, command.topRow ?? this.index - 1) * this.rowHeight;
        this.positioned = true;
        this.openingAiring = command.openOnAiring === true;
      } else if (command.restoreSelection) {
        const index = this.lineup.get(command.channel);
        if (index !== undefined) {
          const delta = command.startsAt === undefined ? 0 : command.startsAt / MINUTE - this.origin;
          this.select(index, command.minute + delta);
        }
      }
    }
    this.minute = this.boundMinute(this.minute);
    this.landOnAiring();
    this.x = clamp(this.x, this.maxX);
    this.y = clamp(this.y, this.maxY);
  }

  private landOnAiring() {
    if (!this.openingAiring) return;
    if (!this.cell()) {
      if (this.pending(this.index, this.minute) && !this.unavailable(this.index, this.minute)) return;
      const next = this.channels.findIndex((channel, index) => this.rows.has(channel.id) && this.cell(index));
      if (next >= 0) {
        this.index = next;
        const rowTop = next * this.rowHeight;
        if (rowTop < this.y || rowTop + this.rowHeight > this.y + this.body) {
          this.y = Math.max(0, next - 1) * this.rowHeight;
        }
      } else {
        const { first, last } = this.window();
        for (let i = first; i < last; i++) {
          if (this.pending(i, this.minute) && !this.unavailable(i, this.minute)) return;
        }
      }
    }
    this.openingAiring = false;
  }

  channelFailure(channel: Channel): GuideChannelFailure | undefined {
    const { failing } = channel;
    const statuses = this.data?.channelFailures;
    return failing && statuses && Object.hasOwn(statuses, failing) ? statuses[failing] : undefined;
  }

  favourite(channel: Channel, row = this.rows.get(channel.id)): boolean {
    return row?.favourite ?? channel.favourite;
  }

  private boundMinute(minute: number) { return clamp(minute, Math.max(0, (this.data?.minutes ?? 0) - 0.01)); }

  private available(minute: number) {
    const absolute = minute + this.origin;
    const row = this.channel && this.rows.get(this.channel.id);
    return minute === this.boundMinute(minute) && !!row && (covers(row.coverage, absolute) || !!this.cell(this.index, minute));
  }

  cell(index = this.index, minute = this.minute) {
    const row = this.channels[index] && this.rows.get(this.channels[index]!.id);
    if (!row) return;
    const at = minute + this.origin;
    for (let i = firstEndingAfter(row.ends, at); i < row.cells.length; i++) {
      const cell = row.cells[i]!;
      if (cell.from > at) break;
      if (cell.to > at) return cell;
    }
  }

  indexOf(channel: string) { return this.lineup.get(channel); }

  pending(index: number, from: number, to = from + 0.000001) {
    const row = this.channels[index] && this.rows.get(this.channels[index]!.id);
    return !row || !covers(row.coverage, from + this.origin, to + this.origin);
  }

  unavailable(index: number, minute: number) {
    const row = this.channels[index] && this.rows.get(this.channels[index]!.id);
    return !!row && covers(row.unavailable, minute + this.origin);
  }

  gap(index: number, minute: number) {
    const row = this.channels[index] && this.rows.get(this.channels[index]!.id);
    if (!row?.listed || this.pending(index, minute) || this.unavailable(index, minute)) return;
    const next = firstEndingAfter(row.ends, minute + this.origin);
    const from = Math.max(0, (row.ends[next - 1] ?? this.origin) - this.origin);
    const to = (row.cells[next]?.from ?? this.origin + (this.data?.minutes ?? 0)) - this.origin;
    if (from <= minute && minute < to) return { from, to };
  }

  select(index: number, minute: number) {
    this.openingAiring = false;
    this.index = clamp(index, Math.max(0, this.channels.length - 1));
    this.minute = this.boundMinute(minute);
  }

  scroll(x: number, y: number) {
    this.openingAiring = false;
    this.stop();
    this.x = clamp(x, this.maxX);
    this.y = clamp(y, this.maxY);
  }

  wheel(dx: number, dy: number) {
    this.openingAiring = false;
    if (dx) this.targetX = clamp((this.targetX ?? this.x) + dx, this.maxX);
    if (dy) this.targetY = clamp((this.targetY ?? this.y) + dy, this.maxY);
  }

  keyDown(key: Direction, now: number) {
    if (!this.channel || this.glide?.key === key) return;
    this.stop();
    this.openingAiring = false;
    const direction = key === 'ArrowUp' || key === 'ArrowLeft' || key === 'PageUp' ? -1 : 1;
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const cell = this.cell();
      const next = cell ? (direction > 0 ? cell.to : cell.from - 0.01) - this.origin : this.minute + direction * 60;
      if (this.available(next)) this.minute = next;
      else this.pendingStep = this.requested = next;
      this.followTime();
    } else {
      this.index = clamp(this.index + direction * (key.startsWith('Page') ? 6 : 1), this.channels.length - 1);
      this.targetY = bandOffset(this.index * this.rowHeight, this.rowHeight, this.y, this.body, this.channels.length * this.rowHeight);
      // An explicit press takes effect on this frame, including at the viewport edge.
      this.y = Math.max(Math.min(this.y, this.index * this.rowHeight),
        Math.min(this.maxY, (this.index + 1) * this.rowHeight - this.body));
    }
    if (!key.startsWith('Page')) this.glide = { key, frame: now + HOLD, position: this.index };
  }

  keyUp(key?: string) {
    if (key === undefined || this.glide?.key === key) this.glide = undefined;
  }

  stop() {
    this.glide = undefined;
    this.targetX = undefined;
    this.targetY = undefined;
    this.pendingStep = undefined;
    this.requested = undefined;
  }

  private followTime() {
    const at = this.minute * this.scale;
    this.x = clamp(Math.max(at - this.timeline + 1, Math.min(at, this.x)), this.maxX);
    this.targetX = bandOffset(at, 1, this.x, this.timeline, (this.data?.minutes ?? 0) * this.scale);
  }

  advance(now: number, elapsed: number) {
    const hold = this.glide;
    if (hold && now > hold.frame) {
      const step = Math.min(50, now - hold.frame) / 1000;
      hold.frame = now;
      this.targetX = this.targetY = undefined;
      if (hold.key === 'ArrowLeft' || hold.key === 'ArrowRight') {
        this.pendingStep = undefined;
        const direction = hold.key === 'ArrowLeft' ? -1 : 1;
        const next = this.boundMinute(this.minute + direction * MINUTES_PER_SECOND * step);
        this.x = clamp(this.x + (next - this.minute) * this.scale, this.maxX);
        this.minute = next;
        const ahead = this.boundMinute(next + direction * 150);
        this.requested = this.available(ahead) ? undefined : ahead;
      } else {
        const direction = hold.key === 'ArrowUp' ? -1 : 1;
        const previous = hold.position;
        hold.position = clamp(previous + direction * ROWS_PER_SECOND * step, this.channels.length - 1);
        this.index = Math.round(hold.position);
        this.y = clamp(this.y + (hold.position - previous) * this.rowHeight, this.maxY);
      }
    }
    const settle = (at: number, target: number) => this.data?.web?.still ? target
      : target + (at - target) * Math.exp(-elapsed / 30);
    if (this.targetX !== undefined) {
      this.x = settle(this.x, this.targetX);
      if (Math.abs(this.x - this.targetX) < 0.2) { this.x = this.targetX; this.targetX = undefined; }
    }
    if (this.targetY !== undefined) {
      this.y = settle(this.y, this.targetY);
      if (Math.abs(this.y - this.targetY) < 0.2) { this.y = this.targetY; this.targetY = undefined; }
    }
  }

  window(): Window {
    const first = Math.floor(this.y / this.rowHeight);
    return { first, last: Math.min(this.channels.length, Math.ceil((this.y + this.body) / this.rowHeight)),
      from: Math.floor(this.x / this.scale), to: Math.ceil((this.x + this.timeline) / this.scale),
      channel: this.channels[first]?.id, requestedMinute: this.requested };
  }
}
