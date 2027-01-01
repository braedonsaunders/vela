import type { NavigationState } from 'expo-router';

/** Keep cold links and same-viewer reauthentication. A route from a prior visit
 * stays stale even when its original viewer becomes active again. */
export function shouldResetRoute(
  previousOwner: string | undefined,
  currentOwner: string,
  serverChanged: boolean,
  routeVisit: number | undefined,
  currentVisit: number,
): boolean {
  return !!currentOwner && (serverChanged
    || (previousOwner !== undefined && previousOwner !== currentOwner)
    || (routeVisit !== undefined && routeVisit !== currentVisit));
}

type RouteTree = {
  index?: number;
  routes: readonly { key?: string; state?: RouteTree }[];
};

export function focusedRouteKey(state: RouteTree | undefined): string | undefined {
  const route = state?.routes[state.index ?? 0];
  return route?.state ? focusedRouteKey(route.state) : route?.key;
}

/** Reset the app stack to Home. */
export function homeReset(state: NavigationState | undefined, minimumSequence: number) {
  // Expo Router puts the app stack inside its own root navigator, with Home the first screen of its
  // sections. On Vega the root navigator is the app stack, with Home as a screen of its own.
  const nested = state?.routes[state.index]?.state as NavigationState | undefined;
  const stack = nested?.routeNames?.includes('(sections)') ? nested : state;
  const home = ['(sections)', '/'].find(name => stack?.routeNames?.includes(name));
  if (!stack || !home) return undefined;
  return {
    type: 'RESET',
    target: stack.key,
    payload: {
      ...stack,
      index: 0,
      routeKeySeq: Math.max(stack.routeKeySeq, minimumSequence),
      routes: [{ name: home }],
    },
  };
}
