import type { Focusable } from './escape';
import { mayRetryOpeningFocus, openingFocusPriority, openingWindowOpen, takesOpeningFocus } from './route-focus-policy';

export interface RouteFocus {
  /** A press button of the route was drawn. */
  offer(target: Focusable, action: string, titlePrimary?: boolean, request?: () => void, attached?: () => boolean): void;
  /** The primary button finished its first layout. */
  primaryLaidOut(target: Focusable, titlePrimary?: boolean, attached?: () => boolean): void;
  /** Something in the route took focus. */
  focused(target?: Focusable): void;
  /** A detail action took ownership of focus. */
  claim(): void;
  /** The viewer asked for the content again: what arrives now takes focus as in a route that opens. */
  reopen(): void;
}

type Cancel = () => void;

interface FocusEnvironment {
  autonomousFocus?: boolean;
  move(target: Focusable, opened: number): void;
  /** Takes a request that has to wait: a notice over the page has the focus. */
  defer?(request: () => void): boolean;
  viewerMovedSince(opened: number): boolean;
  pressedSince(opened: number): boolean;
  activeElement(): unknown;
  whenLaidOut(target: Focusable, titlePrimary: boolean, ready: () => void): void;
  now?: () => number;
  schedule?: (ms: number, callback: () => void) => Cancel;
}

function after(ms: number, callback: () => void): Cancel {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
}

/** A late title or hero can still offer its opening action within this window. */
const OPENING_MS = 5000;
/** Give a play action a chance to arrive before taking the first content action. */
const PRIMARY_WAIT_MS = 500;
/** Retry a focus request after the opening motion has settled. */
const SETTLED_MS = 700;

export function firstFocus({
  move, defer, viewerMovedSince, pressedSince, activeElement, whenLaidOut, autonomousFocus = true, now = Date.now, schedule = after,
}: FocusEnvironment): RouteFocus {
  let opened = now();
  let deadline = opened + OPENING_MS;
  let settled = false;
  let priority = 0;
  let requested: Focusable | undefined;
  let focused: Focusable | undefined;
  let titleRequest = false;
  let layoutTarget: Focusable | undefined;
  let retry: Cancel | undefined;
  let fallback: Cancel | undefined;
  const open = (titlePrimary = false) => !settled && (titlePrimary || openingWindowOpen(now(), deadline, priority));
  const settle = () => {
    settled = true;
    fallback?.();
    retry?.();
  };
  const focus = (target: Focusable, rank: number, titlePrimary: boolean, attached: () => boolean,
    fromLayout = false, place = () => move(target, opened)) => {
    const request = () => { if (!defer?.(place)) place(); };
    if (!attached() || !open(titlePrimary) || !takesOpeningFocus(rank, priority, viewerMovedSince(opened))) return;
    priority = rank;
    titleRequest = titlePrimary;
    if (fromLayout && !titlePrimary) layoutTarget = target;
    retry?.();
    requested = target;
    request();
    // A route that opens with a motion (the title card fades and rises in) cannot take focus while
    // it is still all but transparent: the engine refuses it and falls back to whatever it likes
    // (the card's close button). Asked again once the motion has settled, unless the viewer has
    // pressed something meanwhile.
    if (settled || requested !== target) return;
    const openingTarget = activeElement();
    retry = schedule(SETTLED_MS, () => {
      if (!attached()) return;
      // A native focus guide can choose a season after Play has already taken focus.
      // Keep the primary request through that automatic handoff until the opening settles.
      const focusChanged = activeElement() !== openingTarget || (titlePrimary && focused === target);
      if (mayRetryOpeningFocus(viewerMovedSince(opened), focusChanged)) request();
    });
  };
  // Measured once laid out; a control off the first screen is passed over.
  const tryFocus = (target: Focusable, rank: number, titlePrimary: boolean, attached: () => boolean, request?: () => void) => {
    whenLaidOut(target, titlePrimary, () => focus(target, rank, titlePrimary, attached, false, request));
  };
  return {
    offer(target, action, titlePrimary = false, request, attached = () => true) {
      const rank = openingFocusPriority(action, titlePrimary);
      if (!open(titlePrimary) || rank <= priority) return;
      if (action === 'play' || titlePrimary) {
        tryFocus(target, rank, titlePrimary, attached, request);
        return;
      }
      if (fallback) return;
      fallback = schedule(PRIMARY_WAIT_MS, () => tryFocus(target, rank, false, attached, request));
    },
    primaryLaidOut(target, titlePrimary = false, attached = () => true) {
      focus(target, openingFocusPriority('play', titlePrimary), titlePrimary, attached, true);
    },
    focused(target) {
      focused = target;
      if ((!autonomousFocus && target !== requested) || (target && target === layoutTarget) || pressedSince(opened)) settle();
      if (target && target === requested && !titleRequest) {
        requested = undefined;
        retry?.();
      }
    },
    claim: settle,
    reopen() {
      settle();
      opened = now();
      deadline = opened + OPENING_MS;
      settled = false;
      priority = 0;
      requested = focused = layoutTarget = undefined;
      titleRequest = false;
      retry = fallback = undefined;
    },
  };
}
