export type VegaRouteParams = Record<string, string | string[] | undefined>;
export type VegaHref = string | { pathname: string; params?: VegaRouteParams };

export const vegaRoutes = [
  '/', '/sign-in', '/connect', '/library/[id]', '/calendar', '/live', '/screen/[id]', '/title/[id]', '/disc/[id]', '/watch/[id]',
  '/search', '/row/[id]', '/person', '/collection/[id]',
  '/screen/[id]/[page]', '/game/[id]', '/playlists', '/libraries', '/settings', '/multiview',
] as const;

const TRANSPARENT_OVERLAYS = new Set(['/title/[id]', '/person', '/game/[id]', '/screen/[id]/[page]']);

export function resolveVegaHref(href: VegaHref): { name: string; params: VegaRouteParams | undefined } {
  if (typeof href !== 'string') return { name: href.pathname, params: href.params };
  const [pathname, query = ''] = href.split('?');
  const parts = pathname.split('/');
  const params: VegaRouteParams = Object.fromEntries(new URLSearchParams(query).entries());
  const name = vegaRoutes.find(route => {
    const template = route.split('/');
    return template.length === parts.length && template.every((part, index) => /^\[.+\]$/.test(part) || part === parts[index]);
  }) ?? pathname;
  name.split('/').forEach((part, index) => {
    if (/^\[.+\]$/.test(part)) params[part.slice(1, -1)] = decodeURIComponent(parts[index] ?? '');
  });
  return { name, params };
}

export function formatVegaPathname(name: string, params?: VegaRouteParams): string {
  // Match Expo Router's usePathname(): substitute decoded route parameters so visible-route
  // checks (`documentIsVisible`) match titles whose IDs contain colons or punctuation.
  return name.replace(/\[([^\]]+)\]/g, (_, key: string) => {
    const value = params?.[key];
    return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
  });
}

export function routeVisibility(routes: readonly { name: string }[], activeIndex: number, index: number): 'active' | 'underlay' | 'hidden' {
  if (index === activeIndex) return 'active';
  if (index === activeIndex - 1 && TRANSPARENT_OVERLAYS.has(routes[activeIndex]?.name ?? '')) return 'underlay';
  return 'hidden';
}

const sectionNames: Record<string, string> = {
  '/': 'index',
  '/library/[id]': 'library/[id]',
  '/live': 'live',
  '/calendar': 'calendar',
  '/screen/[id]': 'screen/[id]',
};

/** Whether this route draws the section shell and its own content layer. */
export function isSectionScreen(name: string): boolean {
  return Object.hasOwn(sectionNames, name);
}

/** Keep the live guide under detail and watch routes to restore focus on Back.
 * A different section owns the screen once chosen, so its hidden guide can release its lineup. */
export function retainsVegaRoute(routes: readonly { name: string }[], activeIndex: number, index: number): boolean {
  if (index === activeIndex || routes[index]?.name !== '/live') return true;
  for (let at = activeIndex; at > index; at--) {
    const name = routes[at]?.name;
    if (name && isSectionScreen(name)) return false;
  }
  return index < activeIndex;
}

/** Match Expo Router's unexpanded file segments for the active screen. */
export function vegaRouteSegments(name: string): string[] {
  const segments = name.slice(1).split('/').filter(Boolean);
  if (isSectionScreen(name)) return ['(sections)', ...segments];
  if (name === '/sign-in' || name === '/connect') return ['(auth)', ...segments];
  return segments;
}

/** Section screens share the host stack, including history for pages inside a library. */
export function sectionNavigationState<Route extends { key: string; name: string }>(
  state: { key: string; routes: readonly Route[] },
  route: Route,
) {
  const routes = state.routes.map(entry => ({ ...entry, name: sectionNames[entry.name] ?? entry.name }));
  const index = routes.findIndex(entry => entry.key === route.key);
  return index >= 0 ? { key: state.key, routes, index }
    : { key: state.key, routes: [{ ...route, name: sectionNames[route.name] ?? route.name }], index: 0 };
}
