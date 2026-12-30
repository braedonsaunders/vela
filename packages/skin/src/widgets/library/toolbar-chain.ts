// Left and Right along the library toolbar on a native TV: the tabs, then Search, Filters, Sort and
// Jump, each linked to its neighbours by view tag. The toolbar sits outside the scrolling titles on
// ten-foot, so Android's own focus search from the last tab finds a poster under it nearer than the
// Search beside it. Ten-foot web has the same problem with its nearest-control move (the top
// navigation is nearer), so there the chain answers Left and Right itself.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { findNodeHandle, Platform } from 'react-native';
import { isTvFocus, isTvFormFactor } from '../../tv-focus';
import { directionTargetEligible, textKeepsDirection } from '../../web-direction';
import { chainLinks, chainNeighbour, type ChainLinks, type ChainEntries } from './toolbar-layout';

export { CHAIN } from './toolbar-layout';

interface Chain {
  ref(key: string, rank: number): (node: unknown) => void;
  links(key: string): ChainLinks;
  focused(key: string): void;
}

const ToolbarChain = createContext<Chain | null>(null);
export const ToolbarChainProvider = ToolbarChain.Provider;

/** The toolbar's chain on a native TV and on ten-foot web; null elsewhere. */
export function useToolbarChain(onNativeFocus?: (node: unknown) => void): Chain | null {
  const web = Platform.OS === 'web';
  const enabled = web ? isTvFormFactor() : isTvFocus();
  const [entries, setEntries] = useState<ChainEntries>({});
  const nodes = useRef(new Map<string, unknown>());
  const lastFocused = useRef<unknown>(null);
  const refs = useRef(new Map<string, (node: unknown) => void>());
  const order = useRef<ChainEntries>({});
  order.current = entries;
  // The web host moves to the nearest control, which from the last tab is a navigation link above
  // it. Before it (and before a field's own editor navigation), Left and Right follow the chain.
  useEffect(() => {
    if (!enabled || !web) return;
    const onArrow = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const active = document.activeElement;
      const key = [...nodes.current].find(([, node]) => node === active)?.[0];
      if (!key) return;
      // A field keeps the keys that move its caret or collapse its selection, as the host's own move does.
      if (active instanceof HTMLInputElement
        && textKeepsDirection(event.key, active.selectionStart, active.selectionEnd, active.value.length)) return;
      // Follow drawn, enabled neighbours. From the first tab, return to this library's
      // selected navigation link, which can sit to the right of the tab on a wide header.
      const step = event.key === 'ArrowLeft' ? -1 : 1;
      for (let next = chainNeighbour(order.current, key, step); next !== undefined; next = chainNeighbour(order.current, next, step)) {
        const target = nodes.current.get(next) as HTMLElement | undefined;
        if (!target || !directionTargetEligible(target)) continue;
        target.focus();
        if (document.activeElement !== target) continue;
        event.preventDefault();
        return;
      }
      if (step === -1) {
        const selected = Array.from(document.querySelectorAll<HTMLElement>(
          'nav [aria-current="page"], [role="navigation"] [aria-current="page"]',
        )).find(directionTargetEligible);
        if (!selected) return;
        selected.focus();
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onArrow, true);
    return () => window.removeEventListener('keydown', onArrow, true);
  }, [enabled, web]);
  return useMemo(() => enabled ? {
    ref(key, rank) {
      const name = `${key}@${rank}`;
      let ref = refs.current.get(name);
      if (!ref) {
        ref = node => {
          // A view tag on native; the web reads the element itself.
          const tag = node ? web ? 0 : findNodeHandle(node as never) : null;
          if (node) nodes.current.set(key, node);
          else {
            if (lastFocused.current && lastFocused.current === nodes.current.get(key)) {
              lastFocused.current = null;
              onNativeFocus?.(undefined);
            }
            nodes.current.delete(key);
          }
          setEntries(current => {
            const was = current[key];
            if (tag == null) {
              if (!was || was.rank !== rank) return current;
              const { [key]: _gone, ...rest } = current;
              return rest;
            }
            return was?.tag === tag && was.rank === rank ? current : { ...current, [key]: { rank, tag } };
          });
        };
        refs.current.set(name, ref);
      }
      return ref;
    },
    links: key => web ? {} : chainLinks(entries, key),
    focused(key) {
      if (!web) {
        lastFocused.current = nodes.current.get(key);
        onNativeFocus?.(lastFocused.current);
      }
    },
  } : null, [enabled, web, entries, onNativeFocus]);
}

/** A control's place in the toolbar's chain: a ref for its focusable view and its links. */
export function useChainLink(key: string | undefined, rank: number | undefined): ChainLinks & { ref?(node: unknown): void; focused?(): void } {
  const chain = useContext(ToolbarChain);
  if (!chain || key === undefined || rank === undefined) return {};
  return { ref: chain.ref(key, rank), ...chain.links(key), focused: () => chain.focused(key) };
}
