// The bookkeeping behind menu-key.ts, free of React Native so it can be tested: which holds are open,
// which one takes a Back press, and when tvOS's menu key must be enabled. Open controls get
// the first chance, then steps within the page, route history, and root fallbacks.

/** A removal this soon after Back was handled is that same press reaching the native stack. */
export const SAME_PRESS_MS = 600;

export interface BackPlatform {
  /** Adds a Back listener (BackHandler's `hardwareBackPress`); returns its removal. */
  listen(handler: () => boolean): () => void;
  /** tvOS: Menu reaches the app only while enabled. */
  menuKey?(enabled: boolean): void;
  now(): number;
  later(fire: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
}

export interface BackHoldOptions {
  fallback?: boolean;
  /** A page's own step up, after open controls and before route pops. */
  step?: boolean;
  /** A route pop takes precedence over root fallbacks and yields to open overlays. */
  route?: boolean;
  /** The host's last chance to handle Back before the platform default. */
  unhandled?: boolean;
}

export function backHolds(platform: BackPlatform) {
  const held: (() => boolean)[] = [];
  const steps: (() => boolean)[] = [];
  const routes: (() => boolean)[] = [];
  const fallbacks: (() => boolean)[] = [];
  const unhandled: (() => boolean)[] = [];
  const count = () => held.length + steps.length + routes.length + fallbacks.length + unhandled.length;
  const listeners = new Set<() => void>();
  let removeBackListener: (() => void) | undefined;
  let lastHandled = Number.NEGATIVE_INFINITY;
  let releaseTimer: unknown;
  const changed = () => { for (const listener of listeners) listener(); };
  const run = (onBack: () => boolean) => {
    const handled = onBack();
    if (handled) {
      lastHandled = platform.now();
      platform.cancel(releaseTimer);
      releaseTimer = platform.later(changed, SAME_PRESS_MS + 10);
    }
    return handled;
  };
  const samePress = () => platform.now() - lastHandled < SAME_PRESS_MS;
  const dispatch = (handlers: readonly (() => boolean)[]) => {
    for (const handler of [...handlers].reverse()) {
      if (run(handler)) return true;
    }
    return false;
  };
  const onHardwareBack = () => dispatch(held) || dispatch(steps) || dispatch(routes) || dispatch(fallbacks)
    || [...unhandled].reverse().some(handler => handler());
  return {
    hold(onBack: () => boolean, options: BackHoldOptions = {}): () => void {
      const list = options.unhandled ? unhandled : options.route ? routes : options.step ? steps : options.fallback ? fallbacks : held;
      // Use a distinct registration even if two owners share the same callback.
      const handler = () => onBack();
      list.push(handler);
      if (count() === 1) {
        removeBackListener = platform.listen(onHardwareBack);
        platform.menuKey?.(true);
      }
      changed();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        list.splice(list.indexOf(handler), 1);
        if (count() === 0) {
          removeBackListener?.();
          removeBackListener = undefined;
          platform.menuKey?.(false);
        }
        changed();
      };
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** An open control holds Back, or a press was just handled. */
    held: () => held.length > 0 || samePress(),
    /** A pushed screen's removal: unless the press was already handled, the innermost real hold takes it. */
    fromNavigation(): void {
      if (samePress()) return;
      dispatch(held);
    },
  };
}

/** Arms one Back press at a time. Release before moving focus or closing anything. */
export function backSwitch(
  hold: (onBack: () => boolean, options: BackHoldOptions) => () => void,
  onBack: () => boolean,
  options: BackHoldOptions = {},
): (on: boolean) => void {
  let release: (() => void) | undefined;
  const arm = (on: boolean) => {
    if (on) {
      release ??= hold(() => {
        arm(false);
        return onBack();
      }, options);
    } else {
      const remove = release;
      release = undefined;
      remove?.();
    }
  };
  return arm;
}
