import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { useGuideCovered, useLiveContext } from './live';
import { androidGuidePress, remoteDirection } from './navigation';
import type { Focusable } from '../../escape';
import { capturesTvRemote, guidedTvFocus, remoteEventSource } from '../../tv-focus';
import { useDirectionQuiet, useRemote, pressed } from '../player/remote';
import { heldGuideDirection } from './held-direction';
import { holdBack } from '../../menu-key';

type Key = (key: string, prevent: () => void, sequence?: number, repeat?: boolean) => void;
interface Entry {
  target: Focusable;
  key?: Key;
  quiet?: (sequence: number) => void;
  toolbar?: boolean;
  nativeGrid?: boolean;
  focusChanged?(focused: boolean): void;
}
interface Navigation {
  register(id: string, entry: Entry | null): void;
  focused(id: string): void;
  blurred(id: string): void;
  /** True when the target already owns focus or has acknowledged this request. */
  request(id: string): boolean;
  toolbar(): void;
  enter(): void;
  inGrid(): boolean;
  /** Back, Menu or Escape in the grid hands focus to the top bar. */
  escape(): void;
  /** Up from the first channel on a TV: focus the top bar. */
  top(): void;
  /** An open menu owns the remote from the press that opens it: a direction that arrives before the menu is
   * drawn must not reach the grid behind it. */
  menu(open: boolean): void;
  /** Back to top: the guide goes back to its first channel at now; focus stays where it is. */
  rewind(): void;
}
export const GuideRegion = createContext<'header' | 'toolbar'>('header');
export function GuideToolbar({ children }: { children: ReactNode }) { return <GuideRegion.Provider value="toolbar">{children}</GuideRegion.Provider>; }
export const GuideNavigation = createContext<Navigation | null>(null);
export const GuideNativeFocus = createContext<{ target?: number; setTarget(target?: number): void } | null>(null);
export const useGuideNavigation = () => useContext(GuideNavigation);
const HeldDirection = createContext<ReturnType<typeof heldGuideDirection> | null>(null);
export const useHeldGuideDirection = () => useContext(HeldDirection);
const inactive = () => false;
const unsubscribed = () => () => {};
export function useGuideLightweight() {
  const held = useHeldGuideDirection();
  return useSyncExternalStore(held?.subscribe ?? unsubscribed, held?.snapshot ?? inactive, held?.snapshot ?? inactive);
}


/** Native and DOM targets share one pending destination. Mounting it fulfils the request. */
export function GuideFocusScope({ children, enter, leave, moveFromSelection, escape, top, rewind, active: shown = true }: {
  children: ReactNode; enter(): void; leave(): void; moveFromSelection?(key: string): void;
  escape(): void; top(): void; rewind(): void; active?: boolean;
}) {
  const covered = useGuideCovered();
  const active = shown && !covered;
  const held = useMemo(heldGuideDirection, []);
  useEffect(() => held.clear, [held]);
  const nativeGuide = useLiveContext()?.GuideSurface !== undefined;
  const [gridTag, setGridTag] = useState<number | undefined>();
  const nativeFocus = useMemo(() => ({ target: active ? gridTag : undefined, setTarget: setGridTag }), [active, gridTag]);
  const enabled = useRef(active); enabled.current = active;
  const latest = useRef(enter); latest.current = enter;
  const moveSelection = useRef(moveFromSelection); moveSelection.current = moveFromSelection;
  const leaving = useRef(leave); leaving.current = leave;
  const escaping = useRef({ escape, top, rewind }); escaping.current = { escape, top, rewind };
  // On a TV, Back (Menu) is the guide's while the grid has focus: the first press goes to the top
  // bar; once focus is there the key is the system's again, so a second press backs out as usual.
  const releaseBack = useRef<(() => void) | undefined>(undefined);
  const holdGridBack = (on: boolean) => {
    if (on && !releaseBack.current && Platform.isTV) {
      releaseBack.current = holdBack(() => {
        holdGridBack(false);
        escaping.current.escape();
        return true;
      });
    } else if (!on && releaseBack.current) {
      const release = releaseBack.current;
      releaseBack.current = undefined;
      release();
    }
  };
  useEffect(() => () => holdGridBack(false), []);
  const repeating = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const stopRepeat = () => { clearInterval(repeating.current); repeating.current = undefined; };
  useEffect(() => stopRepeat, []);
  const state = useMemo(() => {
    const entries = new Map<string, Entry>();
    let current = '', blurredFrom = '', pending = '', toolbar = '', gridOwned = false, menuOpen = false;
    const move = (id: string, entry: Entry) => {
      if (entry.target.requestTVFocus) {
        entry.target.requestTVFocus();
        return;
      }
      const target = entry.target as HTMLElement;
      target.focus?.({ preventScroll: true });
      // A host can accept focus while React is replacing the old cell, without
      // delivering its React focus callback. Read the host's focus before
      // publishing the new programme or moving on to another step.
      if (target.ownerDocument?.activeElement === target && current !== id) {
        entries.get(current || blurredFrom)?.focusChanged?.(false);
        navigation.focused(id);
        entry.focusChanged?.(true);
      }
    };
    const navigation: Navigation = {
      register(id, entry) {
        if (!entry) {
          entries.delete(id);
          // A viewport commit may replace the host for the same programme.
          // Keep its logical focus until a different target actually takes it.
          if (!pending && gridOwned && (current === id || blurredFrom === id)) pending = id;
          return;
        }
        entries.set(id, entry);
        if (enabled.current && pending === id) { pending = ''; move(id, entry); }
      },
      focused(id) {
        if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1') (globalThis as typeof globalThis & { __velaGuideFocus?: string }).__velaGuideFocus = id;
        const previous = gridOwned, previousId = current || blurredFrom;
        blurredFrom = '';
        current = id; gridOwned = Boolean(entries.get(id)?.key || entries.get(id)?.nativeGrid);
        holdGridBack(gridOwned);
        if (!gridOwned) { if (entries.get(id)?.toolbar) toolbar = id; if (previous || previousId && previousId !== id) { pending = ''; leaving.current(); } } },
      blurred(id) { if (current === id) { blurredFrom = id; current = ''; stopRepeat(); if (Platform.OS !== 'web') { gridOwned = false; holdGridBack(false); pending = ''; leaving.current(); } } },
      request(id) {
        pending = '';
        // The TV anchor already owns native focus while logical programme focus moves.
        // Re-requesting UIKit focus on every remote repeat scans the whole mounted grid.
        if (current === id && entries.has(id)) return true;
        pending = id;
        const entry = entries.get(id);
        if (entry) { pending = ''; move(id, entry); }
        return current === id && Boolean(entry);
      },
      toolbar() { navigation.request(entries.has(toolbar) ? toolbar : 'guide-toolbar-now'); },
      enter() { latest.current(); },
      inGrid() { return gridOwned; },
      escape() { stopRepeat(); escaping.current.escape(); },
      top() { stopRepeat(); escaping.current.top(); },
      menu(open) { menuOpen = open; if (open) stopRepeat(); },
      rewind() { stopRepeat(); escaping.current.rewind(); },
    };
    return { navigation, deactivate() { current = ''; blurredFrom = ''; pending = ''; gridOwned = false; holdGridBack(false); leaving.current(); }, externalFocus(target: EventTarget | null) {
      if (target instanceof Element && target.closest('[data-vela-guide-surface]')) return;
      if (target === document.body || [...entries.values()].some(entry => entry.target === target)) return;
      if (gridOwned || current || blurredFrom) { pending = ''; leaving.current(); } current = ''; blurredFrom = ''; gridOwned = false;
    }, quiet(sequence: number) { entries.get(current)?.quiet?.(sequence); }, key(key: string, sequence?: number, repeat?: boolean) {
      if (menuOpen) return true;
      const entry = entries.get(current);
      if (!entry) return false;
      if (entry.key) entry.key(key, () => {}, sequence, repeat);
      else if (entry.toolbar && key === 'ArrowDown') latest.current();
      return true;
    } };
  }, []);
  useEffect(() => { if (!active) { stopRepeat(); state.deactivate(); } }, [active, state]);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const focus = (event: FocusEvent) => state.externalFocus(event.target);
    document.addEventListener('focusin', focus);
    return () => document.removeEventListener('focusin', focus);
  }, [state]);
  useDirectionQuiet(active && !nativeGuide, sequence => state.quiet(sequence));
  useRemote(event => {
    if (!enabled.current || nativeGuide) return;
    const key = remoteDirection(event.eventType);
    if (!key) return;
    if (capturesTvRemote()) {
      const press = androidGuidePress(event);
      if (press === 'release') stopRepeat();
      if (press === 'start' || press === 'repeat') state.key(key, event.directionSequence, press === 'repeat');
      return;
    }
    if (/^long/i.test(event.eventType)) {
      if (Number(event.eventKeyAction) === 0) {
        if (!repeating.current) {
          state.key(key, undefined, true);
          repeating.current = setInterval(() => state.key(key, undefined, true), 150);
        }
      } else stopRepeat();
      return;
    }
    if (pressed(event) && !state.key(key) && remoteEventSource() === 'android' &&
        (!event.focus || event.focus === 'none')) moveSelection.current?.(key);
  });
  return <HeldDirection.Provider value={held}><GuideNavigation.Provider value={state.navigation}>
    <GuideNativeFocus.Provider value={guidedTvFocus() && nativeGuide ? nativeFocus : null}>{children}</GuideNativeFocus.Provider>
  </GuideNavigation.Provider></HeldDirection.Provider>;
}
