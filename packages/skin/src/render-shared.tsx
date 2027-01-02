import type { ArtworkAvailability } from './artwork-failure';
// Contexts, style translation and shared primitives used by the node renderers.
import type { homeFocusOwner, preferredFocusDestination } from './home-focus-owner';
import type { Focusable } from './escape';
import { createHeaderPaint } from './shell-header';
import type { ComponentType } from 'react';
import { createContext, useContext, type ReactNode } from 'react';
import { Platform, View, type HostInstance } from 'react-native';
import Animated from 'react-native-reanimated';
import type { Viewport } from './css';
import { GroupContext, HostContext, InheritedContext, measure, useGroupState, type GroupState, type ScreenArg, type ScreenPress, type SkinHost } from './host';
import { groupLookMask } from './focus-style';
import { type HomeFocus } from './tv-reveal';
import { memoizeViewportStyle } from './viewport-style';
import { animation } from './motion';
import { EASE_IN, MOTION } from './presence';
import { needsAnimatedFrame } from './animated-frame';
import { resolveUi } from './resolve/ui';
import { fill, fillRow, holds, type CssT, type Layer, type RNode, type RPress, type ResolvedDocument } from './resolve';
import { INHERITED, boxStyle, textStyle, type Css } from './translate';
import { type Ctx, type Env } from './vocabulary';
import { deref as derefValue } from './screen/scope';
import { type PointerMode } from './pointer-policy';
import { flattenShelfPaint } from './lite-shelf';
import { liteRender } from './device-tier';
import { faceRevision } from './fonts';

export type RenderNode = ComponentType<{ node: RNode; ctx: Ctx; artwork?: ArtworkAvailability }>;

export const ROOT_CONTEXT: Ctx = { index: 0 };

export const Host = HostContext;

export const Inherited = InheritedContext;

export const Group = GroupContext;
export const ShellBacking = createContext<string | undefined>(undefined);

type ReportGroupInteraction = (kind: 'hover' | 'focus', on: boolean) => void;

export const GroupReporter = createContext<ReportGroupInteraction | null>(null);

export function useGroupLook(node?: RNode): GroupState | null {
  return useGroupState(node ? groupLookMask(node) : 0);
}

/** The direction of the parent's flex layout (native shrinking follows it; see shrinkFor). */
export const Direction = createContext<'row' | 'column'>('column');

/** The space a row leaves between its play action and what follows: Restart, which the renderer adds,
 * stands in that row with the same space. */
export const PlayRowGap = createContext<number | undefined>(undefined);

export const PointerInheritance = createContext<PointerMode>('auto');

/** A direct child of a route: on TV one focus band (see tvGuide). */
export const Band = createContext(false);

/** On TV, a section of a scroll with nothing focusable from it on: a reading stop (readingStops). */
export const ReadingStop = createContext(false);

/** A surface over the picture while the player's chrome is hidden: its presses take no focus (a
 * pointer or touch still reaches them), so the remote never lands on an overlay it cannot see the
 * controls around. */
export const Unfocusable = createContext(false);

/** Plugin surfaces in skin pages (docs/plugin-screens.md: Surfaces), given by the app: a Home row
 * whose row is a surface (drawn in place of the skin's row), and title panels after a title's
 * related rows. Without them (or with surfaces off) those places draw as before. */
export interface SurfaceSlotViews {
  row?: ComponentType<{ id: string; surface: string }>;
  titlePanels?: ComponentType<{ id: string; kind: string }>;
  /** Renderer 20: a published plugin slot in a built-in page (`plugin:<slot id>`), with its context filled. */
  slot?: ComponentType<{ slot: string; context: Record<string, string>; limit?: number }>;
}

export const SurfaceSlots = createContext<SurfaceSlotViews | null>(null);

/** Visible content inside a labelled press target is presentation; the overlay button names it. */
export const PressLabelContent = createContext<false | 'press' | 'action' | 'resume' | 'versions' | 'title-action'>(false);
export const ReflowTitleActions = createContext(false);

export const CompactHeroCopy = createContext(false);

/** First content layout releases the skeleton covering a newly loaded route. */
export const InstantContent = createContext(false);

/** A menu or drawer (a box with `escape`) whose flag has just closed: drawn a moment longer while it
 * leaves (MenuPresence). */
export const Leaving = createContext(false);

export interface ScrollListeners {
  scrolled(): void;
  onScroll(listener: () => void): () => void;
}

export function scrollListeners(): ScrollListeners {
  const listeners = new Set<() => void>();
  return {
    scrolled() { for (const listener of listeners) listener(); },
    onScroll(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Scroll reports stay local to subscribers and publish only when the value changes. */
export function layoutValue<T>(value: T, same: (a: T, b: T) => boolean = Object.is) {
  const changes = scrollListeners();
  return {
    get: () => value,
    listen: changes.onScroll,
    set(next: T) {
      if (same(next, value)) return;
      value = next;
      changes.scrolled();
    },
  };
}

/** The free space past a library grid's end edge, in window x. A missing side is the route's own edge. */
export interface GridLane { from?: number; to?: number }

export const sameGridLane = (a: GridLane | null | undefined, b: GridLane | null | undefined) =>
  a === b || (!!a && !!b && a.from === b.from && a.to === b.to);

export interface RouteLayoutValue {
  /** The route's own vertical scroll offset, at least 0 (a pull past the top reads 0). It moves only
   * when the route scrolls, unlike `scrolled()`, which layout changes also call. */
  scrollY: ReturnType<typeof layoutValue<number>>;
  /** A letter handle's grip is visible or takes input (from a scroll until it has faded out): the
   * route's own scroll indicator gives way to it only then. */
  handleMounted: ReturnType<typeof layoutValue<boolean>>;
  visibleItem: ReturnType<typeof layoutValue<number>>;
  /** The large letter of a fast scroll is on show: the handle's own small one gives way. */
  fastLetter: ReturnType<typeof layoutValue<boolean>>;
  lettersShown: ReturnType<typeof layoutValue<boolean>>;
  /** The letters are drawn and `enterLetters` can focus one: a grid may claim the end-ward exit. */
  lettersEnterable: ReturnType<typeof layoutValue<boolean>>;
  /** Undefined without a library grid, null while the mounted grid measures. */
  gridLane: ReturnType<typeof layoutValue<GridLane | null | undefined>>;
  /** Measure the mounted grid's lane again: the route moved in the window without a new layout. */
  measureLane?(): void;
  /** Window y where the route's content stops being covered by the toolbar or shell bar. */
  contentTop?: number;
  toolbar?: HostInstance;
  enterLetters?(): boolean;
  /** Forget the current fast-scroll gesture (a jumped window reset or programmatic scroll). */
  resetFastScroll?(): void;
  /** The route's own focus handoff to a jumped window's first poster: it outlives the letter strip. */
  jumpFocus?: { focusAfterJump(targetStart: number): void };
  /** Request focus for the grid's first card, drawing it first if it is not (a grid that draws only
   * rows near focus offers this); false while there is no such card. One request until focus lands
   * anywhere or `dropFocusFirst`: later calls re-issue only a request native focus never answered. */
  focusFirst?(): boolean;
  dropFocusFirst?(): void;
  /** Focus landed since `focusFirst` asked: a caller with no confirmation of its own stops there. */
  focusFirstAnswered?(): boolean;
  scrollToTop?(): void;
  grid(): void;
  drawn(): void;
  revealHomeSecondary(): void;
  /** The route scrolled: grids drawing ahead of the viewer hear of it. */
  scrolled(): void;
  onScroll(listener: () => void): () => void;
  heroEnds: Map<object, number>;
}

export const RouteLayout = createContext<RouteLayoutValue | null>(null);

/** How the route shows its letters, decided once from the subscribed pointer and form factor
 * (letter-overlay's useLetterFacts). */
export interface LetterFactsValue {
  mode?: 'strip' | 'handle';
  /** The primary pointer is a finger (native hosts, or a coarse pointer on web): finger-sized rows. */
  coarse: boolean;
}
export const LetterFacts = createContext<LetterFactsValue>({ coarse: false });

/** What a host draws first in a route's own scroll, before the document's nodes (SkinRoute's `lead`). */
export const RouteLead = createContext<ReactNode>(null);

/** TV Home reserves the measured height of its lead before mounting the hero. */
export const HomeLeadLayout = createContext<{ height: number | null; viewportHeight: number } | undefined>(undefined);

export const HomeScrollFocus = createContext<HomeFocus | null>(null);

/** A horizontal row's scroll, which its lazily drawn items hear of (LazyRepeat). */
export const RowScroll = createContext<ScrollListeners | null>(null);

/** The shell's navigation row (`fit: 'nav'`) reports the destinations it has no room for here. */
export const NavFit = createContext<((out: string[] | undefined) => void) | null>(null);

export const ShellHeader = createContext<{
  headers: RNode[];
  decorationLimits: ReadonlyMap<RNode, number>;
  height: number;
  bottom: number;
  flowHeight: number;
  overlayBottom: number;
  setLayout(y: number, height: number, overlapsHome: boolean, overlay: boolean): void;
  hero: boolean;
  paint: ReturnType<typeof createHeaderPaint>;
} | null>(null);

export const HomeFocusOwner = createContext<ReturnType<typeof homeFocusOwner<object, object>> | null>(null);
export const HomeHeaderControl = createContext<ReturnType<typeof preferredFocusDestination<Focusable>> | null>(null);
/** The header control Up leads to: Home's own on Home, otherwise the open section's. */
export const HomeHeaderDestination = createContext<Focusable | undefined>(undefined);
export const HomeEntryControl = createContext<ReturnType<typeof preferredFocusDestination<number>> | null>(null);
export const HomeEntryDestination = createContext<number | undefined>(undefined);

export const InHeader = createContext(false);

/** Inside the hidden copy that measures a navigation row: boxes draw their layout only. */
export const Measuring = createContext(false);

export const AView = Animated.View;

export const frameFor = (node: RNode) => web || needsAnimatedFrame(node) ? AView : View;

export const web = Platform.OS === 'web';

// The section body occupies the window even when the shell's controls sit inside side insets.
export const FullWidthSection = createContext(false);

/** Clip a layer in its own stacking context. An inset moves only the paint edge, so
 * covering a route keeps the same scroll viewport and focus coordinates for Back. */
export function PaintBoundary({ children, top = 0, clip = true }: { children: ReactNode; top?: number; clip?: boolean }) {
  return (
    <View style={{ flex: 1, minHeight: 0, overflow: clip ? 'hidden' : undefined, zIndex: clip ? 0 : undefined, marginTop: top }}>
      <View style={{ flex: 1, minHeight: 0, marginTop: -top }}>{children}</View>
    </View>
  );
}

export function detailRoute(host: SkinHost, node: RNode): boolean {
  return host.env.route === 'title' || host.env.route === 'person' || node.testId === 'detail-route';
}

/** A menu's leaving motion: it lifts a little and fades, quicker than it came (presence.tsx). It
 * takes no presses while it goes. */
export const MENU_LEAVE = {
  animationName: { from: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] }, to: { opacity: 0, transform: [{ translateY: -4 }, { scale: 0.97 }] } },
  animationDuration: MOTION.quick, animationTimingFunction: EASE_IN, animationFillMode: 'both', pointerEvents: 'none',
};

/** A screen press with its arguments and optimistic patch filled where it was drawn. */
export function screenPress(press: RPress, arg: string, node: RNode, ctx: Ctx, env: Env): ScreenPress {
  const args = Object.fromEntries(Object.entries(press.args ?? {}).map(([name, value]) => {
    const raw = press.argValues?.[name];
    return [name, raw ? screenArg(raw(ctx, env), fill(value, ctx, env), ctx) : fill(value, ctx, env)];
  }));
  const o = press.optimistic;
  return {
    action: press.action, arg, args,
    ...(o ? { optimistic: { ...(o.record ? { record: fill(o.record, ctx, env) } : {}), ...(o.source ? { source: o.source } : {}), path: o.path,
      value: o.raw ? screenArg(o.raw(ctx, env), fill(o.value, ctx, env), ctx) : fill(o.value, ctx, env) } } : {}),
    control: fill(node.id, ctx, env) || fill(node.testId, ctx, env) || fill(node.label, ctx, env) || `${press.action}:${arg}`,
  };
}

/** A whole-hole argument's raw value when it is one a plugin action takes, else its text. */
function screenArg(raw: unknown, text: string, ctx: Ctx): ScreenArg {
  const value = ctx.screen ? derefValue(raw, ctx.screen.record) : raw;
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) return value as string[];
  return text;
}

/** How many times a node's onChange value has changed while drawn (screens). */
export const ChangeCount = createContext(0);

/** A node's onChange motion while it plays (after a change), else nothing. */
export function useChangeMotion(node: RNode, still: boolean): Record<string, unknown> | undefined {
  const changes = useContext(ChangeCount);
  return node.onChange && changes > 0 ? animation(node.onChange.motion, {}, still, 0) : undefined;
}

/** Whether a node's motion depends on its screen being active: only an endless one does. */
export function readsActivity(node: RNode): boolean {
  return node.motion?.iterations === 'infinite';
}

const MOVES = new Set(['scale', 'translate', 'rotate', 'transition', 'animation']);

export function filled(css: CssT | undefined, c: Ctx, e: Env, still: boolean): Css {
  const out: Css = {};
  for (const [row, value] of Object.entries(css ?? {})) {
    if (still && MOVES.has(row)) continue;
    const text = fillRow(row, value, c, e);
    if (text !== undefined) out[row] = text;
  }
  return out;
}

export interface Interaction { hover: boolean; focus: boolean; active: boolean }

/** The rows in force: the first holding state's layer (or the base), its overlays, then pressed and disabled. */
export function rowsFor(node: RNode, c: Ctx, e: Env, ui: Interaction, group: GroupState | null, disabled: boolean): Css {
  // The holding state's overlays replace the node's; a state without one keeps the node's (docs/skin-schema.md).
  const state: Layer | undefined = node.states.find(s => holds(s.when, c, e))?.layer;
  const look = (kind: 'hover' | 'focus' | 'groupHover' | 'groupFocus') => state?.[kind] ?? node.base[kind];
  const rows: Css = filled((state ?? node.base).style, c, e, false);
  // `outline: auto` in a plain style is the platform's focus ring (CSS's :focus-visible outline):
  // it draws only while the node is focused. Written inside a focus look, it applies as written.
  const ring = rows.outline === 'auto';
  if (ring) delete rows.outline;
  const overlay = (css: CssT | undefined) => Object.assign(rows, filled(css, c, e, e.still));
  if (group?.hover) overlay(look('groupHover'));
  if (group?.focus) overlay(look('groupFocus'));
  if (ui.hover) overlay(look('hover'));
  // On TV, focus is the only pointer: a node with a hover look and no focus look shows its hover look.
  if (ui.focus) overlay(look('focus') ?? (Platform.isTV ? look('hover') : undefined));
  if (ui.focus && ring && rows.outline === undefined) rows.outline = 'auto';
  if (ui.active) overlay(node.active);
  if (disabled) overlay(node.disabledStyle);
  if (c.row && e.route === 'home' && e.lite) flattenShelfPaint(rows, node.kind === 'box' && !!node.cardFrame);
  return rows;
}

const cache = new Map<string, unknown>();

function cached<T>(key: string, make: () => T): T {
  key = `${liteRender()}:${key}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit as T;
  const value = make();
  if (cache.size > 6000) cache.clear();
  cache.set(key, value);
  return value;
}

export function split(rows: Css): { own: Css; inherited: Css } {
  const own: Css = {}, inherited: Css = {};
  for (const [row, v] of Object.entries(rows)) (INHERITED.has(row) ? inherited : own)[row] = v;
  return { own, inherited };
}

/** CSS flex items shrink, but a column item never below its content (min-height: auto); Yoga has
 * no automatic minimum, so natively a column's items keep their size unless the document says
 * how they shrink. Row items shrink, as CSS's do, so long text can ellipsize. */
export function shrinkFor<T extends object>(style: T, own: Css, parent: 'row' | 'column'): T {
  if (web || parent === 'row' || own['flex-shrink'] !== undefined || own.flex !== undefined) return style;
  return { ...style, flexShrink: 0 };
}

const nativeRadius = new WeakMap<RNode, boolean>();

export function stableRadiusFor(node: RNode): boolean {
  if (Platform.OS !== 'android') return false;
  const known = nativeRadius.get(node);
  if (known !== undefined) return known;
  const hasRadius = (css?: CssT) => css?.['border-radius'] !== undefined;
  const found = hasRadius(node.active) || hasRadius(node.disabledStyle)
    || [node.base, ...node.states.map(state => state.layer)].some(layer =>
      [layer.style, layer.hover, layer.focus, layer.groupHover, layer.groupFocus].some(hasRadius));
  nativeRadius.set(node, found);
  return found;
}

export const viewportWidth = (viewport: Viewport) => viewport.width;

export const viewportHeight = (viewport: Viewport) => viewport.height;

export const viewportHeaderTop = (viewport: Viewport) => viewport.headerTop;

export function boxTranslation(rows: Css, fontSize: number, stableRadius = false, scaleViewportUnits = false) {
  return cached(`box|${fontSize}|${stableRadius}|${scaleViewportUnits}|${JSON.stringify(rows)}`,
    () => memoizeViewportStyle(viewport => boxStyle(rows, { ...measure(viewport, fontSize), scaleViewportUnits }, stableRadius)));
}

export function translatedBox(rows: Css, viewport: Viewport, fontSize: number, stableRadius = false) {
  return boxTranslation(rows, fontSize, stableRadius)(viewport);
}

export function textTranslation(rows: Css, fontSize: number) {
  return cached(`text|${faceRevision()}|${fontSize}|${JSON.stringify(rows)}`,
    () => memoizeViewportStyle(viewport => textStyle(rows, measure(viewport, fontSize))));
}

/** `group` is a web (ARIA) role only: React Native's Android accessibility delegate throws on it
 * (opening a title page closed the app) and iOS has no such role. Native draws a group as a plain
 * view, which TalkBack and VoiceOver already read as one. */
const GROUP_ROLE = Platform.OS === 'web' ? 'group' : undefined;

export function a11yProps(node: RNode, c: Ctx, e: Env) {
  const role = node.role === 'heading' ? 'header' : node.role === 'button' ? 'button' : node.role === 'link' ? 'link' : node.role === 'tab' ? 'tab' : node.role === 'img' ? 'image' : node.role === 'group' ? GROUP_ROLE : node.role === 'region' ? 'summary' : undefined;
  // The first state that holds may rename the control (a pause button that becomes play).
  const named = node.states.find(state => holds(state.when, c, e))?.layer.label ?? node.label;
  const label = named ? fill(named, c, e) : undefined;
  const state = node.a11y && {
    selected: node.a11y.selected ? holds(node.a11y.selected, c, e) : undefined,
    expanded: node.a11y.expanded ? holds(node.a11y.expanded, c, e) : undefined,
    checked: node.a11y.checked ? holds(node.a11y.checked, c, e) : undefined,
  };
  const current = node.a11y?.current ? holds(node.a11y.current, c, e) : undefined;
  const pressed = node.a11y?.pressed ? holds(node.a11y.pressed, c, e) : undefined;
  const webRole: 'status' | 'navigation' | 'dialog' | undefined =
    web && (node.role === 'status' || node.role === 'navigation' || node.role === 'dialog') ? node.role : undefined;
  return {
    accessibilityRole: role,
    role: webRole,
    accessibilityLiveRegion: node.role === 'status' && (web || Platform.OS === 'android')
      ? ('polite' as const) : undefined,
    accessibilityLabel: label || undefined,
    accessibilityState: state,
    ...(web && node.role === 'heading' && node.level ? { 'aria-level': node.level } : {}),
    ...(web && current !== undefined ? { 'aria-current': current ? 'page' : undefined } : {}),
    ...(web && pressed !== undefined ? { 'aria-pressed': pressed } : {}),
    ...(web && node.a11y?.haspopup ? { 'aria-haspopup': node.a11y.haspopup } : {}),
    ...(web && node.a11y?.title ? { title: fill(node.a11y.title, c, e) } : {}),
    accessibilityElementsHidden: node.hidden || undefined,
    importantForAccessibility: node.hidden ? ('no-hide-descendants' as const) : undefined,
    testID: node.testId ? fill(node.testId, c, e) : undefined,
    nativeID: node.id ? fill(node.id, c, e) : undefined,
  };
}

/** Rows drawn as the viewer nears them: Android, and any host on the lightweight tier. */
export const lazyRepeats = () => Platform.OS === 'android' || liteRender();

/** The document's ui block, resolved once per document. */
const uis = new WeakMap<ResolvedDocument['document'], ReturnType<typeof resolveUi>>();

export function uiOf(doc: ResolvedDocument) {
  let ui = uis.get(doc.document);
  if (!ui) {
    ui = resolveUi(doc.document.ui);
    uis.set(doc.document, ui);
  }
  return ui;
}

export const IDLE: Interaction = { hover: false, focus: false, active: false };

/** Whether the document gives a press box a look for focus: its focus look, else its hover look
 * (on TV focus shows the hover look), or a group whose members show its focus. */
export function focusLook(node: RNode): boolean {
  if (node.group) return true;
  return [node.base, ...node.states.map(s => s.layer)].some(layer => layer.focus || layer.hover || layer.style.outline === 'auto');
}
