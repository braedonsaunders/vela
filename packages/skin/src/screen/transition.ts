import { holds, screenNodeReads, type RNode } from '../resolve';
import type { ScreenPageState } from '../../../core/src/screens/types';
import type { Ctx, Env } from '../vocabulary';

const controls = new WeakMap<RNode, boolean>();

/** Controls in the section's own layout. Collection items are the data that may need replacing. */
export function hasChoiceControls(node: RNode): boolean {
  const cached = controls.get(node);
  if (cached !== undefined) return cached;
  const has = node.kind === 'tabs' || node.kind === 'paramInput' || node.kind === 'box' &&
    (node.press?.action === 'setParam' || node.press?.action === 'toggle' || node.press?.action === 'open' ||
      node.press?.action === 'close' || node.press?.action === 'only' || node.children.some(hasChoiceControls));
  controls.set(node, has);
  return has;
}

/** Show the last values while their replacements are pending. Terminal failures stay masked. */
export function heldSourceConditions(ctx: Ctx): Ctx | undefined {
  const screen = ctx.screen;
  const names = screen?.page.changing?.filter(name => screen.page.pending[name]);
  if (!names?.length || !screen) return;
  const retainedSources = new Set(names.filter(name => Object.hasOwn(screen.page.sources, name)));
  return { ...ctx, screen: { ...screen, retainedSources } };
}

export function sectionKeepsRows(node: RNode, held: Ctx | undefined): boolean {
  const reads = screenNodeReads.get(node);
  return !!held?.screen?.retainedSources?.size && [...held.screen.retainedSources].some(name => reads?.has(name));
}

export function sectionVisibility(node: RNode, ctx: Ctx, env: Env, held: Ctx | undefined): 'shown' | 'held' | 'hidden' {
  if (holds(node.when, ctx, env)) {
    // Masked sources are unknown, so a negated condition must not reveal an empty branch early.
    if (!held) return 'shown';
    if (!holds(node.when, held, env)) return 'hidden';
    const reads = screenNodeReads.get(node);
    return ctx.screen?.page.changing?.some(name => ctx.screen?.page.pending[name] && reads?.has(name)) ? 'held' : 'shown';
  }
  return held && holds(node.when, held, env) ? 'held' : 'hidden';
}

/** The content slot stays first, with the same parent and key, when a placeholder is added. */
export function sectionContent<T>(content: T, placeholder: T, loading: boolean, keepControls: boolean): [T | null, T | null] {
  return [!loading || keepControls ? content : null, loading ? placeholder : null];
}

/** A layout prefilter must agree with the node renderer about retained controls. */
export function heldChoiceControls(node: RNode, ctx: Ctx, env: Env): boolean {
  if (!ctx.screen?.page.changing?.length || !hasChoiceControls(node)) return false;
  const held = heldSourceConditions(ctx);
  return !!held && holds(node.when, held, env);
}

/** Failed sources with no current value get a retry even when the document only declares empty content. */
export function failedScreenSources(page: ScreenPageState, keepPending = false): string[] {
  return Object.keys(page.errors).filter(name => (keepPending || !page.pending[name]) &&
    (page.changing?.includes(name) || !Object.hasOwn(page.sources, name)));
}

/** Whether the page draws its own retry now; the host then adds none beside it. */
export function hasVisibleRetry(node: RNode, ctx: Ctx | undefined, env: Env): boolean {
  if (!ctx || !holds(node.when, ctx, env) || (node.kind !== 'box' && node.kind !== 'sections')) return false;
  return (node.kind === 'box' && node.press?.action === 'retry') || node.children.some(child => hasVisibleRetry(child, ctx, env));
}

/** The sections that offer to read their failed sources again: each source in the first section on
 * show that reads it, unless that section draws a retry itself. Where the failure hid every such
 * section (its rows were another choice's), the hidden one is named, so a choice never ends in nothing. */
export function failedSections<N extends RNode>(sections: readonly N[], ctx: Ctx, env: Env, keepPending = false): Map<N, string[]> {
  const found = new Map<N, string[]>();
  const page = ctx.screen?.page;
  if (!page || page.load !== 'ready') return found;
  const left = new Set(failedScreenSources(page, keepPending));
  if (!left.size) return found;
  const before: Ctx = { ...ctx, screen: { ...ctx.screen!, page: { ...page, changing: [] } } };
  const shown = sections.filter(section => holds(section.when, ctx, env));
  const hidden = sections.filter(section => !shown.includes(section) && holds(section.when, before, env));
  for (const section of [...shown, ...hidden]) {
    const reads = screenNodeReads.get(section);
    const sources = [...left].filter(name => reads?.has(name) && (shown.includes(section) || page.changing?.includes(name)));
    if (!sources.length) continue;
    for (const name of sources) left.delete(name);
    if (!hasVisibleRetry(section, ctx, env)) found.set(section, sources);
  }
  return found;
}
