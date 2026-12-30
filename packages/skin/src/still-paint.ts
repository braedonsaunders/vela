import { splitTop } from './css-split';
import { liteShadow } from './device-tier';
import { pointerPolicy, type PointerMode } from './pointer-policy';
import type { CssT, RNode } from './resolve';
import { accessor } from './vocabulary';

const edges = ['top', 'right', 'bottom', 'left'] as const;
const zero = (value: unknown) => typeof value === 'string' && /^[-+]?0(?:\.0+)?(?:px|%)?$/.test(value.trim());
const staticConditions = new Set(['env.small', 'env.tv', 'env.isTV', 'env.shortLandscape', 'env.still'].map(accessor));

function coversParent(style: CssT): boolean {
  if (style.position !== 'absolute') return false;
  // Match the box translator's order when a longhand overrides the inset shorthand.
  const insets: Partial<Record<typeof edges[number], unknown>> = {};
  for (const [row, value] of Object.entries(style)) {
    if (row === 'inset' && typeof value === 'string') {
      const [top, right = top, bottom = top, left = right] = splitTop(value, 'space');
      Object.assign(insets, { top, right, bottom, left });
    } else if (row === 'top' || row === 'right' || row === 'bottom' || row === 'left') {
      insets[row] = value;
    }
  }
  return edges.every(edge => zero(insets[edge])) && !Object.keys(style).some(row =>
    /^(?:(?:min-|max-)?(?:width|height)|aspect-ratio|transform|translate|rotate|scale|margin(?:-.+)?)$/.test(row));
}

interface PaintCost { gradients: number; blurredShadow: boolean }

function countPaint(node: RNode, inheritedPointer: PointerMode, cost: PaintCost, shown = true): boolean {
  if (node.kind !== 'box') return false;
  const { style, hover, focus, groupHover, groupFocus } = node.base;
  if (node.motion || node.onChange || node.states.length || hover || focus || groupHover || groupFocus ||
      node.active || node.disabled || node.disabledStyle || node.press || node.group || node.focusWithin ||
      node.readingStop || node.readingStopWhen || node.escape || node.needs || node.navMore ||
      node.fit || node.pager || node.profileMenu || node.cardFrame ||
      [node.label, node.id, node.testId].some(value => value != null && typeof value !== 'string') ||
      node.when.some(test => test.valueHole || !staticConditions.has(test.read))) return false;
  if (pointerPolicy(style['pointer-events'], inheritedPointer).content !== 'none') return false;
  // These rows either sample the scene behind the box, introduce another compositing
  // surface or allow the contents to move independently of the document style.
  if (Object.entries(style).some(([row, value]) => typeof value !== 'string' || /\b(?:var\(|currentcolor\b)/i.test(value) ||
      /^(?:transition(?:-.+)?|animation(?:-.+)?|backdrop-filter|mask-image)$/.test(row) ||
      row === 'position' && value === 'sticky' ||
      /^overflow(?:-[xy])?$/.test(row) && /^(?:auto|scroll)$/.test(value))) return false;

  const visible = shown && style.display !== 'none' && !zero(style.opacity);
  const background = style['background-image'];
  if (typeof background === 'string' && background !== 'none') {
    const layers = splitTop(background, 'comma');
    if (layers.some(layer => !/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(layer))) return false;
    if (visible) cost.gradients += layers.length;
  }
  const shadow = style['box-shadow'];
  if (visible && typeof shadow === 'string' && splitTop(shadow, 'comma').length > splitTop(liteShadow(shadow), 'comma').length) cost.blurredShadow = true;

  return node.children.every(child => countPaint(child, 'none', cost, visible));
}

/** Eligible paint has its own viewport-sized, pointer-transparent frame and contains
 * only stable decoration. Responsive styles can still be laid out and repainted. */
export function isStillPaint(node: RNode, inheritedPointer: PointerMode = 'auto'): boolean {
  if (node.kind !== 'box' || pointerPolicy(node.base.style['pointer-events'], inheritedPointer).content !== 'none'
      || !coversParent(node.base.style)) return false;
  const cost: PaintCost = { gradients: 0, blurredShadow: false };
  return countPaint(node, inheritedPointer, cost) && (cost.blurredShadow || cost.gradients >= 2);
}
