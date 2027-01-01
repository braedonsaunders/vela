import type { BackHoldOptions } from '../../back-holds';

/** The library's hold is a step within the page, not an overlay: it yields to anything open over the
 * cards (menus, panels), and Back is not "held" for them, so keys gated on an overlay owning input
 * (the playable alert's Play/Pause) stay available while a card has focus. Newest first among route
 * holds, so it runs before the section's page pop registered when the page opened. */
export const LIBRARY_BACK_HOLD: BackHoldOptions = { route: true };

/** Back from a library's cards to its selected tab. As with the guide's grid, Back is held only
 * while one of the library's own cards has focus, so a menu or panel opened over it takes Back first.
 * The card Back left stays remembered until a card takes focus again, so Down from the tab returns
 * to it (`returning`). */
export function libraryBackStep<T, C = unknown>(
  holdBack: (onBack: () => boolean) => () => void,
  focusTab: (tab: T) => boolean,
  /** Runs `fire` once soon (a frame); returns its cancel. */
  defer: (fire: () => void) => () => void,
) {
  let enabled = false;
  let tab: { node: T } | undefined;
  let focused: C | undefined;
  let release: (() => void) | undefined;
  let leaving: (() => void) | undefined;
  let returnTo: C | undefined;
  const listeners = new Set<() => void>();
  const remember = (card: C | undefined) => {
    if (returnTo === card) return;
    returnTo = card;
    for (const listener of [...listeners]) listener();
  };
  const back = () => {
    if (!enabled || tab === undefined || focused === undefined) return false;
    const card = focused;
    if (!focusTab(tab.node)) return false;
    remember(card);
    return true;
  };
  const stopLeaving = () => { leaving?.(); leaving = undefined; };
  // Release before moving focus, so a focus request that fails never traps Back.
  const hold = (on: boolean) => {
    if (on && !release) {
      release = holdBack(() => {
        hold(false);
        const handled = back();
        stopLeaving();
        focused = undefined;
        return handled;
      });
    } else if (!on && release) {
      const releasing = release;
      release = undefined;
      releasing();
    }
  };
  const update = () => hold(enabled && tab !== undefined && focused !== undefined);
  const forget = () => {
    stopLeaving();
    focused = undefined;
    update();
  };

  return {
    enable(on: boolean) {
      enabled = on;
      if (on) update();
      else {
        forget();
        remember(undefined);
      }
    },
    tab(node: T) {
      const registration = { node };
      // Another tab selected: the card Back left belongs to the other tab's titles (they stay drawn while
      // the new tab's slide in).
      if (tab?.node !== node) remember(undefined);
      tab = registration;
      update();
      return () => {
        if (tab !== registration) return;
        tab = undefined;
        remember(undefined);
        update();
      };
    },
    focus(card: C) {
      stopLeaving();
      focused = card;
      remember(undefined);
      update();
    },
    /** A native D-pad move blurs one card before the next takes focus: wait a frame before letting go. */
    blur(card: C) {
      if (focused !== card || leaving) return;
      leaving = defer(() => {
        leaving = undefined;
        if (focused === card) forget();
      });
    },
    /** Focus went to a control beside the cards that takes Back itself (the letter strip): let go of
     * the card now, not a frame later, so a Back that comes first is the control's. */
    elsewhere() {
      forget();
    },
    /** A card went away: let go now if it had focus. */
    remove(card: C) {
      if (focused === card) forget();
      if (returnTo === card) remember(undefined);
    },
    back,
    /** The registered (selected) tab. */
    selected: () => tab?.node,
    /** The card the last Back left, while the tab it went to is still the selected one. */
    returning: () => returnTo,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Choosing a tab draws its view anew, strip included: the tab that takes the pressed one's place takes
 * the remote too. A choice counts until the viewer moves off the tab, or the view took too long. */
export function libraryTabChoice(now: () => number = Date.now, lasts = 6000) {
  let chosen: { id: string; at: number } | undefined;
  return {
    choose(id: string) { chosen = { id, at: now() }; },
    left(id: string) { if (chosen?.id === id) chosen = undefined; },
    takes(id: string) { return chosen?.id === id && now() - chosen.at < lasts; },
  };
}
