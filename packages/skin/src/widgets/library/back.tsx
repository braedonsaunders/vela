import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { focusOn, hasOpenEscapeScope, type Focusable } from '../../escape';
import { holdBack } from '../../menu-key';
import { isTvFormFactor } from '../../tv-focus';
import type { KeepScroll } from '../../tv-reveal';
import { libraryBackStep } from './back-step';

/** The selected tab, and its route's way to focus it without scrolling (guided TV). */
export interface LibraryTab { node: Focusable; keep: KeepScroll | null }

export const LibraryBackContext = createContext<{
  tab(tab: LibraryTab): () => void;
  /** A library card took or lost focus (its own focus, not one bubbled from a menu over it). */
  focus(card: object): void;
  blur(card: object): void;
  remove(card: object): void;
} | null>(null);

/** A library card's own focus and blur, for its Back to the selected tab; undefined outside a ten-foot library. */
export function useLibraryCard(card: boolean): { focus(): void; blur(): void } | undefined {
  const region = useContext(LibraryBackContext);
  const back = card ? region : null;
  const [key] = useState(() => ({}));
  // A card removed while focused gets no blur.
  useEffect(() => back ? () => back.remove(key) : undefined, [back, key]);
  return back ? { focus: () => back.focus(key), blur: () => back.blur(key) } : undefined;
}

export function LibraryBackRegion({ active, children }: { active: boolean; children: ReactNode }) {
  const tenFoot = isTvFormFactor();
  const enabled = active && tenFoot;
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [step] = useState(() => libraryBackStep<LibraryTab, object>(holdBack, ({ node, keep }) => {
    if (!node.requestTVFocus && !node.focus) return false;
    // The grid stays where it is under the tab.
    if (Platform.OS === 'web') {
      (node as unknown as HTMLElement).focus({ preventScroll: true });
      return document.activeElement === node as unknown;
    }
    if (keep) keep(() => focusOn(node));
    else focusOn(node);
    return true;
  }, fire => {
    const frame = requestAnimationFrame(fire);
    return () => cancelAnimationFrame(frame);
  }));

  useLayoutEffect(() => {
    step.enable(enabled);
    return () => step.enable(false);
  }, [enabled, step]);

  // holdBack does nothing on web: a ten-foot web host sends Back as Escape.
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

  return <LibraryBackContext.Provider value={tenFoot ? step : null}>
    <View ref={ref} collapsable={false} style={{ flex: 1 }}>{children}</View>
  </LibraryBackContext.Provider>;
}
