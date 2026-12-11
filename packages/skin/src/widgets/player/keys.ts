// Shortcuts. On a keyboard: Space or K plays and pauses, J/L and the side arrows step by the viewer’s chosen intervals, the vertical arrows set the volume, M mutes, I shows the info card, F goes
// fullscreen, Escape closes a menu. On a TV remote: play/pause always toggles (Android's
// separate play, pause, rewind and fast-forward keys do what they say), Back (Menu on tvOS)
// closes an open menu; directional input wakes hidden controls and otherwise belongs to focus.
// On Android TV a press on the hidden chrome's picture also plays, pauses or steps (remote-actions.ts).
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { Platform } from 'react-native';
import { isTvFormFactor, reportsPressFocus, type FocusMove } from '../../tv-focus';
import { holdBack } from '../../menu-key';
import { fromViewer, useRemote } from './remote';
import { INFO_BUTTON, INFO_ROW_DESTINATION } from './info-access';
import { playerRemotePress, remotePress, routePressFocusEvent, type RemoteTimeline, type StepHandoff } from './remote-actions';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';
import type { PlayerBackAction } from './back-action';
import { chromeKeyAction, keyboardControl } from './key-target';

export interface Shortcuts {
  active?: boolean;
  /** The chrome stands (a hidden chrome's first press only wakes it). */
  visible: boolean;
  activity?(): void;
  /** Wake keyboard chrome. */
  wakeOnKey(): void;
  /** Show the chrome; a hidden chrome comes up with focus on the play toggle, or on the timeline. */
  wake(focus?: 'toggle' | 'timeline'): void;
  /** A menu or the chapter strip is open: arrows belong to it. */
  menuOpen: boolean;
  togglePlay(): void;
  play(): void;
  pause(): void;
  stop?(): void;
  seekBack: number;
  seekForward: number;
  seekBy(seconds: number): void;
  stepBlocked?: boolean;
  volumeBy(delta: number): void;
  toggleMute(): void;
  toggleInfo(): void;
  enterRowInfo?(move: FocusMove): boolean;
  fullscreen(): void;
  closeMenu(): void;
  backAction: PlayerBackAction;
  closeInfo(): void;
  infoOpen?: boolean;
  hideControls(): void;
  /** Live watch takes its own keys first (up and down dial channels); answers whether it took one. */
  liveKey?(key: string): boolean;
  /** A live channel with a rewind window: the side presses step through it as on a film. */
  liveSteps?: boolean;
  /** A standing alert toast takes play/pause for its Watch; answers whether it took the press. */
  alertKey?(): boolean;
}

function typing(target: EventTarget | null): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || !!element.isContentEditable);
}

export function useShortcuts(shortcuts: Shortcuts, timeline: RefObject<RemoteTimeline | null>): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  const handoff = useRef<StepHandoff | null>(null);
  const { active, visible, menuOpen, infoOpen, stepBlocked } = shortcuts;
  useLayoutEffect(() => {
    if (active === false || !visible || menuOpen || infoOpen || stepBlocked) handoff.current = null;
  }, [active, visible, menuOpen, infoOpen, stepBlocked]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const wakingKeys = new Set<string>();
    // Capture before focused controls can handle or stop propagation of Enter and Space.
    const onKeyCapture = (event: KeyboardEvent) => {
      const s = latest.current;
      if (s.active === false || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (s.infoOpen) {
        if (event.key.toLowerCase() === 'i') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) s.closeInfo();
        }
        return;
      }
      const key = event.code || event.key;
      const action = chromeKeyAction(event, s.visible);
      if (action) s.wakeOnKey();
      if (action !== 'wake-and-consume' && !(event.repeat && wakingKeys.has(key))) return;
      wakingKeys.add(key);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!wakingKeys.delete(event.code || event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onBlur = () => wakingKeys.clear();
    const onKey = (event: KeyboardEvent) => {
      const s = latest.current;
      if (s.active === false || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (s.infoOpen) return;
      s.activity?.();
      if (event.key === 'Escape' && s.menuOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        s.closeMenu();
        return;
      }
      if (s.visible && !s.menuOpen && !event.shiftKey && isTvFormFactor() && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        const active = document.activeElement;
        const id = active?.getAttribute('data-testid');
        let next = active?.nextElementSibling;
        while (next?.matches(':disabled, [aria-disabled="true"]')) next = next.nextElementSibling;
        if (event.key === 'ArrowRight' && (id === 'player-more-button' || next?.getAttribute('data-testid') === 'player-more-button')) return;
        if (event.key === 'ArrowLeft' && id === INFO_BUTTON) return;
      }
      if (event.key === 'ArrowDown' && !event.shiftKey && s.visible && !s.menuOpen && isTvFormFactor()) {
        const button = document.activeElement;
        const id = button?.getAttribute('data-testid');
        if (button === event.target && id && s.enterRowInfo?.({ direction: 'down', from: id, to: INFO_ROW_DESTINATION })) {
          event.preventDefault();
          return;
        }
      }
      if (!s.menuOpen && s.liveKey?.(event.key)) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') return;
      const arrows = event.key.startsWith('Arrow');
      if (arrows && s.menuOpen) return;
      // A button reached with the keyboard takes Space and Enter as its own press. One that only
      // holds focus because it was clicked (full screen, say) does not: Space then plays and pauses,
      // as in every web player, instead of pressing that button again.
      const onControl = keyboardControl(event.target);
      const act = (run: () => void) => {
        event.preventDefault();
        run();
      };
      // Seeking is a page shortcut, including after a pointer scrub. Release the
      // timeline's retained pointer focus before the browser switches to keyboard
      // focus-visible; Tab can deliberately return to it. Native TV focus is separate.
      const seek = (seconds: number) => {
        const timeline = document.activeElement as HTMLElement | null;
        if (timeline?.getAttribute('data-testid') === 'player-scrub') timeline.blur();
        s.seekBy(seconds);
      };
      switch (event.key) {
        case 'MediaPlay':
          act(s.play);
          return;
        case 'MediaPause':
          act(s.pause);
          return;
        case 'MediaStop':
          act(s.stop ?? s.pause);
          return;
        case 'MediaFastForward':
          act(() => seek(s.seekForward));
          return;
        case 'MediaRewind':
          act(() => seek(-s.seekBack));
          return;
        case 'MediaPlayPause':
          act(() => { if (!s.alertKey?.()) s.togglePlay(); });
          return;
        case ' ':
          if (!onControl) act(s.togglePlay);
          return;
        case 'k':
        case 'K':
          act(s.togglePlay);
          return;
        case 'ArrowLeft':
        case 'j':
        case 'J':
          act(() => seek(-s.seekBack));
          return;
        case 'ArrowRight':
        case 'l':
        case 'L':
          act(() => seek(s.seekForward));
          return;
        case 'ArrowUp':
          act(() => s.volumeBy(0.05));
          return;
        case 'ArrowDown':
          act(() => s.volumeBy(-0.05));
          return;
        case 'm':
        case 'M':
          act(s.toggleMute);
          return;
        case 'i':
        case 'I':
          if (!event.repeat) act(s.toggleInfo);
          return;
        case 'f':
        case 'F':
          act(s.fullscreen);
          return;
      }
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // The native menu dialog handles its own Back once presented. Hold it at the
  // route too, including while the chrome is still positioning that dialog.
  const holdsBack = shortcuts.backAction !== 'exit';
  useLayoutEffect(() => {
    if (!holdsBack) return;
    return holdBack(() => {
      const s = latest.current;
      s.activity?.();
      switch (s.backAction) {
        case 'menu': s.closeMenu(); return true;
        case 'info': s.closeInfo(); return true;
        case 'controls': handoff.current = null; s.hideControls(); return true;
        case 'exit': return false;
      }
    });
  }, [holdsBack]);

  useRemote(event => {
    const actions = latest.current;
    if (actions.active === false) {
      if (REMOTE_TRACE && (event.eventType === 'left' || event.eventType === 'right')) {
        traceRemoteEntry({ src: 'js-router', type: event.eventType, ignored: 'inactive' });
      }
      return;
    }
    const press = playerRemotePress(event);
    if (press && fromViewer(event)) actions.activity?.();
    if (reportsPressFocus()) {
      const now = performance.now();
      const target = timeline.current;
      const pending = handoff.current;
      // Traced builds see which reveal this press asked for; the reveal itself renders later.
      let wakeRequest: string | undefined;
      const routed = REMOTE_TRACE
        ? { ...actions, wake: (focus?: 'toggle' | 'timeline') => { wakeRequest = focus ?? 'default'; actions.wake(focus); } }
        : actions;
      const result = routePressFocusEvent(event, routed, target, pending, now);
      handoff.current = result.handoff;
      if (REMOTE_TRACE && (result.owner || event.eventType === 'left' || event.eventType === 'right')) {
        const handoffRemainingMsBefore = pending ? Math.max(0, pending.until - now) : 0;
        traceRemoteEntry({
          src: 'js-router', at: now, type: event.eventType, keyAction: event.eventKeyAction ?? null, focus: event.focus ?? null,
          scrubberFocused: target?.focused ?? null, owner: result.owner ?? null,
          visibleBefore: actions.visible, handoffOpenBefore: handoffRemainingMsBefore > 0, handoffRemainingMsBefore,
          wakeRequest: wakeRequest ?? null, visibleAfter: actions.visible || wakeRequest !== undefined,
          handoffAfter: result.handoff !== null, handoffAfterMs: result.handoff ? Math.max(0, result.handoff.until - now) : 0,
        });
      }
      if (result.owner) return;
    }
    if (!press) return;
    if (event.mediaSeekRepeat) {
      if (actions.infoOpen || actions.menuOpen || (actions.liveKey && !actions.liveSteps)) return;
      actions.wake('timeline');
    }
    remotePress(event.eventType, actions, event.focus);
  });
}
