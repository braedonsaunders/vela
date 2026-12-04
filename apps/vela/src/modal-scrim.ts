interface RouteTree {
  readonly routes: readonly { key?: string; state?: RouteTree }[];
}

/** The nearest stack can sit inside Expo's generated root route. */
export function previousRouteKey(tree: RouteTree, key: string): string | null | undefined {
  for (const [index, route] of tree.routes.entries()) {
    if (route.key === key) return tree.routes[index - 1]?.key ?? null;
    if (route.state) {
      const previous = previousRouteKey(route.state, key);
      if (previous !== undefined) return previous;
    }
  }
  return undefined;
}

/** Share one scrim between consecutive detail frames, even while the upper frame animates. */
export function detailFrames() {
  const mounted = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());
  return {
    mount(key: string) {
      mounted.add(key);
      changed();
      return () => {
        mounted.delete(key);
        changed();
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    needsScrim(previous?: string) {
      return previous === undefined || !mounted.has(previous);
    },
  };
}
