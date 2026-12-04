// A music, book or audiobook title opens in the document's own title page (docs/media-kinds.md):
// the same frame, scrim, opening motion and close control as a film, with the media page drawn in
// the frame's scroll region in place of the film's sections. Each document keeps its look.
import type { Node } from '../../../protocol/skin';
import type { RNode } from '../resolve';

/** The id every title page gives the region that scrolls inside its frame. */
export const TITLE_SCROLL_ID = '{env.route}-scroll-{env.entry}';

/** Whether a node (or anything inside it) closes the page: the close strip a phone draws in the
 * scroll region, which the media page keeps. */
function closes(node: Node): boolean {
  if ((node.type === 'box') && (node.press?.action === 'back' || node.press?.action === 'close') && !node.press.arg) return true;
  return node.type === 'box' && !!node.children?.some(closes);
}

function replaceTitleContent(title: Node | undefined, content: Node, ownsScroll: boolean): Node | undefined {
  if (!title) return undefined;
  let found = false;
  const walk = (node: Node): Node => {
    if (node.type !== 'box' || !node.children) return node;
    if (node.id === TITLE_SCROLL_ID) {
      found = true;
      // The page's loading and failure states are the media page's own (it says so and retries).
      const kept = node.children.filter(child => closes(child) && !child.when?.some(condition => condition.test === 'env.load'));
      const style = ownsScroll
        ? { ...node.style, position: 'relative', 'overflow-y': 'hidden', 'padding-bottom': '0px', gap: '0px' } as const
        : node.style;
      return { ...node, style, children: [content, ...kept] };
    }
    return { ...node, children: node.children.map(walk) };
  };
  const tree = walk(title);
  return found ? tree : undefined;
}

/** The title frame with its scroll region holding the media page. */
export function mediaTitleTree(title: Node | undefined): Node | undefined {
  return replaceTitleContent(title, { type: 'widget', widget: 'mediaPage', style: { 'flex-shrink': '0' } }, false);
}

/** A plugin page supplies its own scrolling root; the title frame only hosts it. */
export function pluginPageTree(title: Node | undefined): Node | undefined {
  const outlet: Node = {
    type: 'slot', slot: 'children', style: { flex: '1', 'min-height': '0px' }, inner: { flex: '1', 'min-height': '0px' },
  };
  const slotted = replaceTitleContent(title, outlet, true);
  if (slotted || title?.type !== 'box') return slotted;
  // A skin can use a bare frame without a separate scrolling region.
  const fillFrame = (root: Extract<Node, { type: 'box' }>, explicit: boolean): Node | undefined => {
    if (!explicit || root.testId === 'detail-frame') {
      return { ...root, children: [outlet, ...(root.children ?? []).filter(closes)] };
    }
    for (const child of root.children ?? []) {
      if (child.type !== 'box') continue;
      const frame = fillFrame(child, true);
      if (frame) return { ...root, children: (root.children ?? []).map(node => node === child ? frame : node) };
    }
    return undefined;
  };
  return fillFrame(title, true) ?? fillFrame(title, false);
}

/** Reuse the resolved title frame and host a built-in page in its media slot. */
export function inlineMediaTitleTree(node: RNode): RNode {
  if (node.kind === 'widget' && node.widget === 'mediaPage') {
    const { widget: _widget, params: _params, ...common } = node;
    return { ...common, kind: 'slot', slot: 'children' };
  }
  if (node.kind !== 'box') return node;
  const children = node.children.map(inlineMediaTitleTree);
  // Some skins name their close control only for tests. Give it a native focus target in
  // the inline frame while preserving IDs that the skin already refers to.
  const id = node.id ?? inlineCloseId(node);
  return id === node.id && children.every((child, index) => child === node.children[index]) ? node : { ...node, id, children };
}

function inlineCloseId(node: Extract<RNode, { kind: 'box' }>): string | undefined {
  if (node.press?.action !== 'back' && node.press?.action !== 'close') return undefined;
  return node.testId === 'detail-close' || node.testId === 'detail-back' ? node.testId : undefined;
}

/** Target the frame's own Close control. The renderer only registers controls visible this form. */
export function inlineMediaTitleCloseTargets(node: RNode): string[] {
  if (node.kind !== 'box') return [];
  const own = inlineCloseId(node) && typeof node.id === 'string' ? [node.id] : [];
  return [...own, ...node.children.flatMap(inlineMediaTitleCloseTargets)];
}
/** Add app-owned actions beside the existing Close without changing the content's flow. */
export function withInlineMediaTitleActions(node: RNode): RNode {
  if (node.kind !== 'box') return node;
  if (!inlineCloseId(node)) {
    const children = node.children.map(withInlineMediaTitleActions);
    return children.every((child, index) => child === node.children[index]) ? node : { ...node, children };
  }
  const { position, top, left, right, bottom, 'z-index': zIndex, ...style } = node.base.style;
  const pinned = position === 'absolute';
  const slot: RNode = { kind: 'slot', slot: 'mediaTitleActions', base: { style: {} }, when: [], states: [], group: false, order: 0 };
  const close = pinned ? { ...node, base: { ...node.base, style } } : node;
  // The title's structural close strip is click-through. Both controls own this compact row.
  return {
    kind: 'box', group: false, order: node.order, states: [], controlStates: false, when: node.when,
    base: { style: {
      'flex-direction': 'row', 'align-items': 'center', gap: '8px', 'pointer-events': 'auto',
      ...(pinned ? { position, ...(top ? { top } : {}), ...(left ? { left } : {}), ...(right ? { right } : {}),
        ...(bottom ? { bottom } : {}), ...(zIndex ? { 'z-index': zIndex } : {}) } : {}),
    } },
    children: pinned && left && !right ? [close, slot] : [slot, close],
  };
}
