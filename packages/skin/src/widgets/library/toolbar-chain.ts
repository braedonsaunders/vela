// Left and Right along the library toolbar on a native TV: the tabs, then Search, Filters, Sort and
// Jump, each linked to its neighbours by view tag. The toolbar sits outside the scrolling titles on
// ten-foot, so Android's own focus search from the last tab finds a poster under it nearer than the
// Search beside it. The web moves to the nearest control and needs no links.
import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { findNodeHandle, Platform } from 'react-native';
import { isTvFocus } from '../../tv-focus';
import { chainLinks, type ChainLinks, type ChainEntries } from './toolbar-layout';

export { CHAIN } from './toolbar-layout';

interface Chain {
  ref(key: string, rank: number): (node: unknown) => void;
  links(key: string): ChainLinks;
}

const ToolbarChain = createContext<Chain | null>(null);
export const ToolbarChainProvider = ToolbarChain.Provider;

/** The toolbar's chain on a native TV; null elsewhere. */
export function useToolbarChain(): Chain | null {
  const enabled = Platform.OS !== 'web' && isTvFocus();
  const [entries, setEntries] = useState<ChainEntries>({});
  const refs = useRef(new Map<string, (node: unknown) => void>());
  return useMemo(() => enabled ? {
    ref(key, rank) {
      const name = `${key}@${rank}`;
      let ref = refs.current.get(name);
      if (!ref) {
        ref = node => {
          const tag = node ? findNodeHandle(node as never) : null;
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
    links: key => chainLinks(entries, key),
  } : null, [enabled, entries]);
}

/** A control's place in the toolbar's chain: a ref for its focusable view and its links. */
export function useChainLink(key: string | undefined, rank: number | undefined): ChainLinks & { ref?(node: unknown): void } {
  const chain = useContext(ToolbarChain);
  if (!chain || key === undefined || rank === undefined) return {};
  return { ref: chain.ref(key, rank), ...chain.links(key) };
}
