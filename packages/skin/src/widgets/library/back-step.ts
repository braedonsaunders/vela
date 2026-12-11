/** Back from a library's cards to its selected tab. As with the guide's grid, Back is held only
 * while one of the library's own cards has focus, so a menu or panel opened over it takes Back first. */
export function libraryBackStep<T, C = unknown>(
  holdBack: (onBack: () => boolean) => () => void,
  focusTab: (tab: T) => boolean,
) {
  let enabled = false;
  let tab: { node: T } | undefined;
  let focused: C | undefined;
  let release: (() => void) | undefined;
  const back = () => enabled && tab !== undefined && focused !== undefined && focusTab(tab.node);
  // Release before moving focus, so a focus request that fails never traps Back.
  const hold = (on: boolean) => {
    if (on && !release) {
      release = holdBack(() => {
        hold(false);
        return back();
      });
    } else if (!on && release) {
      const releasing = release;
      release = undefined;
      releasing();
    }
  };

  return {
    enable(on: boolean) {
      enabled = on;
      if (!on) {
        focused = undefined;
        hold(false);
      }
    },
    tab(node: T) {
      const registration = { node };
      tab = registration;
      return () => {
        if (tab !== registration) return;
        tab = undefined;
        hold(false);
      };
    },
    focus(card: C) {
      focused = card;
      hold(enabled && tab !== undefined);
    },
    blur(card: C) {
      if (focused !== card) return;
      focused = undefined;
      hold(false);
    },
    back,
  };
}
