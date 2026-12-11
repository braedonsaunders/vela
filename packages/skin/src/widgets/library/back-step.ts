import type { BackHoldOptions } from '../../back-holds';

type BackSwitch = (onBack: () => boolean, options: BackHoldOptions) => (on: boolean) => void;

/** One step from a library's body back to its selected tab. */
export function libraryBackStep<T>(backSwitch: BackSwitch, focusTab: (tab: T) => boolean) {
  let enabled = false;
  let tab: { node: T } | undefined;
  let focused: number | undefined;
  const back = () => enabled && tab !== undefined && focusTab(tab.node);
  const arm = backSwitch(back, { step: true });

  return {
    enable(on: boolean) {
      enabled = on;
      if (!on) {
        focused = undefined;
        arm(false);
      }
    },
    tab(node: T) {
      const registration = { node };
      tab = registration;
      return () => {
        if (tab !== registration) return;
        tab = undefined;
        arm(false);
      };
    },
    focus(target: number, inStrip: boolean) {
      focused = target;
      arm(enabled && tab !== undefined && !inStrip);
    },
    blur(target: number) {
      if (focused !== target) return;
      focused = undefined;
      arm(false);
    },
    back,
  };
}
