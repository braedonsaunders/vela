import { entersLetterStrip } from './widgets/library/jump-model';
import { rowOf, type GridCard, type GridFocus, type GridKey, type GridShape, type GridTarget } from './grid-focus';
import { latestFocusFrame } from './focus-frame';

export const GRID_INTENT = 'vela-grid-intent';
export const GRID_POSITION = 'vela-grid-position';
const REPEAT_MOUNT_INTERVAL_MS = 175;
/** React Native drops a focus request that reaches Android before its card is built (it tries once more,
 * then says nothing). A request without an answer is made again after these. */
const REQUEST_AGAIN_MS = [50, 100, 200, 400];

/** One step from `target`. Left and Right step along the row in the grid's layout direction: with
 * `rtl` (columns laid out from the right) Left steps forward and Right back. */
export function stepGridIntent(target: GridTarget, direction: string, shape: GridShape, rtl = false): GridTarget {
  switch (rtl && direction === 'left' ? 'right' : rtl && direction === 'right' ? 'left' : direction) {
    case 'up': return { ...target, row: Math.max(0, target.row - 1) };
    case 'down': return { ...target, row: shape.more ? target.row + 1 : Math.min(target.row + 1, rowOf(shape.total - 1, shape.columns)) };
    case 'left': return { ...target, column: Math.max(0, target.column - 1) };
    case 'right': return { ...target, column: Math.min(shape.columns - 1, target.column + 1) };
    default: return target;
  }
}

export interface GridIntentWindow {
  center: number;
  /** Keep the focused and requested cells if they lie outside the viewport. */
  anchor?: number;
  destination?: number;
}

export function gridIntentIndices({ center, anchor, destination }: GridIntentWindow, columns: number, total: number): number[] {
  const first = Math.max(0, center - 2) * columns;
  const end = Math.min(total, (center + 2) * columns);
  const cells = Array.from({ length: Math.max(0, end - first) }, (_, i) => first + i);
  for (const index of [anchor, destination]) {
    if (index !== undefined && index < total && !cells.includes(index)) cells.push(index);
  }
  return cells.sort((a, b) => a - b);
}

/** The directional cursor can advance while native focus still waits. Only its latest cell enters
 * the urgent render. Once the focus is confirmed and input is quiet, draw around it normally. */
export interface GridIntentFocus extends GridFocus {
  /** One request for this card's focus: asked of native focus now, or once its rows are drawn.
   * False only when the grid has no such card. Asking again re-issues a request native focus never
   * answered; once any card takes focus (this one, or another by the viewer) the request is spent
   * and later asks do nothing until `drop`. */
  request(index: number): boolean;
  /** Forget the request: a card that mounts later is not focused. */
  drop(): void;
  /** Focus has landed (or the viewer pressed a key) since the request: nothing more to retry. */
  answered(): boolean;
}

export function gridIntentFocus(options: {
  axis?: 'horizontal';
  /** The viewer left a row's last card end-ward (the host's `gridExit`); answers whether focus went. */
  exit?(): boolean;
  window(value: GridIntentWindow, background: boolean): void;
  page?(): void;
  later(run: () => void): void;
  afterMount(run: () => void): void;
  afterDelay(run: () => void, ms: number): void;
  now(): number;
  whenQuiet(run: () => void): void;
  trace?: (event: string, value: number) => void;
}): GridIntentFocus {
  let shape: GridShape = { columns: 1, shown: 0, total: 0 };
  const cards = new Map<number, GridCard>();
  const tags = new Map<number, number>();
  // A buffered event can reach JS after Fabric recycled its source view.
  const recentTags = new Map<number, number>();
  let pending: GridTarget | null = null;
  let focused: number | undefined;
  /** The focused card itself: its place changes when titles come, go or move in front of it. */
  let focusedCard: GridCard | undefined;
  let focusEpoch = 0;
  let inputEpoch = 0;
  let requested: number | undefined;
  let requests = 0;
  /** A card that never took focus: the next press goes past it. */
  let refused: GridCard | undefined;
  // The caller's one-shot request (request/drop): its card, and whether focus has landed since.
  let ask: { index: number; spent: boolean; answered?: boolean } | undefined;
  const spendAsk = (answered = true) => {
    if (!ask || ask.spent) return;
    ask.spent = true;
    ask.answered = answered;
    if (pending && indexFor(pending) === ask.index) pending = null;
    if (requested === ask.index) requested = undefined;
  };
  let pageAt: number | undefined;
  let window: GridIntentWindow = { center: 0 };
  let repeatDirection: string | undefined;
  let lastPreparation = -Infinity;
  let repeatTimer = false;

  const indexFor = ({ row, column }: GridTarget): number | undefined => {
    const start = row * shape.columns;
    return start >= shape.total ? undefined : Math.min(start + column, shape.total - 1);
  };
  const renderWindow = (center: number, anchor?: number, destination?: number, background = false) => {
    if (options.axis === 'horizontal') {
      if (destination === undefined || destination === window.destination) return false;
      window = { center: 0, destination };
      options.window(window, false);
      return true;
    }
    const outside = (index: number | undefined) => {
      if (index === undefined) return undefined;
      const row = rowOf(index, shape.columns);
      return row < center - 2 || row > center + 1 ? index : undefined;
    };
    const next = { center, anchor: outside(anchor), destination: outside(destination) };
    if (next.center === window.center && next.anchor === window.anchor && next.destination === window.destination) return false;
    window = next;
    options.trace?.('window', next.destination ?? center * shape.columns);
    options.window(window, background);
    return true;
  };
  const nextPage = () => {
    if (!shape.more || pageAt === shape.total) return;
    pageAt = shape.total;
    options.trace?.('page', shape.total);
    options.page?.();
  };
  const fill = () => {
    const version = inputEpoch;
    options.whenQuiet(() => {
      if (version === inputEpoch && !pending && focused !== undefined) {
        const row = rowOf(focused, shape.columns);
        if (window.destination !== undefined || window.anchor !== undefined || Math.abs(row - window.center) >= 2) {
          renderWindow(row, undefined, undefined, true);
        }
        if (row + 3 >= rowOf(shape.total - 1, shape.columns)) nextPage();
      }
    });
  };
  const apply = () => {
    const target = pending;
    // Keep the native handoff intact until it acknowledges focus. More key-downs still update the
    // logical destination and the acknowledgment will service the latest value.
    if (!target || requested !== undefined) return;
    options.trace?.('plan', target.row);
    const index = indexFor(target);
    if (index === undefined) {
      // Expanding the catalogue can commit a new grid while native focus is being handed off.
      // Fetch urgently only if the desired card actually needs more data.
      nextPage();
      return;
    }
    if (index === focused) {
      pending = null;
      fill();
      return;
    }
    const card = cards.get(index);
    if (!card) {
      const now = options.now();
      const remaining = REPEAT_MOUNT_INTERVAL_MS - (now - lastPreparation);
      // A held direction can generate several inputs within one expensive native mount.
      // Draw the most recent destination at the next opportunity and flush it on release.
      if (repeatDirection !== undefined && remaining > 0) {
        if (!repeatTimer) {
          repeatTimer = true;
          options.afterDelay(() => {
            repeatTimer = false;
            apply();
          }, remaining);
        }
        return;
      }
      if (renderWindow(window.center, focused, index)) lastPreparation = now;
      return;
    }
    requestFocus(index, card);
  };
  const requestFocus = (index: number, card: GridCard, again = 0) => {
    const request = ++requests;
    requested = index;
    options.trace?.('request', index);
    if (card.requestTVFocus) card.requestTVFocus();
    else card.focus?.();
    options.afterDelay(() => {
      if (requested !== index || request !== requests) return;
      if (again + 1 < REQUEST_AGAIN_MS.length) { requestFocus(index, card, again + 1); return; }
      // Nobody answered, or the card had native focus all along. The host keeps every press for this
      // row, so the next one starts from where native focus is.
      requested = undefined;
      pending = null;
      focused = focusedCard = undefined;
      refused = card;
    }, REQUEST_AGAIN_MS[again]!);
  };
  const frame = latestFocusFrame(options.later, apply);
  const schedule = () => frame.request(undefined);
  return {
    shape(next) {
      const reset = next.columns !== shape.columns || next.total < shape.total;
      if (shape.total !== next.total) options.trace?.('items', next.total);
      shape = next;
      if (reset) {
        pending = null;
        requested = undefined;
        pageAt = undefined;
        renderWindow(focused === undefined ? 0 : rowOf(focused, shape.columns));
      }
      if (pending) {
        if (!shape.more) pending = { ...pending, row: Math.min(pending.row, rowOf(shape.total - 1, shape.columns)) };
        schedule();
      }
    },
    register(index, card, tag) {
      cards.set(index, card);
      // Native focus stays on a card whose place in the list changes, and reports nothing.
      if (card === focusedCard && focused !== undefined && focused !== index) {
        focused = index;
        pending = null;
        requested = undefined;
      }
      if (tag !== null) tags.set(tag, index);
      if (pending && indexFor(pending) === index) {
        options.trace?.('register', index);
        options.afterMount(apply);
      }
      return () => {
        if (cards.get(index) !== card) return;
        cards.delete(index);
        if (requested === index) requested = undefined;
        if (tag !== null && tags.get(tag) === index) {
          tags.delete(tag);
          recentTags.set(tag, index);
          if (recentTags.size > 64) recentTags.delete(recentTags.keys().next().value!);
        }
      };
    },
    focused(index) {
      // Focus landed: the caller's request is answered, or the viewer went elsewhere first.
      spendAsk();
      focused = index;
      focusedCard = cards.get(index);
      refused = undefined;
      focusEpoch++;
      options.trace?.('focused', index);
      if (index === requested) requested = undefined;
      if (pending && indexFor(pending) === index && requested === undefined) pending = null;
      if (shape.total <= 100) nextPage();
      if (pending) schedule();
      else fill();
    },
    blurred(index) {
      const version = focusEpoch;
      options.later(() => {
        if (focused !== index || version !== focusEpoch) return;
        focused = undefined;
        focusedCard = undefined;
        if (requested === undefined) pending = null;
      });
    },
    key(event: GridKey) {
      if (event.eventKeyAction === 1 && repeatDirection !== undefined && repeatDirection === event.eventType) {
        repeatDirection = undefined;
        options.afterMount(apply);
      }
      if (event.eventKeyAction !== 0) return false;
      const from = event.focusTag === undefined ? undefined : tags.get(event.focusTag) ?? recentTags.get(event.focusTag);
      if (event.gridExit) {
        if (from === undefined || !event.directionPress || !entersLetterStrip(event.directionPress)) return false;
        repeatDirection = undefined;
        pending = null;
        return options.exit?.() ?? false;
      }
      if (!event.gridIntent || from === undefined || !shape.total) {
        repeatDirection = undefined;
        pending = null;
        return false;
      }
      repeatDirection = event.repeatCount ? event.eventType : undefined;
      spendAsk();
      if (focused === undefined) {
        focused = from;
        focusedCard = cards.get(from);
      }
      const base = pending ?? { row: rowOf(focused, shape.columns), column: focused % shape.columns };
      const step = (at: GridTarget) => stepGridIntent(at, event.eventType ?? '', shape, !!event.gridRtl);
      let target = step(base);
      const index = refused && indexFor(target);
      if (index !== undefined && cards.get(index) === refused) target = step(target);
      if (target === base) return false;
      inputEpoch++;
      pending = target;
      options.trace?.('key', target.row);
      schedule();
      return true;
    },
    request(index) {
      if (index < 0 || index >= shape.total) return false;
      if (ask?.spent) return true;
      if (index === focused) {
        ask = { index, spent: true, answered: true };
        return true;
      }
      inputEpoch++;
      repeatDirection = undefined;
      ask = { index, spent: false };
      // An earlier request native focus never answered is issued again, not waited on.
      requested = undefined;
      pending = { row: rowOf(index, shape.columns), column: index % shape.columns };
      // An undrawn card draws first and is asked for once it mounts (register).
      if (!cards.has(index)) schedule();
      else apply();
      return true;
    },
    drop() {
      spendAsk(false);
      ask = undefined;
    },
    answered: () => !!ask?.answered,
    get pending() { return pending; },
  };
}
