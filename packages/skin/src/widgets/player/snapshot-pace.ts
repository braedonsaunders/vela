import { markerAt } from '@vela/core';
import { fallbackUpNextDue, UP_NEXT_LEAD_MAX_SECONDS } from './up-next-model';
// How often the player chrome redraws for the engine's snapshots. The engine reports four times a
// second while it plays, and each report redrew the whole chrome (its buttons, icons and menus):
// on a TV box that kept the JS thread busy enough that the remote's presses waited. What the
// viewer reads off the clock (the timeline, the elapsed and remaining time) moves in whole seconds,
// so a report that only moves the clock is drawn at most once a second; any other change (playing
// or paused, waiting, a seek, tracks, a failure) is drawn as it arrives, as is the first report
// where the fallback Up Next card is due. The session still hands
// every report to core and keeps the latest position for its own logic.
import type { Snapshot } from '@vela/player-api';

/** Snapshot fields that change as the media plays, without anything the viewer did or should see at once. */
export const CLOCK_FIELDS: readonly (keyof Snapshot)[] = [
  'position', 'duration', 'playable', 'localSeekRanges', 'bufferAheadSeconds', 'loadProgress', 'throughputHistory',
  'throughputBps', 'directBody', 'receivedMediaBytes', 'currentBitrateBps', 'requiredBandwidthBps', 'droppedFrames', 'totalFrames',
  'diagnostics', 'live',
];

/** What React Native's event adds to a native view's report: never a fact. */
const EVENT_FIELDS = ['timeStamp', 'target'];

/** The clock's redraw interval while nothing else changes. */
export const CLOCK_REDRAW_MS = 1000;

const TICK_FIELDS = new Set<string>([...CLOCK_FIELDS, ...EVENT_FIELDS]);

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) if (!sameValue(left[key], right[key])) return false;
  for (const key of Object.keys(right)) if (right[key] !== undefined && !Object.hasOwn(left, key)) return false;
  return true;
}

/** Compare the engine's JSON-shaped facts without copying or serializing a new object each tick. */
export function sameSnapshotFacts(a: Snapshot, b: Snapshot): boolean {
  // A delivery change can show or clear a notice even while the controls are hidden.
  if (a.live?.delivery !== b.live?.delivery || a.live?.reconnecting !== b.live?.reconnecting ||
    a.live?.canCatchUp !== b.live?.canCatchUp || (a.live?.edgeSeconds == null) !== (b.live?.edgeSeconds == null)) return false;
  const left = a as unknown as Record<string, unknown>, right = b as unknown as Record<string, unknown>;
  for (const key of Object.keys(left)) {
    if (!TICK_FIELDS.has(key) && !sameValue(left[key], right[key])) return false;
  }
  for (const key of Object.keys(right)) {
    if (!TICK_FIELDS.has(key) && right[key] !== undefined && !Object.hasOwn(left, key)) return false;
  }
  // AVPlayer's advertised peak can identify a new HLS variant before its dimensions change.
  return b.backend !== 'aether-hls' || (a.currentBitrateBps ?? null) === (b.currentBitrateBps ?? null);
}

export interface Paced { facts: Snapshot; at: number }

interface UpNextPacing {
  plan: Parameters<typeof fallbackUpNextDue>[0];
  shown: Snapshot | null;
  countdownSeconds: number;
}

/** What to remember if `next` should be drawn now, given what was last drawn (null: nothing
 * yet), else null: the report waits for the clock's next redraw. */
export function paceSnapshot(last: Paced | null, next: Snapshot, now: number, redrawMs = CLOCK_REDRAW_MS,
  upNext?: UpNextPacing): Paced | null {
  if (!last || !sameSnapshotFacts(last.facts, next)) return { facts: next, at: now };
  if (now - last.at >= redrawMs || (upNext && fallbackUpNextDue(upNext.plan, next, upNext.countdownSeconds) &&
    !fallbackUpNextDue(upNext.plan, upNext.shown, upNext.countdownSeconds))) {
    return { facts: last.facts, at: now };
  }
  return null;
}

/** The clock's redraw interval while the chrome rests out of sight on a title (nothing of it shows the clock). */
export const QUIET_CLOCK_REDRAW_MS = 10_000;

/**
 * How often the clock is drawn. While the chrome stands (or a menu or the info card shows), every second.
 * While it rests over a title, only what appears at a position is drawn from the clock: a skip button inside
 * an intro or credits range, the end of the title. So: every second within reach of a skip range (or inside
 * one) or of the end, otherwise every QUIET_CLOCK_REDRAW_MS. A healthy live edge can also rest.
 * A changing delay or archive picture keeps every second for notices and timed overlays.
 */
export function clockRedrawMs(watch: { quiet: boolean; live: boolean; liveClock?: boolean; position: number; duration: number | null;
  markers?: readonly { startSeconds: number; endSeconds: number }[]; rate?: number }): number {
  if (!watch.quiet || watch.liveClock) return CLOCK_REDRAW_MS;
  if (watch.live) return QUIET_CLOCK_REDRAW_MS;
  const reach = QUIET_CLOCK_REDRAW_MS / 1000 + 1;
  const near = (seconds: number) => seconds - watch.position <= reach && watch.position - seconds <= 1;
  const inside = (m: { startSeconds: number; endSeconds: number }) => watch.position >= m.startSeconds - 1 && watch.position <= m.endSeconds + 1;
  if (watch.markers?.some(m => inside(m) || near(m.startSeconds) || near(m.endSeconds))) return CLOCK_REDRAW_MS;
  // A quiet redraw covers more of the title at a faster rate, so the end window widens with it.
  const endReach = QUIET_CLOCK_REDRAW_MS / 1000 * Math.max(1, watch.rate ?? 1) + 1;
  if (watch.duration && watch.duration - watch.position <= UP_NEXT_LEAD_MAX_SECONDS + endReach) return CLOCK_REDRAW_MS;
  return QUIET_CLOCK_REDRAW_MS;
}

/** The report to draw: `next`'s clock over the drawn report's facts, when its facts are the same (`same`),
 * so that what is derived from them (track lists, the quality menu, the info card's format lines) keeps
 * its identity and is not worked out again every second. */
export function withClock(drawn: Snapshot | null, next: Snapshot, same: boolean): Snapshot {
  if (!drawn || !same) return next;
  const shown = { ...drawn } as Record<string, unknown>;
  const source = next as unknown as Record<string, unknown>;
  for (const key of CLOCK_FIELDS) {
    if (key in source) shown[key] = source[key];
    else delete shown[key];
  }
  return shown as unknown as Snapshot;
}

/** Whether a clock-only report would draw anything new: a paused title still reports four times a second
 * with the same clock, and a redraw of the standing chrome for it changes nothing. The position, the
 * duration and the buffered ranges are what the clock draws (the info card's figures move with them). */
export function clockMoved(drawn: Snapshot | null, next: Snapshot): boolean {
  if (!drawn || drawn.position !== next.position || drawn.duration !== next.duration || drawn.live || next.live) return true;
  const a = drawn.playable ?? [], b = next.playable ?? [];
  return a.length !== b.length || a.some((range, i) => range.start !== b[i]!.start || range.end !== b[i]!.end);
}

/** Native transport draws the clock itself. React still needs the edges that change a card or action. */
export function nativeClockMoved(shown: Snapshot | null, next: Snapshot,
  markers: Parameters<typeof markerAt>[0], upNext?: UpNextPacing, chapters?: readonly { startSeconds: number }[]): boolean {
  if (!shown || shown.duration !== next.duration) return true;
  if (next.state !== 'playing') return clockMoved(shown, next);
  if (markerAt(markers, shown.position) !== markerAt(markers, next.position)) return true;
  const before = Math.min(shown.position, next.position);
  const after = Math.max(shown.position, next.position);
  if (chapters?.some(chapter => chapter.startSeconds > before && chapter.startSeconds <= after)) return true;
  return !!upNext && fallbackUpNextDue(upNext.plan, next, upNext.countdownSeconds) !==
    fallbackUpNextDue(upNext.plan, shown, upNext.countdownSeconds);
}
