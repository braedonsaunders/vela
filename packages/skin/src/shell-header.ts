import { holds, type RNode } from './resolve';
import type { Css } from './translate';
import type { Ctx, Env } from './vocabulary';

type Box = Extract<RNode, { kind: 'box' }>;

// The first top navigation landmark before the route slot is the shell's header.
// A horizontal region beside the route contains a rail, and a bottom-anchored
// overlay is a dock. Neither is the top bar.
export function shellHeader(root: RNode, ctx: Ctx, env: Env, protectFocus = false) {
  const headers: Box[] = [];
  const decorationLimits = new Map<RNode, number>();
  const styleOf = (node: RNode) => (node.states.find(state => holds(state.when, ctx, env))?.layer ?? node.base).style;
  function visit(node: RNode, besideRoute = false, siblings: readonly RNode[] = []): boolean {
    if (node.kind === 'slot') return node.slot === 'children';
    if (node.kind !== 'box') return false;
    const style = styleOf(node);
    if (style.display === 'none') return false;
    if (node.role === 'navigation' && !besideRoute && isTopHeader(style)) {
      headers.push(node);
      const level = Number(style['z-index']);
      if (protectFocus && style.position === 'absolute' && level > 0) {
        // UIKit's directional focus accounts for overlapping views even when they pass
        // pointer input through. Leave decoration above the route and below the controls.
        for (const child of siblings) {
          // A repeat draws its item directly beside the header, without an enclosing view.
          // Record the shared item node so every rendered instance uses the same ceiling.
          let sibling = child;
          while (sibling.kind === 'repeat') sibling = sibling.item;
          if (sibling.kind !== 'box' || sibling.role === 'navigation') continue;
          const overlay = styleOf(sibling);
          if (overlay.position === 'absolute' && overlay['pointer-events'] === 'none' && Number(overlay['z-index']) >= level) {
            decorationLimits.set(sibling, Math.min(decorationLimits.get(sibling) ?? Infinity, level - 1));
          }
        }
      }
      // Continue past an overlay to support breakpoint-specific alternative bars.
      return style.position !== 'absolute';
    }
    const horizontal = besideRoute || String(style['flex-direction']).startsWith('row');
    return node.children.some(child => visit(child, horizontal, node.children));
  }
  visit(root);
  return { headers, decorationLimits };
}

/** Whether a shell without a top navigation bar still floats something across the top of the route,
 * such as a brand row. A side rail, a bottom dock and a menu's backdrop leave the top free. */
export function floatsAcrossTop(node: RNode, ctx: Ctx, env: Env): boolean {
  if (node.kind !== 'box' || !holds(node.when, ctx, env)) return false;
  const style = (node.states.find(state => holds(state.when, ctx, env))?.layer ?? node.base).style;
  if (style.display === 'none') return false;
  if (style.position !== 'absolute') return node.children.some(child => floatsAcrossTop(child, ctx, env));
  const pinned = (edge: unknown) => edge !== undefined && edge !== 'auto';
  return pinned(style.top) && pinned(style.left) && pinned(style.right) && !pinned(style.bottom);
}

type ShellGeometry = ReturnType<typeof shellHeader>;

export function sameShellGeometry(a: ShellGeometry | null, b: ShellGeometry | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.headers.length !== b.headers.length || a.decorationLimits.size !== b.decorationLimits.size) return false;
  return a.headers.every((header, index) => header === b.headers[index])
    && [...a.decorationLimits].every(([node, limit]) => b.decorationLimits.get(node) === limit);
}

function isTopHeader(style: Box['base']['style']): boolean {
  return style.position !== 'absolute'
    || (!!style.top && style.top !== 'auto' && (style.bottom === undefined || style.bottom === 'auto'));
}

export function heroHeaderMode(hero: boolean, behind: boolean, rowFocused: boolean): 'skin' | 'scrim' | 'solid' {
  if (!hero) return 'skin';
  return behind && !rowFocused ? 'scrim' : 'solid';
}

/** Scroll and focus feed the bar's paint without invalidating its route or every shelf button. */
export function createHeaderPaint(nextFrame: (run: () => void) => void = run => requestAnimationFrame(run)) {
  let behind = true;
  let rowFocused = false;
  // The hero stays paused between a blur and the next explicit focus, even
  // when the header has already released its temporary solid paint.
  let rail = false;
  let focusReport = 0;
  let mode = heroHeaderMode(true, behind, rowFocused);
  const listeners = new Set<() => void>();
  function update() {
    const next = heroHeaderMode(true, behind, rowFocused);
    if (mode === next) return;
    mode = next;
    for (const listen of listeners) listen();
  }
  return {
    subscribe(listen: () => void) {
      listeners.add(listen);
      return () => { listeners.delete(listen); };
    },
    snapshot: () => mode,
    setHeroBehind(value: boolean) { behind = value; update(); },
    railChanged(value: boolean) {
      if (rail === value) return false;
      rail = value;
      return true;
    },
    setRowFocused(value: boolean) { focusReport++; rowFocused = value; update(); },
    releaseRowFocus() {
      const report = ++focusReport;
      // The next card can receive focus after the departing card's blur.
      nextFrame(() => {
        if (focusReport !== report) return;
        rowFocused = false;
        update();
      });
    },
  };
}

export function hasHomeHero(node: RNode | undefined): boolean {
  if (node?.kind === 'repeat') return node.over === 'home.hero' || hasHomeHero(node.item);
  return node?.kind === 'box' && node.children.some(hasHomeHero);
}

/** A skin can paint the bar on the navigation box or on a decorative fill inside it. */
export function headerFill(node: RNode): boolean {
  if (node.kind !== 'box' || node.press || node.children.length) return false;
  const style = node.base.style;
  return style.position === 'absolute' && style['pointer-events'] === 'none'
    && (style.inset === '0px' || (style.top === '0px' && style.left === '0px' && style.right === '0px'
      && (style.bottom === '0px' || style.height === '100%')));
}

/** An inset navigation surface is a distinct frame. Keep it in flow above Home,
 * with its own fill and ink. Edge-to-edge bars may blend with the artwork. */
export function headerSharesHero(node: Box, style: { position?: string; zIndex?: unknown }): boolean {
  if (style.position === 'absolute') return true;
  if (style.position !== 'relative' || !(Number(style.zIndex) > 0)) return false;
  return !node.children.some(child => child.kind === 'box' && headerFill(child)
    && !!child.base.style['background-color'] && !!child.base.style['margin-left'] && !!child.base.style['margin-right']);
}

export function clearHeaderPaint(style: Css): void {
  for (const key of ['background-color', 'background-image', 'backdrop-filter', 'box-shadow',
    'border', 'border-width', 'border-bottom', 'border-bottom-width']) delete style[key];
}

/** The header's scrim gives its labels a shadow, for light text over a picture. A label on a fill
 * of its own (a selected pill's dark text) needs none, and reads as blurred with one. */
export function clearFilledLabel(style: Css, alpha: (color: string) => number): void {
  if (style['text-shadow'] !== undefined) return;
  const image = style['background-image'];
  const color = style['background-color'];
  if (image && image !== 'none' || color && alpha(color) >= 0.5) style['text-shadow'] = 'none';
}

export function heroBehindHeader(heroEnd: number, scrollY: number, headerHeight: number): boolean {
  return heroEnd <= 0 || heroEnd - scrollY > headerHeight;
}

/** Extend the bar only by the safe-area clearance its skin has yet to provide. */
export function headerTopClearance(inset: number, top: unknown, padding: unknown): number {
  return Math.max(0, inset - (typeof top === 'number' ? top : 0) - (typeof padding === 'number' ? padding : 0));
}
