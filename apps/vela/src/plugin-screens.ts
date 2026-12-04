// Plugin screens (Sports) as top-level sections. Bootstrap navigation lists them; the shell draws
// each as a destination after Live TV, in every document's own navigation, with the id
// `screen:<id>`, so a document's ordinary `library {dest.id}` press opens the screen.
import type { Destination, ScreenNav } from '@vela/core';

const PREFIX = 'screen:';

export const screenDestinationId = (id: string) => `${PREFIX}${id}`;

/** The plugin screen a destination id names, or '' for a library. */
export function screenOf(destinationId: string | undefined): string {
  return destinationId?.startsWith(PREFIX) ? destinationId.slice(PREFIX.length) : '';
}

/** Place standalone screens after Live TV. The shell also supplies the published catalogue so
 * a screen can take the place of a visible library or stay hidden with it. */
export function withScreens(
  libraries: Destination[], screens: readonly ScreenNav[] | undefined, publishedLibraries?: readonly Destination[],
): Destination[] {
  if (!screens?.length) return libraries;
  const published = new Set(publishedLibraries?.map(library => library.id));
  const replacements = new Map<string, Destination>();
  const standalone: Destination[] = [];
  for (const screen of screens) {
    const entry: Destination = { id: screenDestinationId(screen.id), name: screen.title, kind: 'screen', dateDisplay: 'date', backdrop: '' };
    if (!screen.library || !published.has(screen.library)) standalone.push(entry);
    else if (!replacements.has(screen.library)) replacements.set(screen.library, entry);
  }
  const ordered = libraries.map(library => replacements.get(library.id) ?? library);
  const live = libraries.findIndex(library => library.kind === 'live');
  const at = live < 0 ? ordered.length : live + 1;
  return [...ordered.slice(0, at), ...standalone, ...ordered.slice(at)];
}

/** The web address of a plugin screen. */
export const screenPath = (id: string) => `/screen/${encodeURIComponent(id)}`;

/** A fully qualified landing page address belongs to the section navigator. */
export function screenLandingHref(entry: ScreenNav | undefined, page: string, params: Record<string, string>) {
  if (!entry || page !== (entry.page || 'index')) return null;
  return { pathname: '/screen/[id]' as const, params: { ...params, id: entry.id } };
}
