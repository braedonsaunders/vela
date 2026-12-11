/** Back from a library's cards to its selected tab. As with the guide's grid, Back is held only
 * while one of the library's own cards has focus, so a menu or panel opened over it takes Back first. */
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
  const back = () => enabled && tab !== undefined && focused !== undefined && focusTab(tab.node);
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
      else forget();
    },
    tab(node: T) {
      const registration = { node };
      tab = registration;
      update();
      return () => {
        if (tab !== registration) return;
        tab = undefined;
        update();
      };
    },
    focus(card: C) {
      stopLeaving();
      focused = card;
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
    /** A card went away: let go now if it had focus. */
    remove(card: C) {
      if (focused === card) forget();
    },
    back,
  };
}
