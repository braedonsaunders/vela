import type { Action } from '@vela/protocol/skin';
import { fill, holds, type Template, type RNode } from './resolve';
import type { Env } from './vocabulary';

export type SectionAxis = 'x' | 'y';

/** Look on both sides of the page slot. A rail may follow the page or
 * coexist with an account bar. Column wrappers around stacked bars aren't rails. */
export function sectionNavigation(shell: RNode | undefined, env: Env): { axis: SectionAxis; liveFirst: boolean } {
  const ctx = { index: 0 };
  function rail(node: RNode, besidePage = false): RNode | undefined {
    if (node.kind !== 'box' || !holds(node.when, ctx, env)) return;
    const style = (node.states.find(state => holds(state.when, ctx, env))?.layer ?? node.base).style;
    if (style.display === 'none') return;
    const direction = fill(style['flex-direction'], ctx, env);
    if (node.role === 'navigation') {
      const anchored = (edge?: Template) => !!edge && fill(edge, ctx, env) !== 'auto';
      const side = style.position === 'absolute' && anchored(style.left) !== anchored(style.right);
      if ((besidePage || side) && direction.startsWith('column')) return node;
      return;
    }
    const beside = besidePage || (direction.startsWith('row') &&
      node.children.some(child => child.kind === 'slot' && child.slot === 'children'));
    for (const child of node.children) {
      const found = rail(child, beside);
      if (found) return found;
    }
  }
  // A standalone Live button can precede the library list even when
  // the server lists a Live library last.
  function firstLink(node: RNode): 'live' | 'libraries' | undefined {
    if (node.kind === 'repeat' && node.over === 'nav.destinations') return 'libraries';
    if (node.kind !== 'box' || !holds(node.when, ctx, env)) return;
    if (node.press?.action === 'live') return 'live';
    for (const child of node.children) {
      const first = firstLink(child);
      if (first) return first;
    }
  }
  const nav = shell && rail(shell);
  return { axis: nav ? 'y' : 'x', liveFirst: !!nav && firstLink(nav) === 'live' };
}

/** Header controls that send Down into the current section: every one the bar always shows. The section is
 * one closed block around the bar to a TV's focus search, so a control that names no way in is a dead end.
 * One whose own menu is open keeps Down for the menu. */
export function entersSectionBody(action: Action | undefined, arg: string, open = false): boolean {
  if (open) return false;
  return action === 'home' || action === 'library' || action === 'live' || action === 'search'
    || (action === 'only' && arg === 'more') || (action === 'toggle' && arg === 'menu');
}

/** At the top of Home, enter the visible hero without revealing a remembered shelf card. */
export function sectionDownDestination(body: number | undefined, hero: number | undefined, scrolled: boolean, entry?: number): number | undefined {
  return entry ?? (scrolled ? body : hero ?? body);
}
