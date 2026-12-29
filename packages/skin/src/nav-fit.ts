// A navigation row kept to one line (`fit: 'nav'`, docs/skin-schema.md): from the measured
// extents of a hidden copy of the row, which draws every item and the More control, decide which
// destinations leave the row for its More menu. The copy never depends on the answer, so
// measuring cannot oscillate; only the room (the row's parent's width) and the items' own sizes
// change it.
import type { CssT, RNode } from './resolve';
import type { Env } from './vocabulary';
import { directionTargetEligible } from './web-direction';

/** When a fitted row removes the focused More button, enter the first newly shown link. */
export function listenForOverflowFocus(document: Document): () => void {
  let observer: MutationObserver | undefined;
  const clear = () => observer?.disconnect();
  const focus = ({ target }: FocusEvent) => {
    if (target === document.body) return;
    clear();
    if (!(target instanceof HTMLElement) || target.dataset.velaNavDestination !== 'more') return;
    const nav = target.closest('nav, [role="navigation"]');
    if (!nav) return;
    const visible = () => Array.from(nav.querySelectorAll<HTMLElement>('[data-vela-nav-destination]'))
      .filter(el => el.dataset.velaNavDestination !== 'more' && directionTargetEligible(el));
    const shown = new Set(visible().map(el => el.dataset.velaNavDestination));
    observer = new MutationObserver(() => {
      if (directionTargetEligible(target)) return;
      clear();
      if (document.activeElement !== document.body && document.activeElement !== target) return;
      visible().find(el => !shown.has(el.dataset.velaNavDestination))?.focus({ preventScroll: true });
    });
    observer.observe(nav, { childList: true, subtree: true });
  };
  document.addEventListener('focusin', focus);
  document.addEventListener('pointerdown', clear, true);
  return () => {
    clear();
    document.removeEventListener('focusin', focus);
    document.removeEventListener('pointerdown', clear, true);
  };
}

/** The first paint keeps Home on the strip and puts the other destinations behind More. */
export function initialNavOverflow({ navigation, libraries, canLive }: Pick<Env, 'navigation' | 'libraries' | 'canLive'>): string[] {
  const out = navigation.map(destination => destination.id);
  if (canLive && !libraries.some(library => library.kind === 'live')) out.push('live');
  return out;
}

/** A shell whose current layout actually draws a fitted row. */
export function hasNavFit(node: RNode): boolean {
  if (node.base.style.display === 'none') return false;
  if (node.kind === 'repeat') return hasNavFit(node.item);
  if (node.kind === 'sections') return node.children.some(hasNavFit);
  return node.kind === 'box' && (node.fit === 'nav' || node.children.some(hasNavFit));
}

/** One measured item of the copy, left to right: a destination's section key (`home`, a library
 * id, `live`), `more` for the More control, or null for anything else the row keeps (Search). */
export interface NavFitCell { id: string; key: string | null }
export interface FitItem { key: string | null; width?: number }

/** Layout reports belong to measured cells, whose views can survive an Activity being hidden. */
export function navFitMeasurements() {
  let room = 0;
  let row = 0;
  let gap = 0;
  let hasFit = false;
  let cells: readonly NavFitCell[] = [];
  const widths = new Map<string, number>();
  return {
    room(width: number) {
      if (width > 0) room = width;
    },
    row(width: number) {
      if (width > 0) row = width;
    },
    expect(next: readonly NavFitCell[], columnGap: number) {
      const ids = new Set(next.map(cell => cell.id));
      for (const cell of cells) {
        if (!ids.has(cell.id)) widths.delete(cell.id);
      }
      cells = next;
      gap = columnGap;
    },
    item(id: string, width: number) {
      widths.set(id, width);
    },
    overflow() {
      const out = measuredNavOverflow(room, row, gap, cells, widths, hasFit);
      if (out !== undefined) hasFit = true;
      return out;
    },
  };
}

/** Sub-pixel layout (clamp()ed type) must not push out a tab that fits. */
const SLACK = 1;

/** The section keys of the destinations that do not fit `room`, given the copy's items and its own
 * width (its padding is what lies before the first item and after the last). Destinations leave
 * from the end, last first; the first destination (Home) always stays. Empty when all fit without
 * the More control. */
export function navOverflow(room: number, rowWidth: number, gap: number, items: readonly FitItem[]): string[] {
  // A cell reported at zero width is hidden. A cell with no report still counts in the row.
  const cells = items.filter(item => item.width !== 0);
  if (!cells.length || room <= 0) return [];
  const widthOf = (row: readonly FitItem[]) => row.reduce((sum, item) => sum + (item.width ?? 0), 0)
    + gap * Math.max(0, row.length - 1);
  // The row's width accounts for any missing cell widths as well as padding. Use the residual
  // conservatively while reports are incomplete. Sibling positions can be stale even when their
  // widths are current, so compute the span from widths and the row's spacing.
  const padding = Math.max(0, rowWidth - widthOf(cells));
  const destinations = cells.filter(item => item.key !== null && item.key !== 'more');
  const home = destinations[0];
  const hasUnknownDestination = destinations.slice(1).some(item => item.width === undefined);
  if (!hasUnknownDestination && padding + widthOf(cells.filter(item => item.key !== 'more')) <= room + SLACK) return [];
  const kept = cells.filter(item => item.key === null || item.key === 'more' || item === home);
  let used = padding + widthOf(kept);
  const overflow: string[] = [];
  for (const item of destinations.slice(1)) {
    if (item.width === undefined || overflow.length || used + gap + item.width > room + SLACK) overflow.push(item.key!);
    else used += gap + item.width;
  }
  return overflow;
}

/** Wait for all cells at startup. After that, keep overflow reachable even if a report is missing. */
export function measuredNavOverflow(room: number, rowWidth: number, gap: number, cells: readonly NavFitCell[], widths: ReadonlyMap<string, number>, hasFit: boolean): string[] | undefined {
  if (room <= 0 || rowWidth <= 0 || cells.length === 0) return undefined;
  const items = cells.map(({ id, key }) => ({ key, width: widths.get(id) }));
  if (!hasFit && (items.some(item => item.width === undefined) || !items.some(item => (item.width ?? 0) > 0))) return undefined;
  return navOverflow(room, rowWidth, gap, items);
}

/** Whether two answers are the same (the renderer re-draws the shell only on a change). */
export function sameOverflow(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

/** A fitted menu is drawn in a viewport-sized overlay, aligned under the More control. */
export function navMenuFrame(viewport: { width: number; height: number; insets: { left: number; right: number; bottom: number } },
  anchor: { right: number; bottom: number }, menuWidth: number) {
  const { width, height, insets } = viewport;
  const left = insets.left + 8;
  const right = Math.max(insets.right + 8, Math.min(width - left - menuWidth, width - anchor.right));
  const bottom = insets.bottom + 8;
  const top = Math.min(anchor.bottom, Math.max(0, height - bottom - 44));
  return { left, right, top, bottom };
}

/** Rows that tie a row's width to its parent's, or clip or scroll it: the measuring copy drops them,
 * so it lays out at its natural width (every item side by side) wherever it is drawn. */
const ROOMY = ['flex', 'flex-grow', 'flex-basis', 'width', 'min-width', 'max-width', 'overflow', 'overflow-x', 'overflow-y', 'mask-image', 'position', 'top', 'right', 'bottom', 'left', 'inset'];
function natural(style: CssT): CssT {
  const out: CssT = { ...style, 'flex-shrink': '0' };
  for (const row of ROOMY) delete out[row];
  return out;
}

/** The row as its hidden copy draws it: always, at its natural width, without motion or a name. */
export function measureCopy(node: Extract<RNode, { kind: 'box' }>): Extract<RNode, { kind: 'box' }> {
  return {
    ...node, fit: undefined, when: [], motion: undefined, role: undefined, label: undefined, testId: undefined, id: undefined,
    escape: undefined, returnFocus: undefined, press: undefined,
    base: { style: natural(node.base.style) },
    states: node.states.map(state => ({ when: state.when, layer: { style: natural(state.layer.style) } })),
  };
}

/** The section key a row item stands for: a library's id where it is drawn for one (`dest`), else
 * by what it presses (its own press or the first one drawn inside it): `home`, `live` or the library;
 * `more` for the row's More control, or null for the rest (Search, the profile). */
export function fitKey(node: RNode, press: { action: string; arg: string } | undefined, dest?: string): string | null {
  if (node.navMore) return 'more';
  if (dest) return dest;
  if (press?.action === 'home') return 'home';
  if (press?.action === 'live') return 'live';
  if (press?.action === 'library' && press.arg) return press.arg;
  return null;
}

/** Bring the current destination fully into a horizontal navigation viewport. */
export function navSelectionOffset(offset: number, viewportWidth: number, start: number, width: number) {
  if (viewportWidth <= 0 || width <= 0) return offset;
  const end = start + width;
  if (start < 0 || width >= viewportWidth) return Math.max(0, offset + start);
  return offset + Math.max(0, end - viewportWidth);
}
