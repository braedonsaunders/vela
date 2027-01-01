import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { focusOn, hasOpenEscapeScope, type Focusable } from '../../escape';
import { holdBack } from '../../menu-key';
import { isTvFormFactor } from '../../tv-focus';
import { LIBRARY_BACK_HOLD, libraryBackStep, libraryTabChoice } from './back-step';

/** True inside a library toolbar drawn outside the scrolling titles (render-box pins a ten-foot
 * library's sticky toolbar; the gallery draws its header above its timeline). Only such a strip takes
 * Back from the cards: focusing a tab there never scrolls the titles, so the grid keeps its place. A
 * strip that scrolls away with the titles (a document that does not make its views a sticky route child)
 * leaves Back to the page, as before. */
export const PinnedLibraryStrip = createContext(false);

/** True inside titles whose toolbar is pinned above them: their scroll view starts below it, so
 * nothing sticky in them makes room for it. */
export const BelowPinnedToolbar = createContext(false);

/** A library card, with the button that last took its focus. */
export interface LibraryCard {
  node: Focusable | null;
  nativeNode: Focusable | null;
}

export const LibraryBackContext = createContext<{
  tab(tab: Focusable): () => void;
  /** A library card took or lost focus (its own focus, not one bubbled from a menu over it). */
  focus(card: LibraryCard): void;
  blur(card: LibraryCard): void;
  remove(card: LibraryCard): void;
  /** Focus went to a control beside the cards that takes Back itself: let go of the card now. */
  elsewhere(): void;
  /** The card Back left for the tab: Down from the tab returns to it. */
  returning(): LibraryCard | undefined;
  subscribe(listener: () => void): () => void;
} | null>(null);

export const LibraryTabChoiceContext = createContext<ReturnType<typeof libraryTabChoice> | null>(null);

/** A library card's own focus and blur, for its Back to the selected tab; undefined outside a ten-foot library. */
export function useLibraryCard(card: boolean): { focus(node: Focusable | null, nativeNode?: Focusable | null): void; blur(): void } | undefined {
  const region = useContext(LibraryBackContext);
  const back = card ? region : null;
  const [key] = useState<LibraryCard>(() => ({ node: null, nativeNode: null }));
  // A card removed while focused gets no blur.
  useEffect(() => back ? () => back.remove(key) : undefined, [back, key]);
  return back ? {
    focus: (node, nativeNode = node) => {
      key.node = node;
      key.nativeNode = nativeNode;
      back.focus(key);
    },
    blur: () => back.blur(key),
  } : undefined;
}

export function LibraryBackRegion({ active, children }: { active: boolean; children: ReactNode }) {
  const tenFoot = isTvFormFactor();
  const enabled = active && tenFoot;
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [choice] = useState(() => libraryTabChoice());
  const [step] = useState(() => libraryBackStep<Focusable, LibraryCard>(onBack => holdBack(onBack, LIBRARY_BACK_HOLD), node => {
    if (!node.requestTVFocus && !node.focus) return false;
    focusOn(node);
    return Platform.OS !== 'web' || document.activeElement === node as unknown;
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
    // Enter the first visible row and remember its toolbar opener independently of Back.
    let entry: { opener: HTMLElement; card: HTMLElement } | undefined;
    const onArrow = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || hasOpenEscapeScope()) return;
      const active = region.ownerDocument.activeElement;
      if (!(active instanceof HTMLElement) || !region.contains(active)) return;
      const cards = () => Array.from(region.querySelectorAll<HTMLElement>('[data-vela-library-grid-card]'))
        .filter(element => element.tabIndex >= 0 && inSight(element));
      if (event.key === 'ArrowUp') {
        if (!entry || !inSight(entry.opener) || !active.matches('[data-vela-library-grid-card]')) return;
        const row = active.closest('[data-vela-grid-row]');
        const fromEntry = row ? row === entry.card.closest('[data-vela-grid-row]')
          : inSight(entry.card) && Math.abs(active.getBoundingClientRect().top - entry.card.getBoundingClientRect().top) <= 1;
        if (!fromEntry && row?.getAttribute('data-vela-grid-row') !== '0') return;
        entry.opener.focus({ preventScroll: true });
        if (region.ownerDocument.activeElement === entry.opener) event.preventDefault();
        return;
      }
      const toolbar = active.closest('[data-testid="library-toolbar"]');
      if (!toolbar && !active.matches('[role="tab"][aria-selected="true"]')) return;
      const returning = active === step.selected() as unknown ? step.returning() : undefined;
      const card = returning ? returning.node as unknown as HTMLElement | null : cards()[0];
      if (!card?.isConnected || !region.contains(card) || !inSight(card)) return;
      card.focus({ preventScroll: true });
      if (region.ownerDocument.activeElement === card) {
        entry = { opener: active, card };
        event.preventDefault();
      }
    };
    // Give control key handlers and document's Escape scopes first refusal.
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keydown', onArrow, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onArrow, true);
    };
  }, [enabled, step]);

  return <LibraryBackContext.Provider value={tenFoot ? step : null}><LibraryTabChoiceContext.Provider value={tenFoot ? choice : null}>
    <View ref={ref} collapsable={false} style={{ flex: 1 }}>{children}</View>
  </LibraryTabChoiceContext.Provider></LibraryBackContext.Provider>;
}

/** Drawn, enabled and at least partly inside every box that clips it, the titles' scroll view among
 * them (it starts below the pinned toolbar), and inside the window. */
function inSight(card: HTMLElement): boolean {
  if (card.closest('[aria-hidden="true"], [inert]') || card.getAttribute('aria-disabled') === 'true') return false;
  const view = card.ownerDocument.defaultView;
  if (!view) return false;
  const box = card.getBoundingClientRect();
  let top = Math.max(box.top, 0), bottom = Math.min(box.bottom, view.innerHeight);
  let left = Math.max(box.left, 0), right = Math.min(box.right, view.innerWidth);
  for (let clip = card.parentElement; clip; clip = clip.parentElement) {
    const style = view.getComputedStyle(clip);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const frame = clip.getBoundingClientRect();
    top = Math.max(top, frame.top); bottom = Math.min(bottom, frame.bottom);
    left = Math.max(left, frame.left); right = Math.min(right, frame.right);
  }
  return bottom > top && right > left;
}
