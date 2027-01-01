import { useContext, useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { ScreenActive } from './screen-active';
import { isTvFormFactor } from './tv-focus';

const listeners = new Set<() => void>();

export function canScrollSelectedPage(): boolean {
  // The desktop hosts run the web renderer.
  return Platform.OS === 'web' && !isTvFormFactor();
}

/** Reselecting a destination operates on the mounted page, without changing its address. */
export function requestNavigationTop(): boolean {
  const visible = [...listeners];
  for (const top of visible) top();
  return visible.length > 0;
}

export function useNavigationTop(enabled: boolean, top: () => void): void {
  const active = useContext(ScreenActive);
  const latest = useRef(top);
  useLayoutEffect(() => { latest.current = top; }, [top]);
  useLayoutEffect(() => {
    if (!enabled || !active) return;
    const listener = () => latest.current();
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [enabled, active]);
}

export function NavigationTop({ top }: { top(): void }) {
  useNavigationTop(true, top);
  return null;
}
