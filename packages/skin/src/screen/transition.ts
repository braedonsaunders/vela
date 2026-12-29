import { holds, type RNode } from '../resolve';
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

export function heldSourceConditions(ctx: Ctx): Ctx | undefined {
  const screen = ctx.screen;
  if (!screen?.page.changing?.some(name => screen.page.pending[name])) return;
  return { ...ctx, screen: { ...screen, page: { ...screen.page, changing: undefined } } };
}

/** The held scope is for visibility only. All actual content still reads the current scope. */
export function sectionVisibility(node: RNode, ctx: Ctx, env: Env, held: Ctx | undefined): 'shown' | 'held' | 'hidden' {
  if (holds(node.when, ctx, env)) {
    // Masked sources are unknown, so a negated condition must not reveal an empty branch early.
    return held && !holds(node.when, held, env) ? 'hidden' : 'shown';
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
