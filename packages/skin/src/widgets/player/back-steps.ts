// The Back hand-off's steps, on a host that reports press facts (Apple TV). Pure but for one timer.
//
// Back with the controls up keeps them, mounted and focusable, until the picture is granted focus
// (hand-off.ts). A Left or Right that begins on one of those controls in that window and ends normally
// is the first step, as if it had begun on the picture (the maintainer's ruling on #160: Back, Right, Right
// from 0:31 gives 0:51). The window is bound by the scope's facts in delivered order, which is the native
// order of the presses, never by time: it opens at a Menu end that hides the controls (the chrome's Back
// action is `controls` then) and takes presses that begin after it, on a control (not the picture, whose
// presses step already, and not an unknown origin), until the picture is granted or the hand-off is
// abandoned. A Left or Right that began while Menu was still down is ordinary navigation. The hand-off and
// its Menu end may reach this reducer in either order: a hand-off that starts first waits for the Menu end;
// on the scoped path (back-holds.ts) the Menu end carries out the Back right after the window opens
// (`menuActed` closes a window the Back did not hand off); elsewhere a window whose Menu end found no
// hand-off closes at the next arrow key event.
//
// Each window press's own `ended` makes a step due, kept in press order. keys.ts takes them once the
// picture was granted and the controls have hidden, through the ordinary picture step (windowStepEvent:
// the same seek and timeline reveal, the picture kept); one that ends later steps at once while the
// picture is kept, and not at all otherwise. Nothing steps for `cancelled`, `reset`, a press React
// Native turned into a long press, an abandoned hand-off, or after a reset (teardown, a new title, the
// background).
//
// Key events. React Native delivers them on another channel than the facts, so one can arrive before the
// fact of its press, or before the Menu end that opened the window. While the answer is open (a Menu press
// of this scope is down by its facts, or the window is open and the picture not granted yet) every key
// event is held, in arrival order. A completed Left or Right is paired with the earliest press of its
// direction that began while the answer was open and has no key event yet, told apart by the control the
// key event names (React Native's `focus`, see `pair`): a window press's is swallowed (keys.ts, idle.ts and
// the timeline all ask, with the same answer), so nothing else steps, repeats or wakes for it; any other's
// is let go. Held events go back (onRelease) in arrival order as soon as the ones before them are decided;
// once the answer closes the undecided ones are ordinary, and none is held longer than HOLD_MS. The pairing
// candidates go when they are paired, when the answer closes (presses outside the window), when the window
// goes, at a reset, and HOLD_MS after a press ended without its key event (it may never come).
import type { PlayerPressFact } from '../../tv-focus';
import { PICTURE_TEST_ID } from './remote-actions';

type Direction = -1 | 1;
export interface KeyEvent { eventType: string; eventKeyAction?: number; focus?: string }
/** A Left or Right press that began while the answer was open; `window`: it counts for the window. */
interface Press { id: number; direction: Direction; origin: string; window: boolean; long: boolean; keyed: boolean; done: boolean; claimed: boolean }
interface Held { event: KeyEvent; swallow: boolean | null }

export const UNKNOWN_ORIGINS = new Set(['', 'none', 'player-chrome', PICTURE_TEST_ID]);
/** The longest a key event waits for its press to be known (the hand-off grants well within it). */
export const HOLD_MS = 1500;

function direction(type: string): Direction | null {
  return type === 'right' || type === 'longRight' ? 1 : type === 'left' || type === 'longLeft' ? -1 : null;
}

/** An owned Menu press that opened native's arrow window: its generation (`claim`) and id. */
export interface HandOffPress { claim: number; id: number }

export interface BackSteps {
  /** A press fact, with whether a Back now hides the controls through the hand-off. */
  fact(fact: PlayerPressFact, backHidesControls: boolean): void;
  /** The Back began its hand-off to the picture (the chrome is hiding). Before its Menu end it waits for it. */
  handOffBegan(): void;
  /** The picture was granted focus: no more presses join the window, and its steps may be taken. */
  granted(): void;
  /** The hand-off ended otherwise: the window, its steps and its presses still down go. */
  abandoned(): void;
  /** Teardown, a new title, the background or leaving the front: everything goes, held key events go back. */
  reset(): void;
  /** The scoped Back acted on the Menu end just heard (`press`: the owned press, when it opened a native
   * window): a window it did not hand off closes. */
  menuActed(press?: HandOffPress): void;
  /** That owned press's act began (or continued) the hand-off: resolving this hand-off names it. */
  bind(press: HandOffPress): void;
  /** The controls are visible again: a hand-off granted before is over (the picture never kept focus). */
  controlsShown(): void;
  /** Hears each end of a hand-off that native's arrow claim must hear of (it closes its window then): the
   * window closing unhanded, abandoned, the controls back after the grant, not eligible, or a reset. Picture
   * focus landing closes it natively. */
  onResolve(listener: (press: HandOffPress) => void): () => void;
  /** Whether this React Native key event belongs to a window press (routing, idle and the timeline skip it),
   * or is held until that is known. */
  swallows(event: KeyEvent): boolean;
  /** Hears each held key event that turned out not to be a window press, once, when it goes back. */
  onRelease(listener: (event: KeyEvent) => void): () => void;
  /** React Native's key event for a press the native claim took (an arrow begun in the hand-off window),
   * identified by that press's id: a window press's is consumed here (its `ended` fact steps), any other's
   * goes back as an ordinary key event. */
  redirected(event: KeyEvent, id: number): void;
  /**
   * The steps to route now, in press order, each once. `eligible`: the player may step (active, nothing
   * else open); not eligible drops them. `ready`: the controls have hidden, or the picture is kept. Before
   * the grant nothing; before the first ready take they wait; after it, a step not ready at once is dropped.
   */
  takeSteps(eligible: boolean, ready: boolean): Direction[];
}

export interface StepTimer {
  later(fire: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
}

const defaultTimer: StepTimer = {
  later: (fire, ms) => setTimeout(fire, ms),
  cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function backSteps(timer: StepTimer = defaultTimer): BackSteps {
  let open = false;
  let handingOff = false;
  /** A hand-off began before its Menu end was heard. */
  let early = false;
  let isGranted = false;
  let taken = false;
  /** This scope's Menu presses down, by their facts. */
  let menusDown: number[] = [];
  let presses: Press[] = [];
  /** Ids of the latest window presses (their redirected key events are consumed, however late). */
  let windowIds: number[] = [];
  let steps: { id: number; direction: Direction }[] = [];
  /** Every key event not yet gone back or swallowed for good, in arrival order. */
  let held: Held[] = [];
  let holdTimer: unknown;
  const releaseListeners = new Set<(event: KeyEvent) => void>();
  const resolveListeners = new Set<(press: HandOffPress) => void>();
  /** The owned Menu press whose act began the hand-off now running (`bind`): its native window is the one a
   * resolution of this hand-off closes. */
  let bound: HandOffPress | null = null;
  /** A hand-off ended without the picture taking focus, or a window went: native's window that press opened
   * closes (named, so a late resolution never closes a newer one). */
  const resolved = (press: HandOffPress | null) => {
    if (press) for (const listener of [...resolveListeners]) listener(press);
  };
  const resolveBound = () => { const press = bound; bound = null; resolved(press); };
  const decided = new WeakMap<object, boolean>();
  // Facts already counted (press id, phase and type), the latest few: a fact heard twice counts once.
  let heard: string[] = [];
  const answerOpen = () => menusDown.length > 0 || (open && !isGranted);
  const clear = () => { open = false; handingOff = false; early = false; isGranted = false; taken = false; steps = []; };
  /** The window goes, and its presses with it; `keepStepped`: a press that already stepped keeps waiting for
   * its key event, which stays swallowed (an abandoned hand-off). */
  const closeWindow = (keepStepped = false) => {
    clear();
    // A window press still down is not part of a hand-off any more: it ends as an ordinary press (its key
    // event, identified or not, goes on as the control's own).
    const down = presses.filter(p => p.window && !p.done);
    for (const press of down) press.window = false;
    windowIds = windowIds.filter(id => !down.some(p => p.id === id));
    presses = presses.filter(p => !p.window || (keepStepped && p.done && !p.long));
  };

  /** Pairs a completed Left or Right key event with its press, if known: swallow or not, or null. */
  const pair = (event: KeyEvent): boolean | null => {
    const dir = direction(event.eventType);
    if (dir === null) return false;
    const long = event.eventType === 'longLeft' || event.eventType === 'longRight';
    const focus = event.focus;
    // React Native names the control focused when the press ended, which is where a press that moved focus
    // took it: a key event from a control is a window press's (any control) or another press's on that
    // control; one from the picture is no window press's (the picture cannot take focus while a press that
    // began on a control is down). Without a known focus it pairs by direction alone: window presses, and
    // the rest only while the answer is open.
    // No control or an unknown one (none, the chrome) counts as no focus.
    const named = focus && (focus === PICTURE_TEST_ID || !UNKNOWN_ORIGINS.has(focus)) ? focus : undefined;
    const control = !!named && named !== PICTURE_TEST_ID;
    // A press the claim took gets its key event identified (`redirected`), never by pairing.
    const fits = (p: Press) => p.direction === dir && !p.keyed && !p.claimed
      && (!named ? p.window || answerOpen() : control ? p.window || p.origin === named : !p.window && p.origin === named);
    if (long) {
      // React Native turned the press into a long press: its window press steps no more, its key events go.
      const press = presses.find(fits);
      if (press) { if (press.window) press.long = true; return press.window; }
      return answerOpen() ? null : false;
    }
    if (event.eventKeyAction !== 1) {
      const press = presses.find(fits);
      return press ? press.window : answerOpen() ? null : false;
    }
    const press = presses.find(fits);
    if (press) {
      press.keyed = true;
      if (press.done) presses = presses.filter(p => p !== press);
      return press.window;
    }
    return answerOpen() ? null : false;
  };
  /** Decides what can be decided and lets the decided events at the front go, in order. */
  const settle = () => {
    for (const entry of held) {
      if (entry.swallow === null) entry.swallow = pair(entry.event);
    }
    while (held.length && held[0].swallow !== null) {
      const { event, swallow } = held.shift()!;
      decided.set(event, swallow!);
      if (swallow) continue;
      for (const listener of [...releaseListeners]) listener(event);
    }
    // Once the answer closes only window presses wait for their key event (until the next window or a reset).
    if (!answerOpen()) presses = presses.filter(p => p.window);
    if (!held.length) { timer.cancel(holdTimer); holdTimer = undefined; }
  };
  /** The bound: whatever is still undecided goes back, in order. */
  const expire = () => {
    holdTimer = undefined;
    for (const entry of held) if (entry.swallow === null) entry.swallow = false;
    settle();
  };

  return {
    fact(fact, backHidesControls) {
      // A recognizer reset (id 0) has no press of its own and may come again.
      const mark = `${fact.id}:${fact.phase}:${fact.type}`;
      if (fact.id !== 0 && heard.includes(mark)) return;
      if (fact.id !== 0) heard = [...heard.slice(-31), mark];
      if (fact.type === 'menu' || fact.id === 0) {
        if (fact.type === 'menu' && fact.phase === 'began') menusDown = [...menusDown, fact.id];
        else menusDown = fact.id === 0 ? [] : menusDown.filter(id => id !== fact.id);
        if (fact.type === 'menu' && fact.phase === 'ended' && backHidesControls) {
          const handed = early;
          closeWindow();
          open = true;
          handingOff = handed;
        }
        settle();
        return;
      }
      const dir = fact.type === 'left' || fact.type === 'right' ? direction(fact.type) : null;
      if (dir === null) return;
      if (fact.phase === 'began') {
        // Native order decides: a press the claim took began in the window even when its fact comes after
        // the grant.
        const window = (open || (!!fact.claimed && isGranted)) && !UNKNOWN_ORIGINS.has(fact.origin);
        if (window || answerOpen() || held.length) {
          presses = [...presses.slice(-15), { id: fact.id, direction: dir, origin: fact.origin, window, long: false, keyed: false, done: false, claimed: !!fact.claimed }];
          if (window) windowIds = [...windowIds.slice(-15), fact.id];
        }
        settle();
        return;
      }
      const press = presses.find(p => p.id === fact.id);
      if (!press) return;
      press.done = true;
      if (press.keyed || fact.phase !== 'ended') presses = presses.filter(p => p !== press);
      // A press that ended without a key event (one may never come) waits for it HOLD_MS at most.
      else timer.later(() => { presses = presses.filter(p => p !== press || p.keyed); }, HOLD_MS);
      if (!press.window || fact.phase !== 'ended') return;
      if (!press.long) steps = [...steps, { id: press.id, direction: press.direction }].sort((a, b) => a.id - b.id);
    },
    menuActed(press) {
      if (open && !handingOff) { closeWindow(); resolved(press ?? null); }
      settle();
    },
    bind(press) {
      if (handingOff || early) bound = press;
    },
    handOffBegan() {
      if (open) handingOff = true;
      else early = true;
    },
    granted() {
      early = false;
      if (!handingOff) return;
      open = false;
      isGranted = true;
      settle();
    },
    abandoned() { closeWindow(true); resolveBound(); settle(); },
    controlsShown() {
      // The controls are back after the grant (focus went elsewhere, or a press brought them): the hand-off
      // is over, and an arrow now is the control's own.
      if (!isGranted) return;
      closeWindow(true);
      resolveBound();
      settle();
    },
    onResolve(listener) {
      resolveListeners.add(listener);
      return () => { resolveListeners.delete(listener); };
    },
    reset() {
      resolveBound();
      clear();
      menusDown = [];
      presses = [];
      windowIds = [];
      expire();
    },
    swallows(event) {
      const known = decided.get(event);
      if (known !== undefined) return known;
      const dir = direction(event.eventType);
      // Elsewhere than the scoped path: the Menu end hid nothing, so no window after all.
      if (dir !== null && open && !handingOff) { closeWindow(); settle(); }
      const entry: Held = { event, swallow: pair(event) };
      if (!held.length && entry.swallow !== null) {
        decided.set(event, entry.swallow);
        return entry.swallow;
      }
      held.push(entry);
      decided.set(event, true);
      if (holdTimer === undefined) holdTimer = timer.later(expire, HOLD_MS);
      settle();
      return true;
    },
    redirected(event, id) {
      const press = presses.find(p => p.id === id);
      const completed = event.eventKeyAction === 1;
      if (press?.window || (!press && windowIds.includes(id))) {
        if (!press) return;
        if (event.eventType === 'longLeft' || event.eventType === 'longRight') press.long = true;
        if (completed) { press.keyed = true; if (press.done) presses = presses.filter(p => p !== press); }
        return;
      }
      if (press && completed) presses = presses.filter(p => p !== press);
      for (const listener of [...releaseListeners]) listener(event);
    },
    onRelease(listener) {
      releaseListeners.add(listener);
      return () => { releaseListeners.delete(listener); };
    },
    takeSteps(eligible, ready) {
      if (!isGranted) return [];
      // Not eligible (Info, a menu): the hand-off is over; a window press still down ends as an ordinary one.
      if (!eligible) { closeWindow(true); resolveBound(); settle(); return []; }
      if (!ready) {
        if (taken) steps = [];
        return [];
      }
      taken = true;
      const out = steps.map(step => step.direction);
      steps = [];
      return out;
    },
  };
}

/** What keys.ts reads, as it is now, before taking the steps. */
export interface BackStepState {
  active?: boolean;
  visible: boolean;
  menuOpen: boolean;
  infoOpen?: boolean;
  stepBlocked?: boolean;
  liveKey?: unknown;
  liveSteps?: boolean;
  /** The player is elsewhere (playerElsewhere: Up Next, a failure, info, a menu, the route left, ended). */
  elsewhere?(): boolean;
  /** The picture is kept through a timeline reveal (stage-input.ts). */
  pictureKept?(): boolean;
}

export function backStepReadiness(s: BackStepState): { owner: boolean; eligible: boolean; ready: boolean } {
  // A player under another route (inactive) leaves the window to the one in front.
  const owner = s.active !== false;
  const eligible = owner && !s.menuOpen && !s.infoOpen && !s.stepBlocked
    && (!s.liveKey || !!s.liveSteps) && !s.elsewhere?.();
  return { owner, eligible, ready: !s.visible || !!s.pictureKept?.() };
}

/** The player left the front (inactive): its own window goes, so nothing of it is swallowed or steps later.
 * Each mounted player has its own window (player-focus.ts playerRemote): keys.ts feeds it facts and key
 * events and takes its steps, chrome.tsx the hand-off; idle.ts and the timeline ask. */
export function playerActiveChanged(steps: BackSteps, active: boolean): void {
  if (!active) steps.reset();
}

/** The key event a window step is routed as: the same direction, completed, on the picture. */
export function windowStepEvent(direction: Direction): { eventType: 'left' | 'right'; eventKeyAction: 1; focus: string } {
  return { eventType: direction > 0 ? 'right' : 'left', eventKeyAction: 1, focus: PICTURE_TEST_ID };
}
