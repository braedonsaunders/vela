import type { CssT, RNode } from './resolve';

export type PointerMode = 'auto' | 'none';

/** CSS none is inherited but descendants can opt back in. Native none blocks an entire
 * subtree, so boxes pass through while the renderer carries the inherited policy. */
export function pointerPolicy(own: unknown, inherited: PointerMode) {
  const content: PointerMode = own === 'none' ? 'none' : own === 'auto' || own === 'box-none' ? 'auto' : inherited;
  return { content, box: content === 'none' || own === 'box-none' ? 'box-none' as const : 'auto' as const };
}

/** Web inherits CSS pointer events. Native views carry the policy to their children explicitly. */
export function boxPointerPolicy(own: unknown, inherited: PointerMode, web: boolean, preserveTvFocus = false,
  node?: Extract<RNode, { kind: 'box' }>) {
  const { box, content } = pointerPolicy(own, inherited);
  if (web) return { style: {}, content };
  // Native text can still win hit testing under box-none.
  const omitSubtree = content === 'none' && node && !node.children.some(canEnablePointer);
  const pointerEvents = preserveTvFocus ? 'auto' as const : omitSubtree ? 'none' as const : box;
  return { style: { pointerEvents }, content };
}

const pointerOverrides = new WeakMap<RNode, boolean>();

/** A decorative subtree can be excluded from hit testing at its root. Keep the
 * path open when a descendant can opt in, including content supplied by a slot. */
function canEnablePointer(node: RNode): boolean {
  const cached = pointerOverrides.get(node);
  if (cached !== undefined) return cached;
  const canEnable = (rows?: CssT) => {
    const value = rows?.['pointer-events'];
    return value !== undefined && value !== 'none';
  };
  const enables = canEnable(node.active) || canEnable(node.disabledStyle)
    || [node.base, ...node.states.map(state => state.layer)].some(layer =>
      [layer.style, layer.hover, layer.focus, layer.groupHover, layer.groupFocus].some(canEnable));
  let result = true;
  if (!enables) {
    switch (node.kind) {
      case 'box': result = node.children.some(canEnablePointer); break;
      case 'repeat': result = canEnablePointer(node.item); break;
      case 'image': result = !!node.fallback && canEnablePointer(node.fallback); break;
      case 'icon':
      case 'text': result = false; break;
    }
  }
  pointerOverrides.set(node, result);
  return result;
}

export function pressPointerEvents(content: PointerMode, web: boolean, preserveTvFocus: boolean) {
  if (web) return undefined;
  return preserveTvFocus ? 'auto' : content;
}
