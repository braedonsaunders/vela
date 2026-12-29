import { createContext, use, useContext } from 'react';
import { points, type Viewport } from './css';
import type { SkinHost } from './host';
import { headerInsetOf } from './resolve/inherit';

/** The top navigation's measured bottom in the coordinates of the shell's page slot.
 * Null means the shell has a header whose first layout is pending. */
export const PageHeaderBottom = createContext<number | null | undefined>(undefined);
export const pageHeaderInset = 'env(vela-page-header-bottom)';

export function declaredPageTop(host: Pick<SkinHost, 'doc' | 'env' | 'viewport'>): number {
  const shell = host.doc.document.slots?.shell;
  if (!shell) return 0;
  const inset = host.doc.document.traits?.headerInset ?? headerInsetOf(shell);
  const viewport = { ...host.viewport, insets: {
    ...host.viewport.insets, top: host.viewport.headerTop ?? host.viewport.insets.top,
  } };
  return points(host.env.small ? inset.small : inset.wide, { viewport, axis: 'y', fontSize: 14 }) ?? 0;
}

export function usePageTop(host?: SkinHost): number {
  return useContext(PageHeaderBottom) ?? (host ? declaredPageTop(host) : 0);
}

/** A lead that must appear in its final position can wait for the first layout. */
export function useMeasuredPageTop(host: SkinHost): number | null {
  const bottom = useContext(PageHeaderBottom);
  return bottom === undefined ? declaredPageTop(host) : bottom;
}

export function usePageTopForRows(rows: Record<string, string>, host: SkinHost): number | undefined {
  if (Object.values(rows).some(value => value.includes(pageHeaderInset))) {
    return use(PageHeaderBottom) ?? declaredPageTop(host);
  }
}

export function pageViewport(viewport: Viewport, bottom: number | undefined): Viewport {
  return bottom === undefined ? viewport : { ...viewport, pageHeaderBottom: bottom };
}
