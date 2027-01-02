import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export const PLAYER_CHROME_IDLE_MS = 3500;
export const PLAYER_CHROME_TRANSITION_MS = 420;

export type HideReason = 'idle' | 'back' | 'other';

export interface Idle {
  visible: boolean;
  /** What hid the controls, available before React commits. A wake clears it. */
  hiddenBy(): HideReason | null;
  /** Show the chrome and restart the idle clock. Return whether it was already visible. */
  wake(): boolean;
  /** Restart the idle clock while the chrome stands; a hidden chrome stays hidden. */
  stir(): void;
  hide(reason?: HideReason): void;
}

/** `covered`: a panel over the picture has taken the place of the controls. They go as it opens, whatever
 * holds them, and stay away after it closes until the viewer or a new hold brings them back. */
export function useIdleVisibility(hold: boolean, delay = PLAYER_CHROME_IDLE_MS, covered = false): Idle {
  const [visible, setVisible] = useState(true);
  const held = useRef(hold);
  held.current = hold;
  const away = useRef(covered);
  away.current = covered;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hiddenBy = useRef<HideReason | null>(null);
  const expire = useCallback(() => {
    if (held.current) return;
    hiddenBy.current ??= 'idle';
    setVisible(false);
  }, []);

  const wake = useCallback(() => {
    if (away.current) return false;
    const wasVisible = hiddenBy.current === null;
    hiddenBy.current = null;
    setVisible(true);
    clearTimeout(timer.current);
    if (!held.current) timer.current = setTimeout(expire, delay);
    return wasVisible;
  }, [delay, expire]);
  const hide = useCallback((reason: HideReason = 'other') => { hiddenBy.current = reason; setVisible(false); }, []);
  // Moving focus along the chrome keeps it up. Not once it is hiding: hiding moves focus itself,
  // and taking that for the viewer would bring the chrome straight back, again and again.
  const stir = useCallback(() => {
    if (hiddenBy.current === null) wake();
  }, [wake]);

  useLayoutEffect(() => { if (covered) hide(); }, [covered, hide]);

  useEffect(() => {
    clearTimeout(timer.current);
    if (away.current) return;
    if (hold) {
      hiddenBy.current = null;
      setVisible(true);
      return;
    }
    timer.current = setTimeout(expire, delay);
    return () => clearTimeout(timer.current);
  }, [hold, delay, expire]);

  return { visible: visible && !covered, hiddenBy: () => hiddenBy.current, wake, stir, hide };
}
