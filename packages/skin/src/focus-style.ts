import type { Layer, RNode } from './resolve';
import type { ViewStyle } from 'react-native';

function groupLook(layer: Layer): boolean {
  return layer.groupFocus !== undefined || layer.groupHover !== undefined;
}

/** Only a node with an authored group overlay needs the group's live interaction state. */
export function hasGroupLook({ base, states }: Pick<RNode, 'base' | 'states'>): boolean {
  return groupLook(base) || states.some(({ layer }) => groupLook(layer));
}

const PAINT_ROWS = new Set(['box-shadow', 'opacity', 'scale', 'translate', 'rotate']);
const groupPaintSupport = new WeakMap<Pick<RNode, 'base' | 'states'>, boolean>();

/** Only visual rows can take effect independently of React layout and text inheritance. */
export function supportsGroupFocusPaint(node: Pick<RNode, 'base' | 'states'>): boolean {
  const cached = groupPaintSupport.get(node);
  if (cached !== undefined) return cached;
  const looks = [node.base, ...node.states.map(s => s.layer)].flatMap(layer => layer.groupFocus ? [layer.groupFocus] : []);
  const supported = looks.length > 0 && looks.every(look => Object.keys(look).every(key => PAINT_ROWS.has(key)));
  groupPaintSupport.set(node, supported);
  return supported;
}

/** A paired light/dark inset ring stays visible on either artwork or a solid fill.
 * Keeping it inside the control also survives clipped rows, cards and guide cells.
 *
 * `around` is for a line of text the document marks as a reading stop (a menu's About line): such a
 * box has no padding of its own, so the inset ring and its dark band fell on the glyphs and clipped
 * them. Its ring sits just outside the box instead, clear of the text. */
export function focusStyle(transform?: unknown, still = false, around = false) {
  return {
    opacity: 1,
    outlineColor: '#ffffff',
    outlineStyle: 'solid' as const,
    outlineWidth: around ? 2 : 3,
    outlineOffset: around ? AROUND_OFFSET : -3,
    ...(around ? {} : { boxShadow: 'inset 0px 0px 0px 5px #101216' }),
    ...(!still ? { transform: [...(Array.isArray(transform) ? transform : []), { scale: 1.025 }] } : {}),
  };
}

type Corners = Pick<ViewStyle, 'borderRadius' | 'borderTopLeftRadius' | 'borderTopRightRadius'
  | 'borderBottomRightRadius' | 'borderBottomLeftRadius'>;

function insetRadii(style: Corners, inset: number): Corners {
  const radius = (value: ViewStyle['borderRadius']) => {
    const corner = value ?? style.borderRadius ?? 0;
    return typeof corner === 'number' ? Math.max(0, corner - inset) : corner;
  };
  return {
    borderTopLeftRadius: radius(style.borderTopLeftRadius),
    borderTopRightRadius: radius(style.borderTopRightRadius),
    borderBottomRightRadius: radius(style.borderBottomRightRadius),
    borderBottomLeftRadius: radius(style.borderBottomLeftRadius),
  };
}

/** Paint over artwork without affecting layout or relying on the frame's background drawable. */
export function insetFocusBorders(style: Corners): [ViewStyle, ViewStyle] {
  return [
    { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, ...insetRadii(style, 0), borderWidth: 3, borderColor: '#ffffff' },
    { position: 'absolute', top: 3, bottom: 3, left: 3, right: 3, ...insetRadii(style, 3), borderWidth: 2, borderColor: '#101216' },
  ];
}

/** How far outside a marked reading stop its ring sits: room for the glyphs' side bearings. */
export const AROUND_OFFSET = 6;

/** A final web fallback for controls and native selects. Text fields are left out: every one draws
 * its own focus look (its box's border and halo), and a browser counts any clicked field as
 * focus-visible, so the fallback drew a hard white rectangle over the field's own look.
 * !important deliberately wins over controls that suppress the platform outline inline. */
export const FOCUS_CSS = `
:where(button, select, [tabindex]):not(input, textarea, [data-vela-focus="frame"], [data-vela-focus="timeline"]):focus-visible {
  outline: 3px solid #fff !important;
  outline-offset: -3px !important;
  box-shadow: inset 0 0 0 5px #101216 !important;
  scale: 1.025;
}
/* These actions draw their focus ring on the face inside the press target. */
[data-vela-player-action="true"]:focus-visible { outline: none; }
/* A timeline spans the picture: a fine inset edge is enough when tabbed to. */
[data-vela-focus="timeline"]:focus-visible {
  outline: 1px solid #ffffff99 !important;
  outline-offset: -1px !important;
  box-shadow: none !important;
}
@media (prefers-reduced-motion: reduce) {
  :where(button, select, [tabindex]):not(input, textarea, [data-vela-focus="frame"], [data-vela-focus="timeline"]):focus-visible { scale: none; }
}
@media (forced-colors: active) {
  :where(button, select, [tabindex]):not(input, textarea, [data-vela-focus="frame"], [data-vela-focus="timeline"]):focus-visible { outline-color: Highlight !important; }
  [data-vela-focus="timeline"]:focus-visible { outline-color: Highlight !important; }
}
`;
