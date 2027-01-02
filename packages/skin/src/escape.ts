import { openScopeFlags, pressFocusTarget, pressTakesFocus, successor } from './escape-policy';
import { ScreenActive } from './screen-active';
// Escape on a document's menus (docs/skin-schema.md, `escape`): Escape anywhere on the page, or
// Back on a TV remote or Android (Menu on tvOS), clears the open flags of the innermost node that
// names them and returns focus to its `returnFocus` element, else to the press button that opened
// the flag. On TV an open scope takes focus when it opens and keeps it until it closes.
// Press buttons register here by element id, so focus can be moved to one by id (Escape's
// returnFocus, and a press's `focus`).
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { msg } from '@vela/core';
import { useHost } from './host';
import { selectEnv } from './host-source';
import { holdBack } from './menu-key';
import { pageFocusTarget, restoreRouteFocus, returnFocusOpener, returnFocusTarget, type PageFocusPosition } from './route-focus-policy';
import { viewerDirectionVersion, viewerInterruptedReturnSince } from './route-focus';
import { noteRestoredScroll, viewerScrolledSince } from './opening-scroll';
import { navMenuFrame } from './nav-fit';
import { isTvFocus, isTvFormFactor } from './tv-focus';

/** A press button that can take focus: a DOM element on the web, a native view on TV. */
export interface Focusable {
  focus?(): void;
  requestTVFocus?(): void;
  measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void;
}

interface Scope {
  /** How many escape nodes enclose this one: the innermost open scope wins. */
  level: number;
  /** Registration order, which breaks ties between siblings: the later one is drawn over. */
  order: number;
  /** Clears the scope's open flags and returns focus; answers whether any flag was open. */
  escape(): boolean;
  isOpen(): boolean;
}

const scopes = new Set<Scope>();
const targets = new Map<string, { view: Focusable; reveal?: (view: Focusable, full: boolean) => void }>();
const webNavMenus = new Map<string, number>();
const openers = new Map<string, Focusable>();
/** Press buttons that are drawn now, by what they do (`action:arg`), and the one pressed last (the
 * opener of the route on top). A row that refreshes while a route is over it (Continue Watching
 * after playback) draws its cards anew; the opener is then found again by what it does. */
const mounted = new Map<Focusable, string>();
const mountedScopes = new WeakMap<Focusable, () => boolean>();
/** A retained section shell can report focus eligibility without remounting its buttons. */
export const SectionPressScope = createContext<(() => boolean) | undefined>(undefined);
interface PageOpener { scope: PageFocus; position: PageFocusPosition }
const pageButtons = new WeakMap<Focusable, PageOpener>();
interface Pressed { target: Focusable; does: string; focusId?: string; page?: PageOpener }
let lastPressed: Pressed | null = null;
const Level = createContext(0);
let registered = 0;
let unlisten: (() => void) | undefined;

/** Move focus to the press button with this element id, or on the web to any focusable element
 * with that id (a widget's own field, such as vela-search); false when none is drawn. */
export function focusElement(id: string, reveal = false, page?: PageFocus): boolean {
  const registered = targets.get(id);
  const target = page ? page.named(id) : registered?.view ?? domElement(id);
  if (!target) return false;
  focusOn(target);
  if (reveal && registered?.view === target) registered.reveal?.(target, true);
  return true;
}

/** What is drawn under this name, for a host that links controls by their native views. */
export const namedTarget = (id: string): Focusable | undefined => targets.get(id)?.view;

/** Check after the press commits: an opened navigation scope owns its initial focus. */
export function focusAfterPress(id: string): void {
  requestAnimationFrame(() => {
    if (!webNavMenus.has(id)) focusElement(id);
  });
}

function domElement(id: string): Focusable | undefined {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
  const element = document.getElementById(id)
    ?? document.querySelector<HTMLElement>(`[data-testid=${JSON.stringify(id)}]`)
    ?? undefined;
  // A box that is not itself a control (a menu a press opens) gives focus to its first control.
  if (!element || element.hasAttribute('tabindex') || element.matches('a[href], button, input, select, textarea')) return element;
  return element.querySelector<HTMLElement>('[tabindex]:not([tabindex="-1"]), a[href], button, input, select, textarea') ?? element;
}

/** A ref callback that registers a press button under its element id while it is mounted. */
export function focusTarget(id: string | undefined, reveal?: (view: Focusable, full: boolean) => void) {
  return (target: Focusable | null) => {
    if (!id || !target) return;
    const registered = { view: target, reveal };
    targets.set(id, registered);
    return () => {
      if (targets.get(id) === registered) targets.delete(id);
    };
  };
}

/** A ref callback's registration of a drawn press button; the returned cleanup forgets it. */
export function trackButton(target: Focusable | null, does: string, scope?: () => boolean) {
  if (!target) return undefined;
  mounted.set(target, does);
  if (scope) mountedScopes.set(target, scope);
  return () => {
    mounted.delete(target);
    mountedScopes.delete(target);
  };
}

/** Move focus to a drawn press button that does one of `does` (`action:arg`), trying them in order:
 * how a page hands focus to the shell's destination for itself (the guide's Back to the top bar).
 * False when none is drawn. */
export function focusPressDoing(does: readonly string[]): boolean {
  const target = pressFocusTarget(does, mounted, target => mountedScopes.get(target)?.() !== false);
  if (!target) return false;
  focusOn(target);
  return true;
}

/** Remember the button pressed last: a route it opens returns focus to it when it closes. */
export function notePress(button: Focusable | null, does: string, focusId?: string): void {
  lastPressed = button ? { target: button, does, focusId, page: pageButtons.get(button) } : null;
  pressedAt = Date.now();
}

/** On the web a pressed button holds focus as Chromium leaves it, so the keyboard carries on from
 * it: PageDown and Space scroll the page it is on (escape-policy.ts, pressTakesFocus). */
export function focusPressed(button: Focusable | null): void {
  if (!button || Platform.OS !== 'web' || typeof document === 'undefined') return;
  if (!pressTakesFocus(document.activeElement, document.body) || !(button as { isConnected?: boolean }).isConnected) return;
  (button as { focus?(options?: { preventScroll?: boolean }): void }).focus?.({ preventScroll: true });
}

/** How soon after its press a button that leaves is taken to have been redrawn by that press. */
const REDRAW_MS = 1000;
let pressedAt = 0;

/** On the web, the button just pressed leaving as its own press redraws it hands focus to the
 * button drawn in its place. Safari does not focus a clicked link, so this follows the press
 * even when the redraw otherwise leaves focus on the document body. */
export function leaveButton(target: Focusable): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  const pressed = lastPressed;
  if (pressed?.target !== target || Date.now() - pressedAt > REDRAW_MS) return;
  requestAnimationFrame(() => {
    const next = successor(pressed, mounted, document.activeElement, document.body);
    if (!next) return;
    if (lastPressed === pressed) lastPressed = { ...pressed, target: next };
    (next as { focus?(options?: { preventScroll?: boolean }): void }).focus?.({ preventScroll: true });
  });
}

/** When focus is asked back again after the first frame (ms after the route comes back). */
const RETURN_RETRY_MS = [150, 400];
const TV_RETURN_RETRY_MS = [...RETURN_RETRY_MS, 900, 1600];

export const PageFocusContext = createContext<PageFocus | null>(null);
export const PageFocusGroupContext = createContext<{ row?: object; section?: object }>({});

export function PageFocusGroup({ kind, children }: { kind: 'row' | 'section'; children: ReactNode }) {
  const scope = useContext(PageFocusContext);
  const parent = useContext(PageFocusGroupContext);
  const group = useMemo(() => kind === 'row' ? { ...parent, row: {} } : { section: {} }, [kind, parent]);
  return scope ? createElement(PageFocusGroupContext.Provider, { value: group }, children) : children;
}

interface PageFocus {
  setActive(active: boolean): void;
  contentChanged(): void;
  register(target: Focusable, position: PageFocusPosition): () => void;
  focused(target: Focusable): void;
  named(id: string): Focusable | undefined;
  restore(target: Focusable, position: PageFocusPosition, allowNeighbour: boolean, interrupted: () => boolean): void;
}

export function createPageFocus(settleOpening: () => void, isChanging: () => boolean): PageFocus {
  const controls = new Map<Focusable, PageFocusPosition>();
  type Anchor = { target: Focusable; position: PageFocusPosition; direction: number; interrupted?: () => boolean };
  let active = false;
  let focused: Anchor | undefined;
  let lost: Anchor | undefined;
  let cancel: (() => void) | undefined;
  let checked = false;
  const stop = () => {
    cancel?.();
    cancel = undefined;
    lost = undefined;
    checked = false;
  };
  const queue = () => {
    if (!active || !lost || cancel) return;
    const apply = () => {
      checked = true;
      if (!lost || viewerDirectionVersion() !== lost.direction || lost.interrupted?.()) { stop(); return; }
      const exact = pageFocusTarget(lost.target, lost.position, controls, false, false);
      if (exact && exact === focused?.target) { stop(); return; }
      const target = exact ?? pageFocusTarget(lost.target, lost.position, controls, false, !isChanging());
      if (target && target !== focused?.target) {
        settleOpening();
        focusOn(target);
      }
    };
    // Retry through native layout and section entrance motion. Keep waiting for a late mount
    // after the retries finish, with no timer running until the page draws something new.
    cancel = retryReturnFocus((last) => {
      apply();
      if (last) cancel = undefined;
    }, TV_RETURN_RETRY_MS);
  };
  const scope: PageFocus = {
    setActive(next) {
      active = next;
      if (!active) { stop(); focused = undefined; }
    },
    contentChanged: queue,
    register(target, position) {
      controls.set(target, position);
      pageButtons.set(target, { scope, position });
      if (!checked && lost?.target === target && pageFocusTarget(target, lost.position, controls, false, false) === target) {
        focused = { ...lost, position };
        stop();
      } else if (focused?.target === target) focused.position = position;
      queue();
      return () => {
        controls.delete(target);
        pageButtons.delete(target);
        if (!active || focused?.target !== target || lost) return;
        lost = focused;
        focused = undefined;
        queueMicrotask(queue);
      };
    },
    focused(target) {
      const position = controls.get(target);
      if (!position || !active) return;
      focused = { target, position, direction: viewerDirectionVersion() };
      if (lost && pageFocusTarget(lost.target, lost.position, controls, focused.direction !== lost.direction, false) === target) stop();
    },
    named(id) {
      for (const [target, position] of controls) if (position.id === id) return target;
    },
    restore(target, position, allowNeighbour, interrupted) {
      if (!active) return;
      const restored = pageFocusTarget(target, position, controls, false, allowNeighbour && !isChanging());
      if (!restored) {
        if (!lost) {
          lost = { target, position, direction: viewerDirectionVersion(), interrupted };
          queue();
        }
        return;
      }
      stop();
      settleOpening();
      focusOn(restored);
    },
  };
  return scope;
}

/** Try after refs commit and again after native layout, or after a covered route finishes leaving. */
function retryReturnFocus(apply: (last: boolean, retry: boolean) => void, delays: readonly number[]): () => void {
  let timers: ReturnType<typeof setTimeout>[] = [];
  let cancelled = false;
  const frame = requestAnimationFrame(() => {
    apply(delays.length === 0, false);
    if (cancelled) return;
    timers = delays.map((ms, i) => setTimeout(() => apply(i === delays.length - 1, true), ms));
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
    timers.forEach(clearTimeout);
  };
}

/** On TV, a route that comes back to the top (Back from a title over home) puts focus back on the
 * button that left it, which is still drawn underneath; without this nothing on it shows focus.
 * A page the viewer just chose places focus itself: `chosen` is read as the page shows. */
export function useReturnFocus(focused: boolean, chosen?: () => boolean): void {
  const opener = useRef<Pressed | null>(null);
  const placed = useRef(false);
  const isChosen = useRef(chosen);
  isChosen.current = chosen;
  useLayoutEffect(() => {
    placed.current = focused && isChosen.current?.() === true;
    if (!focused || !restoreRouteFocus(Platform.OS, isTvFocus() || Platform.isTV)) return;
    // Activity can disconnect this screen before an unfocused render commits.
    return () => { opener.current = lastPressed; };
  }, [focused]);
  useEffect(() => {
    if (!focused) return;
    const pressed = returnFocusOpener(opener.current, lastPressed);
    opener.current = null;
    if (!pressed || placed.current) return;
    // Asked on the next frame, and again while the route that closed is still leaving: on Android TV
    // a title page over a row page was still in the window when the first request landed, and its
    // removal took focus with it, so nothing was focused at all. A press of the viewer's ends it.
    const returned = Date.now();
    const direction = pressed.page && isTvFocus() ? viewerDirectionVersion() : undefined;
    const interrupted = () => direction !== viewerDirectionVersion() || viewerInterruptedReturnSince(returned);
    const webTV = Platform.OS === 'web' && isTvFormFactor();
    const seasonReturn = Platform.OS === 'web' && pressed.does.startsWith('select:') && pressed.does.includes('|season|');
    const episodeReturn = Platform.OS === 'web' && pressed.does.startsWith('select:') && pressed.does.includes('|episode|');
    let revealed = false;
    const apply = (retry = false) => {
      if (pressed.page && direction !== undefined) {
        if (!interrupted()) pressed.page.scope.restore(pressed.target, pressed.page.position, retry, interrupted);
        return;
      }
      if (viewerInterruptedReturnSince(returned) || seasonReturn && (revealed || viewerScrolledSince(returned))) return;
      // While a web TV route resumes, its opener can redraw with the updated watch state.
      // Fill the gap if focus drops to the body, while respecting input or focus already placed.
      if (webTV && !episodeReturn && (viewerScrolledSince(returned) || retry && document.activeElement !== document.body)) return;
      if (episodeReturn) {
        if (viewerScrolledSince(returned)) return;
        const focus = document.activeElement;
        // As a retained season resumes, the newly laid out Play or Close can
        // take initial focus after the first attempt to restore the episode.
        if (retry && focus !== document.body && !focus?.matches('[data-testid="detail-play"], [data-testid="detail-close"]')) return;
      }
      // A detail Play button can redraw with new progress while the same action is also
      // mounted in the covered Home hero. Restore the named detail button when it returns.
      const target = webTV && pressed.focusId ? targets.get(pressed.focusId)?.view : returnFocusTarget(pressed, mounted);
      if (!target) return;
      focusOn(target);
      if (seasonReturn) {
        // The retained page can take focus before its scroll region has been laid out.
        const poster = target as HTMLElement;
        const shelf = poster.closest('[data-testid="season-shelf"]');
        if (!shelf || !shelf.getBoundingClientRect().height) return;
        noteRestoredScroll();
        shelf.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        poster.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        revealed = true;
      }
    };
    const retries = direction !== undefined || Platform.isTV || webTV || episodeReturn ? TV_RETURN_RETRY_MS : seasonReturn ? RETURN_RETRY_MS : [];
    return retryReturnFocus((_last, retry) => apply(retry), retries);
  }, [focused]);
}

/** Remember which button opened a flag, so Escape can return focus to it. */
export function noteOpener(action: string, flag: string, button: Focusable | null): void {
  if (!button || !flag) return;
  if (action === 'toggle' || action === 'open' || action === 'only') openers.set(flag, button);
}

/** Whether any of a scope's flags is open. */
export function scopeOpen(flags: string[], open: string[]): boolean {
  return flags.some(flag => open.includes(flag));
}

interface ScopeProps {
  flags: string[];
  returnFocus?: string;
  /** The scope's own view on TV (a focus guide): it takes focus when the scope opens. */
  guide?: { current: Focusable | null };
  guidedTVModal?: boolean;
  floatingShell?: boolean;
  navMenu?: { width: number; headerBottom: number };
  webNavMenuId?: string;
  children: ReactNode;
}

/** Follow the menu's committed rows, including those drawn inside a modal portal. */
function WebNavMenuFocus({ id, returnFocus, modal, children }: {
  id: string; returnFocus?: string; modal?: boolean; children: ReactNode;
}) {
  useLayoutEffect(() => {
    const menu = document.getElementById(id);
    if (!menu) return;
    let entered = false;
    const keepFocus = () => {
      const focused = document.activeElement;
      const opener = returnFocus ? targets.get(returnFocus)?.view ?? domElement(returnFocus) : undefined;
      // When a focused row is removed, WebKit may leave focus on the body or the modal itself.
      if (!menu.contains(focused) && (!entered || modal || focused === document.body || focused === opener)) {
        focusElement(id);
      }
      entered ||= menu.contains(document.activeElement);
    };
    const rows = new MutationObserver(keepFocus);
    rows.observe(menu, { childList: true, subtree: true });
    // A modal mounts its children before it makes them visible and focusable.
    const size = new ResizeObserver(keepFocus);
    size.observe(menu);
    keepFocus();
    return () => {
      size.disconnect();
      rows.disconnect();
    };
  }, [id, modal, returnFocus]);
  return children;
}

/** Wraps a node that names `escape` flags: registers its scope and counts it for its descendants. */
export function EscapeScope({ flags, returnFocus, guide, guidedTVModal, floatingShell, navMenu, webNavMenuId, children }: ScopeProps) {
  const host = useHost();
  const active = useContext(ScreenActive);
  const level = useContext(Level) + 1;
  const latest = useRef({ host, flags, returnFocus, active });
  latest.current = { host, flags, returnFocus, active };
  const open = active && selectEnv(host.env, 'flags', `scope:${flags.join(',')}`, open => scopeOpen(flags, open));
  const modal = !!navMenu || guidedTVModal || floatingShell;
  const anchored = !!navMenu;
  const [anchor, setAnchor] = useState<{ right: number; bottom: number }>();
  useLayoutEffect(() => {
    if (!open || !webNavMenuId) return;
    webNavMenus.set(webNavMenuId, (webNavMenus.get(webNavMenuId) ?? 0) + 1);
    return () => {
      const remaining = webNavMenus.get(webNavMenuId)! - 1;
      if (remaining) webNavMenus.set(webNavMenuId, remaining);
      else webNavMenus.delete(webNavMenuId);
    };
  }, [open, webNavMenuId]);

  useLayoutEffect(() => {
    if (!open || !anchored || !returnFocus) return;
    const opener = targets.get(returnFocus)?.view ?? domElement(returnFocus);
    let live = true;
    opener?.measureInWindow?.((x, y, width, height) => {
      if (live && width > 0 && height > 0) setAnchor({ right: x + width, bottom: y + height });
    });
    return () => { live = false; };
  }, [open, anchored, returnFocus]);

  // Open: Back closes it, and on TV focus moves into it once it is drawn (the guide hands focus
  // to its first item), so a menu over the page is never skipped for what lies behind it.
  useEffect(() => {
    if (!open || modal) return;
    if (Platform.isTV && guide) requestAnimationFrame(() => guide.current && focusOn(guide.current));
    if (Platform.OS === 'web') return;
    return holdBack(escapeInnermost);
  }, [open, guide, modal]);

  useEffect(() => {
    const openFlags = () => openScopeFlags(latest.current.flags, latest.current.host.env.flags, latest.current.active);
    const scope: Scope = {
      level,
      order: ++registered,
      isOpen: () => openFlags().length > 0,
      escape() {
        const open = openFlags();
        if (!open.length) return false;
        const { host: current, returnFocus: id } = latest.current;
        for (const flag of open) current.setFlag(flag, false);
        const opener = openers.get(open[0]!);
        // Focus moves once the closed menu has left the tree.
        requestAnimationFrame(() => {
          if (!latest.current.active) return;
          if (id && focusElement(id)) return;
          if (opener) focusOn(opener);
        });
        return true;
      },
    };
    scopes.add(scope);
    listen();
    return () => {
      scopes.delete(scope);
      if (!scopes.size) stopListening();
    };
  }, [level]);

  const show = () => {
    // The modal owns native focus from presentation. Its fresh guide enters at the
    // first focusable descendant, before directional input can reach the page.
    if (guide?.current) focusOn(guide.current);
  };
  const dismiss = () => { escapeInnermost(); };
  const menuFrame = navMenu && navMenuFrame(host.viewport, anchor ?? { right: host.viewport.width, bottom: navMenu.headerBottom }, navMenu.width);
  const menu = open && webNavMenuId
    ? createElement(WebNavMenuFocus, { id: webNavMenuId, returnFocus, modal, children })
    : children;
  const content = modal && open
    ? createElement(Modal, {
        visible: true, transparent: true, statusBarTranslucent: true, navigationBarTranslucent: true,
        supportedOrientations: floatingShell ? ['portrait', 'landscape'] : undefined,
        onShow: show, onRequestClose: dismiss,
      }, createElement(View, { style: StyleSheet.absoluteFill, accessibilityViewIsModal: true },
        createElement(Pressable, {
          style: StyleSheet.absoluteFill, focusable: false, accessible: !Platform.isTV, onPress: dismiss,
          accessibilityRole: 'button', accessibilityLabel: msg('ui.close'), testID: navMenu ? 'nav-menu-modal-dismiss' : 'profile-menu-modal-dismiss',
        }),
        menuFrame ? createElement(View, { pointerEvents: 'box-none', style: { position: 'absolute', ...menuFrame } }, menu) : menu,
      ))
    : navMenu ? null : menu;
  return createElement(Level.Provider, { value: level }, content);
}

/**
 * An ephemeral popover participates in the same innermost Escape/Back stack as document flags.
 * Unlike EscapeScope it owns no view-state flag; dismissing it calls its close function and puts
 * focus back on the control that opened it.
 */
export function DismissScope({ open, dismiss, returnTarget, guide, children }: {
  open: boolean;
  dismiss(): void;
  returnTarget?: Focusable | null;
  guide?: RefObject<Focusable | null>;
  children: ReactNode;
}) {
  const level = useContext(Level) + 1;
  const latest = useRef({ open, dismiss, returnTarget });
  latest.current = { open, dismiss, returnTarget };

  useEffect(() => {
    if (!open) return;
    if (Platform.isTV && guide) requestAnimationFrame(() => guide.current && focusOn(guide.current));
    if (Platform.OS === 'web') return;
    return holdBack(escapeInnermost);
  }, [open, guide]);

  useEffect(() => {
    const scope: Scope = {
      level,
      order: ++registered,
      isOpen: () => latest.current.open,
      escape() {
        if (!latest.current.open) return false;
        const { dismiss, returnTarget } = latest.current;
        dismiss();
        requestAnimationFrame(() => returnTarget && focusOn(returnTarget));
        return true;
      },
    };
    scopes.add(scope);
    listen();
    return () => {
      scopes.delete(scope);
      if (!scopes.size) stopListening();
    };
  }, [level]);

  return createElement(Level.Provider, { value: level }, children);
}

/** Whether an Escape scope still owns the key, even when a host event bypasses document. */
export function hasOpenEscapeScope(): boolean {
  for (const scope of scopes) if (scope.isOpen()) return true;
  return false;
}

/** Escape the innermost open scope; answers whether one was open. */
function escapeInnermost(): boolean {
  let innermost: Scope | undefined;
  for (const scope of scopes) {
    if (!scope.isOpen()) continue;
    const deeper = !innermost || scope.level > innermost.level;
    const later = !!innermost && scope.level === innermost.level && scope.order > innermost.order;
    if (deeper || later) innermost = scope;
  }
  return innermost ? innermost.escape() : false;
}

/** Escape on the web's keyboard; natively each open scope holds Back while it is open (EscapeScope). */
function listen(): void {
  if (unlisten || Platform.OS !== 'web' || typeof document === 'undefined') return;
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    if (escapeInnermost()) event.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  unlisten = () => document.removeEventListener('keydown', onKey);
}

function stopListening(): void {
  unlisten?.();
  unlisten = undefined;
}

export function focusOn(target: Focusable): void {
  if (target.requestTVFocus) target.requestTVFocus();
  else target.focus?.();
}
