import { createContext, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentRef, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { focusOn, hasOpenEscapeScope, type Focusable } from '../../escape';
import { backSwitch } from '../../menu-key';
import { isTvFormFactor } from '../../tv-focus';
import { libraryBackStep } from './back-step';

type NativeFocusEvent = Parameters<NonNullable<ComponentProps<typeof View>['onFocus']>>[0];

export const LibraryBackContext = createContext<{
  tab(node: Focusable): () => void;
  stripFocus?(event: NativeFocusEvent): void;
} | null>(null);

export function LibraryBackRegion({ active, children }: { active: boolean; children: ReactNode }) {
  const tenFoot = isTvFormFactor();
  const enabled = active && tenFoot;
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [step] = useState(() => {
    const back = libraryBackStep(backSwitch, (tab: Focusable) => {
      if (!tab.requestTVFocus && !tab.focus) return false;
      focusOn(tab);
      return Platform.OS !== 'web' || document.activeElement === tab;
    });
    const stripEvents = new WeakSet<NativeFocusEvent['nativeEvent']>();
    return {
      ...back,
      stripFocus: Platform.OS !== 'web' ? (event: NativeFocusEvent) => { stripEvents.add(event.nativeEvent); } : undefined,
      onFocus(event: NativeFocusEvent) {
        back.focus(event.nativeEvent.target, stripEvents.has(event.nativeEvent));
      },
      onBlur(event: NativeFocusEvent) {
        back.blur(event.nativeEvent.target);
      },
    };
  });

  useLayoutEffect(() => {
    step.enable(enabled);
    return () => step.enable(false);
  }, [enabled, step]);

  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    const region = ref.current as unknown as HTMLElement | null;
    if (!region) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const focused = region.ownerDocument.activeElement;
      const target = event.target instanceof Element ? event.target : null;
      const source = focused && region.contains(focused) ? focused : target;
      if (!source || !region.contains(source) || source.closest('[role="tablist"]') || target?.closest('[role="tablist"]')) return;
      // A window-targeted Back bypasses document's editor and Escape-scope handlers.
      if (source.closest('input, textarea, [contenteditable="true"]') || hasOpenEscapeScope()) return;
      if (step.back()) event.preventDefault();
    };
    // Give control key handlers and document's Escape scopes first refusal.
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, step]);

  // Native focus and blur bubble through the strip first, then through this region.
  const focusEvents = tenFoot && Platform.OS !== 'web' ? { onFocus: step.onFocus, onBlur: step.onBlur } : {};
  return <LibraryBackContext.Provider value={tenFoot ? step : null}>
    <View ref={ref} collapsable={false} style={{ flex: 1 }} {...focusEvents}>{children}</View>
  </LibraryBackContext.Provider>;
}
