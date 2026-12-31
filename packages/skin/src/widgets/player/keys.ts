// Shortcuts. On a keyboard: Space or K plays and pauses, J/L and the side arrows step by the viewer’s chosen intervals, the vertical arrows set the volume, M mutes, I shows the info card, F goes
// fullscreen, Escape closes a menu. On a TV remote: play/pause always toggles (Android's
// separate play, pause, rewind and fast-forward keys do what they say), Back (Menu on tvOS)
// closes an open menu; directional input wakes hidden controls and otherwise belongs to focus.
// On Android TV a press on the hidden chrome's picture also plays, pauses or steps (remote-actions.ts).
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { Platform } from 'react-native';
import { isTvFormFactor, reportsPressFocus, type FocusMove } from '../../tv-focus';
import { UNKNOWN_ORIGINS, backStepReadiness, playerActiveChanged, windowStepEvent } from './back-steps';
import type { PlayerRemote } from './player-focus';
import { holdBack, scopedOwnedFact, useScopedBackParent, useScopedHostOpen } from '../../menu-key';
import { directionTargetEligible, isDirection } from '../../web-direction';
import { fromViewer, usePlayerRemote } from './remote';
import { INFO_ROW_DESTINATION } from './info-access';
import { PICTURE_TEST_ID, playerRemotePress, remotePress, routeTimelineArrow, routePressFocusEvent, setChannelFlip, type ChannelFlip, type RemoteTimeline, type StepHandoff, type TimelinePress } from './remote-actions';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';
import type { PlayerBackAction } from './back-action';
import { focusPlayerButton } from './button';
import { STATS_CLOSE } from './stats-overlay';
import { chromeKeyAction, keyboardControl } from './key-target';

export interface Shortcuts {
  active?: boolean;
  /** Whether the chrome is visible. */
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
  /** Ten-foot web: directional navigation into, within and out of the paused rails. */
  navigatePausedRails?(direction: 'up' | 'down' | 'left' | 'right', activeId: string | null | undefined): boolean;
  fullscreen(): void;
  closeMenu(): void;
  close(): void;
  backAction: PlayerBackAction;
  closeInfo(): void;
  infoOpen?: boolean;
  /** Pinned performance stats are on screen: Escape and Back unpin them before leaving. */
  statsShown?: boolean;
  rowControls?: ReadonlySet<string>;
  unpinStats?(): void;
  /** Back with the controls up; false when Back exits instead (a second, identified press during the
   * hand-off). `identified`: a completed Menu press of the scoped player (back-holds.ts), so distinct from the first. */
  hideControls(identified?: boolean): boolean | void;
  /** Live watch takes its own keys first (up and down dial channels); answers whether it took one. */
  liveKey?(key: string): boolean;
  /** The current watch is a live channel with channel tuning available. */
  liveCanZap?: boolean;
  /** A channel panel or a notice over the picture has the remote. */
  livePanelOpen?: boolean;
  closeLivePanel?(): void;
  tvLiveKey?(key: 'up' | 'down' | 'left' | 'right' | 'select', focus?: string): boolean;
  /** A channel is dialled (mini guide showing): Select commits it and Back cancels it
   * in the same press, instead of entering the bar or hiding it. */
  liveDialled?(): boolean;
  liveCommit?(): void;
  liveCancel?(): void;
  /** The informational bar state after a remote channel change (remote-actions.ts): while it
   * is active, Up/Down keeps tuning and focus stays on the picture. */
  channelFlip?: ChannelFlip;
  /** The chrome's own copy of that state changed, so it can hold or release bar focus. */
  onChannelFlipChange?(active: boolean): void;
  /** React focus on the picture for a host that delivers a remote event without a focus ID. */
  pictureFocused?(): boolean;
  /** A live channel with a rewind window: the side presses step through it as on a film. */
  liveSteps?: boolean;
  /** A standing alert toast takes play/pause for its Watch; answers whether it took the press. */
  alertKey?(): boolean;
  /** The player is elsewhere now (Up Next, a failure, info, a menu, the route left, ended). */
  elsewhere?(): boolean;
  /** The picture is kept through a timeline reveal now. */
  pictureKept?(): boolean;
  /** This player's own press facts and Back hand-off window (player-focus.ts). */
  remote?: PlayerRemote;
}

const TV_LIVE_KEY: Record<string, Parameters<NonNullable<Shortcuts['tvLiveKey']>>[0]> = {
  Enter: 'select', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
};

function typing(target: EventTarget | null): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || !!element.isContentEditable);
}

export function useShortcuts(shortcuts: Shortcuts, timeline: RefObject<RemoteTimeline | null>): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  const handoff = useRef<StepHandoff | null>(null);
  const heldArrows = useRef(new Map<string, TimelinePress>());
  // A TV host moves its focus as an arrow goes down and reports the press as it comes up: where the
  // press began is noted at the start, or one press would count from the place it had just moved to.
  const pressedFrom = useRef(new Map<string, string>());
  const { active, visible, menuOpen, infoOpen, stepBlocked } = shortcuts;
  useLayoutEffect(() => {
    if (active === false) timeline.current?.finishHold?.();
    if (active === false || !visible || menuOpen || infoOpen || stepBlocked) handoff.current = null;
    // The flip lasts only while its informational bar stands, with nothing else open.
    if (active === false || !visible || menuOpen || infoOpen) setChannelFlip(shortcuts, false);
  }, [active, visible, menuOpen, infoOpen, stepBlocked, timeline]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const wakingKeys = new Set<string>();
    let pointerButton: Element | null = null;
    /** The key that found the controls hidden: they can be drawn before it reaches onKey. */
    let revealing: KeyboardEvent | null = null;
    const onPointerDown = (event: PointerEvent) => {
      setChannelFlip(latest.current, false);
      pointerButton = (event.target as Element | null)?.closest?.('button, [role="button"]') ?? null;
    };
    const onPointerMove = () => setChannelFlip(latest.current, false);
    const onFocusOut = (event: FocusEvent) => {
      if (event.target === pointerButton) pointerButton = null;
    };
    let entryFrame = 0;
    const stopEntry = () => cancelAnimationFrame(entryFrame);
    const enterControls = () => {
      stopEntry();
      let frames = 0;
      const focus = () => {
        if (latest.current.active === false || latest.current.menuOpen || latest.current.infoOpen) return;
        if (latest.current.visible && (focusPlayerButton('player-toggle') || focusPlayerButton('player-close'))) return;
        if (++frames < 12) entryFrame = requestAnimationFrame(focus);
      };
      entryFrame = requestAnimationFrame(focus);
    };
    // Capture before focused controls can handle or stop propagation of Enter and Space.
    const onKeyCapture = (event: KeyboardEvent) => {
      const s = latest.current;
      if (s.active === false || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (s.livePanelOpen) return;
      const liveKey = TV_LIVE_KEY[event.key];
      const wasFlipping = s.channelFlip?.active;
      const active = document.activeElement;
      const target = active?.getAttribute('data-testid') ?? undefined;
      // Pinned stats keep their link to the transport row ahead of the live channel row.
      if (s.visible && s.statsShown && !wasFlipping && !s.menuOpen && !s.infoOpen && !event.shiftKey && isTvFormFactor()) {
        const fromRow = target && s.rowControls?.has(target);
        if ((liveKey === 'up' && (target === STATS_CLOSE || (fromRow && focusPlayerButton(STATS_CLOSE))))
          || (liveKey === 'down' && target === STATS_CLOSE && focusPlayerButton('player-toggle'))) {
          s.activity?.();
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
      }
      if (!s.menuOpen && !s.infoOpen && !event.shiftKey && liveKey &&
          (event.repeat ? wakingKeys.has(event.code || event.key) : s.tvLiveKey?.(liveKey, target))) {
        wakingKeys.add(event.code || event.key);
        if (event.key === 'Enter' && (!s.visible || wasFlipping)) enterControls();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (s.infoOpen) {
        if (event.key.toLowerCase() === 'i') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) s.closeInfo();
        }
        return;
      }
      if (event.key === 'Escape' && s.statsShown && s.unpinStats) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat && !s.liveKey?.('Escape')) s.unpinStats();
        return;
      }
      const key = event.code || event.key;
      revealing = s.visible ? null : event;
      const action = chromeKeyAction(event, s.visible);
      if (action) s.wakeOnKey();
      const focus = document.activeElement;
      // Up/Down on a live channel's picture tunes, also under the bar a tune brought up (onKey).
      const tunes = (event.key === 'ArrowUp' || event.key === 'ArrowDown') && (s.channelFlip?.active || (!s.visible && s.liveCanZap));
      const enter = isTvFormFactor() && !s.menuOpen && !event.shiftKey && (isDirection(event.key) || event.key === 'Enter')
        && !(event.key === 'Enter' && s.liveDialled?.())
        && !tunes
        && (!s.visible || !(focus instanceof HTMLElement && focus.closest('[data-vela-direction-scope]') && directionTargetEligible(focus)));
      if (enter && !event.repeat) { setChannelFlip(s, false); enterControls(); }
      if (enter || action === 'wake-and-consume' || (event.repeat && wakingKeys.has(key))) {
        wakingKeys.add(key);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Tab') pointerButton = null;
      if (event.key !== ' ' || s.menuOpen) return;
      // A pointer-focused button can become :focus-visible on the Space keydown.
      // Claim page Space before Pressable can intercept it on the focused button.
      if (keyboardControl(event.target, pointerButton)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      s.activity?.();
      s.togglePlay();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!wakingKeys.delete(event.code || event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onBlur = () => {
      wakingKeys.clear();
      pointerButton = null;
    };
    const onKey = (event: KeyboardEvent) => {
      const s = latest.current;
      if (s.active === false || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (s.infoOpen || s.livePanelOpen) return;
      s.activity?.();
      // The keyboard shares the remote's rule: Up/Down (and Page/Channel keys) tunes, and every
      // other key ends the flip. A web TV's Left, Right and Enter enter the bar (onKeyCapture).
      const zapKey = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'ChannelUp', 'ChannelDown'].includes(event.key);
      const hidden = !s.visible || revealing === event;
      const wasFlipping = s.channelFlip?.active;
      if (zapKey && !event.shiftKey && (s.channelFlip?.active || hidden) && !s.menuOpen && s.liveKey?.(event.key)) {
        // A tuning press that brought the bar up starts the flip, as on the remote.
        if (hidden && s.liveCanZap) setChannelFlip(s, true);
        event.preventDefault();
        return;
      }
      if (s.channelFlip?.active) {
        // Enter commits a dialled channel and Escape cancels it (liveKey takes
        // either only while dialling): that press is the dial's and the flip stays.
        if ((event.key === 'Enter' || event.key === 'Escape') && !s.menuOpen && s.liveKey?.(event.key)) {
          event.preventDefault();
          return;
        }
        setChannelFlip(s, false);
      }
      if (event.key === 'Escape' && s.menuOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        s.closeMenu();
        return;
      }
      if (event.key === 'Escape' && isTvFormFactor() && s.liveCanZap && s.visible &&
          (wasFlipping || document.activeElement?.closest('[data-player-focus-zone], [data-testid="player-live-channel-row"]'))) {
        event.preventDefault();
        s.hideControls();
        return;
      }
      if (event.key === 'Escape' && isTvFormFactor() && s.backAction === 'exit') {
        event.preventDefault();
        s.close();
        return;
      }
      if (event.key === 'ArrowDown' && !event.shiftKey && s.visible && !s.menuOpen && isTvFormFactor()) {
        const button = document.activeElement;
        const id = button?.getAttribute('data-testid');
        if (button === event.target && id && s.enterRowInfo?.({ direction: 'down', from: id, to: INFO_ROW_DESTINATION })) {
          event.preventDefault();
          return;
        }
      }
      // On a TV the D-pad moves between controls. Left/Right on the timeline still seek.
      if (isTvFormFactor() && isDirection(event.key) && !event.shiftKey) {
        const active = document.activeElement?.getAttribute('data-testid');
        if (s.visible && !s.menuOpen && s.navigatePausedRails) {
          const direction = event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : event.key === 'ArrowLeft' ? 'left' : 'right';
          if (s.navigatePausedRails(direction, active)) {
            event.preventDefault();
            return;
          }
        }
        if (event.key === 'ArrowUp' && active === 'player-toggle' && s.visible && !s.menuOpen) {
          event.preventDefault();
          return;
        }
        const scrub = active === 'player-scrub';
        if (!scrub || event.key === 'ArrowUp' || event.key === 'ArrowDown') return;
      }
      if (!s.menuOpen && s.liveKey?.(event.key)) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') return;
      const arrows = event.key.startsWith('Arrow');
      if (arrows && s.menuOpen) return;
      const act = (run: () => void) => {
        event.preventDefault();
        run();
      };
      // Seeking is a page shortcut, including after a pointer scrub. Release the
      // timeline's retained pointer focus before the browser switches to keyboard
      // focus-visible; Tab can deliberately return to it. Native TV focus is separate.
      const seek = (seconds: number) => {
        const timeline = document.activeElement as HTMLElement | null;
        if (!(isTvFormFactor() && isDirection(event.key)) && timeline?.getAttribute('data-testid') === 'player-scrub') timeline.blur();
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
          if (!keyboardControl(event.target)) act(s.togglePlay);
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
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', stopEntry, true);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', stopEntry, true);
      stopEntry();
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // The native menu dialog handles its own Back once presented. Hold it at the
  // route too, including while the chrome is still positioning that dialog.
  const holdsBack = shortcuts.backAction !== 'exit' || shortcuts.livePanelOpen === true;
  useLayoutEffect(() => {
    if (!holdsBack) return;
    return holdBack(delivery => {
      const s = latest.current;
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-back', action: s.backAction, identified: delivery.identified });
      if (s.livePanelOpen) { s.closeLivePanel?.(); return true; }
      // A dialled channel takes this Back: the dial is cancelled and nothing else
      // happens in the same press (no bar hiding, no leaving, the flip stays).
      if (s.liveDialled?.() && s.liveCancel) { s.liveCancel(); return true; }
      setChannelFlip(s, false);
      s.activity?.();
      switch (s.backAction) {
        case 'menu': s.closeMenu(); return true;
        case 'info': s.closeInfo(); return true;
        case 'controls': handoff.current = null; return s.hideControls(delivery.identified) !== false;
        case 'stats': s.unpinStats?.(); return true;
        case 'exit': return false;
      }
    });
  }, [holdsBack]);

  // The Back hand-off's steps (back-steps.ts): a Left or Right begun on a control while the controls hand
  // focus to the picture is the first step. The steps are taken once the picture was granted and the
  // controls have hidden (or, ending later, while the picture is kept), each routed as the same press on the
  // picture: the same seek and timeline reveal a picture step makes. Whether the player may step is read
  // as it is now (this runs before the chrome's own effects for the same render).
  const takeBackSteps = () => {
    const { owner, eligible, ready } = backStepReadiness(latest.current);
    const steps = latest.current.remote?.steps;
    if (!owner || !steps) return;
    for (const direction of steps.takeSteps(eligible, ready)) {
      const result = routePressFocusEvent(windowStepEvent(direction), latest.current, timeline.current, handoff.current, performance.now());
      handoff.current = result.handoff;
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-back-step', direction, owner: result.owner ?? null });
    }
  };
  // The claim's listener outlives the render that armed it (below).
  const takeBackStepsRef = useRef(takeBackSteps);
  takeBackStepsRef.current = takeBackSteps;
  const { remote } = shortcuts;
  // In front on a host that reports its presses, this player registers with the scoped-Back host of the
  // screen it is in (menu-key.ts, back-holds.ts), by its own scope, and arms the Menu claim for that scope:
  // the presses the claim owns act from their facts (by generation, whatever this player's state by then),
  // and another player's mounting, blur or teardown leaves them alone. The facts keep coming after this
  // effect ends, until the disarm is answered.
  const scopedHost = useScopedBackParent();
  const hostOpen = useScopedHostOpen(scopedHost);
  useEffect(() => {
    // Only while the host is open: a host behind a pushed page or closing takes no Back.
    if (!scopedHost || !hostOpen || !remote?.waits || active === false) return;
    const player = scopedHost.player(remote.scope);
    const { steps } = remote;
    const disarm = remote.claims?.arm(fact => {
      // An owned end while listening, its screen taking Menu, opens native's arrow window: a hand-off its act
      // begins is bound to it, and resolving that hand-off names it.
      const opened = fact.phase === 'ended' && fact.reason === 'listening' && fact.takesMenu !== false
        ? { claim: fact.claim ?? 0, id: fact.id } : undefined;
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-claim', id: fact.id, phase: fact.phase, claim: fact.claim ?? 0, reason: fact.reason ?? '', takesMenu: fact.takesMenu ?? null, handOff: latest.current.backAction });
      if (scopedOwnedFact(player, fact) !== 'none') {
        if (opened) steps.bind(opened);
        steps.menuActed(opened);
      }
      takeBackStepsRef.current();
    });
    return () => {
      disarm?.();
      player.release();
    };
  }, [active, remote, scopedHost, hostOpen]);
  useEffect(() => {
    if (!remote) return;
    const { steps } = remote;
    // This player's own facts only (its scope); while it is not in front it feeds nothing.
    const owns = () => backStepReadiness(latest.current).owner;
    const facts = remote.onPressFact(fact => {
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-fact', id: fact.id, type: fact.type, phase: fact.phase, origin: fact.origin, pressAt: fact.at, owner: owns() });
      // React Native's event for an arrow the claim took, identified by its press (and where focus is): a
      // hand-off press's is consumed, any other goes on as an ordinary key event.
      if (fact.phase === 'key') {
        steps.redirected({ eventType: fact.type, eventKeyAction: fact.keyAction, focus: fact.origin }, fact.id);
        takeBackSteps();
        return;
      }
      if (fact.phase === 'began') pressedFrom.current.set(fact.type, fact.origin);
      if (!owns()) return;
      // The window opens at the scope's Menu end; the claim's fact for that press may come before or after
      // it (back-steps.ts takes a hand-off begun first as early).
      steps.fact(fact, latest.current.backAction === 'controls');
      takeBackSteps();
    });
    // The scope forgets its presses when the app leaves the foreground.
    const background = remote.onBackground(() => {
      steps.reset();
      timeline.current?.onBackground?.();
      // Keep the old ups suppressed even if focus changes before they arrive.
      for (const press of heldArrows.current.values()) press.state = 'interrupted';
    });
    // The shared code ends a hand-off: native's arrow window that Menu press opened closes.
    const resolve = steps.onResolve(press => remote.claims?.resolve(press.claim, press.id));
    return () => { facts(); background(); steps.reset(); resolve(); };
  }, [remote]);
  // Native claims Left and Right only while a Back here hands focus to the picture (the controls are up and
  // this player is in front); it releases them when the picture has focus.
  const handsOff = shortcuts.backAction === 'controls' && active !== false;
  useEffect(() => {
    const claims = remote?.claims;
    if (!claims || !handsOff) return;
    claims.handOff(PICTURE_TEST_ID);
    return () => claims.handOff(null);
  }, [remote, handsOff]);
  useEffect(() => {
    if (!visible) takeBackSteps();
    else remote?.steps.controlsShown();
  }, [visible]);
  useEffect(() => {
    if (remote) playerActiveChanged(remote.steps, active !== false);
  }, [active, remote]);

  // A Back hand-off press's own key event: its step is the hand-off's (above). A held one the window lets go
  // comes here then.
  usePlayerRemote(remote?.steps, event => {
    const actions = latest.current;
    if (actions.active === false) {
      // Keep track of releases and fresh presses without driving a covered timeline.
      routeTimelineArrow(event, null, heldArrows.current);
      if (REMOTE_TRACE && (event.eventType === 'left' || event.eventType === 'right')) {
        traceRemoteEntry({ src: 'js-router', type: event.eventType, ignored: 'inactive' });
      }
      return;
    }
    // Play/Pause has no meaning in a panel or a notice, so it stays the player's.
    if (actions.livePanelOpen && event.eventType !== 'playPause') { pressedFrom.current.clear(); return; }
    const press = playerRemotePress(event);
    const key = event.eventType;
    if (key === 'left' || key === 'right' || key === 'up' || key === 'down' || key === 'select') {
      if (!press) { if (!event.repeatCount && event.focus) pressedFrom.current.set(key, event.focus); }
      else {
        const began = pressedFrom.current.get(key);
        pressedFrom.current.delete(key);
        const from = !began || UNKNOWN_ORIGINS.has(began) && began !== PICTURE_TEST_ID ? event.focus : began;
        if (!actions.menuOpen && !actions.infoOpen && actions.tvLiveKey?.(key, from)) return;
      }
    }
    if (press && fromViewer(event)) actions.activity?.();
    // A side press that reaches a focused timeline is already in the bar: it ends
    // the flip and keeps its usual timeline step (routeTimelineArrow below).
    if (actions.channelFlip?.active && (event.eventType === 'left' || event.eventType === 'right') && timeline.current?.focused) {
      setChannelFlip(actions, false);
    }
    if (routeTimelineArrow(event, timeline.current, heldArrows.current)) return;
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
