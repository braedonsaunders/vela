// A route's first TV focus. A route that opens (a title page over home) puts focus on its primary
// action (Resume, Play), or its first piece of content (a season, an extra). Otherwise the focus
// engine takes the top-left-most control on screen, which is the shell's logo.
//
// Only while the route opens: once the viewer has moved focus to anything in it (a press, a widget,
// the search field) or the opening window passes, nothing is moved for them any more. Focus the
// engine gives on its own (the first control on screen, a hero's carousel dot) does not count. Content drawn
// later (search results, more rows) never takes focus by itself. A control that starts below the
// first screen is never chosen, so a route always opens at its top.
import { createContext, useContext, useMemo } from 'react';
import { Dimensions, Platform } from 'react-native';
import type { Focusable } from './escape';
import { interruptsReturnFocus, isOpeningDirection, openingPressSince } from './route-focus-policy';
import { firstFocus, type RouteFocus } from './first-focus';
import { deferOpeningFocus } from './opening-hold';
import { viewerScrolledSince } from './opening-scroll';
import { LaunchInteractive } from './launch-signal';
import { hasAutonomousFocus, isTvFocus } from './tv-focus';
import { observeRemote } from './widgets/player/remote';

export type { RouteFocus } from './first-focus';

export const RouteFocusContext = createContext<RouteFocus | null>(null);

/** When the viewer last pressed or swiped on the remote (focus changes are not theirs). */
let lastViewerPress = 0;
let lastViewerDirection = 0;
let directionVersion = 0;
let lastOpeningPress = 0;
let lastReturnInterrupt = 0;
let listening = false;
function listen(): void {
  if (listening) return;
  const listener = observeRemote(event => {
    if (event.eventType === 'focus' || event.eventType === 'blur') return;
    lastViewerPress = Date.now();
    if (interruptsReturnFocus(event.eventType)) {
      lastReturnInterrupt = lastViewerPress;
      lastOpeningPress = lastViewerPress;
    }
    if (isOpeningDirection(event.eventType)) {
      lastViewerDirection = lastViewerPress;
      directionVersion++;
    }
  });
  listening = !!listener;
}

/** The route's first focus for directional clients; native touch leaves focus to the viewer. */
export function useRouteFocus(enabled = Platform.isTV): RouteFocus | null {
  const interactive = useContext(LaunchInteractive);
  enabled = enabled && interactive;
  if (isTvFocus() && enabled) listen();
  return useMemo(() => enabled ? firstFocus({
    move, defer: deferOpeningFocus, viewerMovedSince, pressedSince,
    autonomousFocus: hasAutonomousFocus(),
    activeElement: () => Platform.OS === 'web' ? document.activeElement : undefined,
    whenLaidOut: (target, titlePrimary, ready) => {
      requestAnimationFrame(() => {
        if (titlePrimary && Platform.isTV) ready();
        else onFirstScreen(target, visible => { if (visible) ready(); });
      });
    },
  }) : null, [enabled]);
}

export function useRouteFocusContext(): RouteFocus | null {
  return useContext(RouteFocusContext);
}

interface Measurable {
  measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void;
}

/** Answers whether the control starts on the first screen. Only its top counts: a control still
 * rising into place (a hero's entrance) measures lower than it will stand. */
function onFirstScreen(target: Focusable, answer: (visible: boolean) => void): void {
  const measurable = target as Measurable;
  if (!measurable.measureInWindow) {
    answer(true);
    return;
  }
  measurable.measureInWindow((_x, y, _width, height) => {
    answer(height > 0 && y < Dimensions.get('window').height);
  });
}

/** Whether the viewer has pressed or swiped on the remote since `time` (TV; never elsewhere). */
export function viewerPressedSince(time: number): boolean {
  if (isTvFocus()) listen();
  return lastViewerPress > time;
}

export function viewerInterruptedReturnSince(time: number): boolean {
  if (isTvFocus()) listen();
  return lastReturnInterrupt > time;
}

/** A direction cancels a pending focus handoff, including events in the same millisecond. */
export function viewerDirectionVersion(): number {
  listen();
  return directionVersion;
}

/** A fresh direction counts immediately. The select that opened the route may still send its key-up. */
function pressedSince(opened: number): boolean {
  return openingPressSince(opened, lastViewerDirection, lastOpeningPress);
}

/** A remote press, or on the web a wheel, touch, press or scrolling key: the viewer has taken over
 * the opening page, so its first focus is not asked for again (nor the page pulled back up). */
export function viewerMovedSince(opened: number): boolean {
  return pressedSince(opened) || viewerScrolledSince(opened);
}

function move(target: Focusable, opened: number): void {
  if (Platform.OS === 'web') {
    // Browser focus normally scrolls the opening Resume/Play control toward the centre. Keep the
    // detail artwork and title at the top while still placing keyboard focus on the action; a
    // page the viewer has already moved (wheel, trackpad, touch, scrolling keys) is left where
    // they put it.
    (target as Focusable & { focus?(options?: FocusOptions): void }).focus?.({ preventScroll: true });
    const requested = document.activeElement;
    requestAnimationFrame(() => {
      if (viewerScrolledSince(opened) || document.activeElement !== requested) return;
      const active = document.activeElement;
      const route = active?.closest('[role="dialog"], main');
      if (!route) return;
      for (const element of Array.from(route.querySelectorAll<HTMLElement>('*'))) {
        if (element.scrollTop) element.scrollTop = 0;
      }
    });
  } else if (target.requestTVFocus) target.requestTVFocus();
  else target.focus?.();
}
