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
