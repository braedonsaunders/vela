import { useSyncExternalStore, type ComponentRef } from 'react';
import type { TVFocusGuideView } from 'react-native';

// React Native TV forwards the View ref with requestTVFocus, which is missing from its generated type.
export type TvFocusGuideRef = ComponentRef<typeof TVFocusGuideView> & { requestTVFocus?(): void };

// Host-supplied TV focus and keyboard facts.
// Each host sets these once at startup (apps/vela for Android/iOS/web, apps/vela-vega for Vega).
// Shared skin and app code reads these facts instead of branching on Platform.OS.

/**
 * How D-pad focus behaves on this host:
 * - `'guided'`: the app drives D-pad focus and route focus boundaries itself (Android TV, Vega OS).
 * - `'system'`: the platform's own focus engine drives navigation (tvOS).
 * - `'none'`: non-TV host (phones, tablets, web).
 */
export type TvFocusMode = 'guided' | 'system' | 'none';

export interface TvHostFacts {
  /** How D-pad focus is driven on this host. */
  tvFocus: TvFocusMode;
  /** Whether a presented sheet shares the page's focus or owns a separate window. */
  modalFocus?: 'document' | 'window';
  /** The host reports completed directional focus moves with the two control IDs. */
  focusMoves?: boolean;
  /** The host attaches native focus to the remote press itself. */
  pressFocus?: boolean;
  /** A remote Menu event is also delivered to BackHandler. */
  menuPressReachesBackHandler?: boolean;
  /** Ten-foot presentation on a host whose focus is supplied by the web UI. */
  tvFormFactor?: boolean;
  /** Whether Vela renders its own built-in D-pad TV keyboard alongside text fields. */
  tvKeyboard: boolean;
  /** The host can let the viewer opt into Vela’s keyboard. */
  tvKeyboardPreference?: boolean;
  /** The host can deliver remote Search and voice-assist presses. */
  remoteSearch?: boolean;
  /** Whether an outset box shadow can paint a document’s focus ring. */
  outsetFocusShadow?: boolean;
  /** Whether the host reports each raw direction key-down, repeat, and release. */
  capturedRemote?: boolean;
  /** Whether physical navigation keys arrive through the Android device event emitter. */
  androidHardwareNavigation?: boolean;
  /** The host only renders the settled frame of a finite document motion preset. */
  staticDocumentMotion?: boolean;
  /** The host can update mounted native views with setNativeProps. */
  imperativeNativeProps?: boolean;
  /** Scroll commands in this host must run on the UI thread after native layout. */
  nativeScrollLayout?: boolean;
  /** Programmatic child focus can change a scroller's offset on this host. */
  scrollFollowsChildFocus?: boolean;
}

const keyboardListeners = new Set<() => void>();
type FocusMoveListener = (move: FocusMove, receivedAt: number) => void;
const focusMoveListeners = new Set<FocusMoveListener>();

export interface FocusMove {
  direction: 'up' | 'down' | 'left' | 'right';
  from: string;
  /** Empty when the focus engine moved to a view without an id. */
  to: string;
}

let facts: TvHostFacts = { tvFocus: 'none', tvKeyboard: false };

/** Called once at host startup to declare this host's TV focus and keyboard capabilities. */
export function setTvHostFacts(next: TvHostFacts): void {
  const changed = facts.tvKeyboard !== next.tvKeyboard;
  facts = { ...next };
  if (changed) keyboardListeners.forEach(notify => notify());
}

/** The active host's TV focus mode. */
export function tvFocus(): TvFocusMode {
  return facts.tvFocus;
}

export function modalFocus() {
  return facts.modalFocus ?? 'window';
}

/** True when the host drives D-pad focus itself (Android TV, Vega OS). */
export function guidedTvFocus(): boolean {
  return facts.tvFocus === 'guided';
}

/** True when the platform's focus engine drives TV navigation (tvOS). */
export function systemTvFocus(): boolean {
  return facts.tvFocus === 'system';
}

/** Whether to resolve the ten-foot layout for this host. */
export function isTvFormFactor(): boolean {
  return isTvFocus() || facts.tvFormFactor === true;
}

/** True with a native TV focus mode (`'guided'` or `'system'`). */
export function isTvFocus(): boolean {
  return facts.tvFocus !== 'none';
}

export type InputModality = 'pointer' | 'touch' | 'keyboard' | 'remote';

let input: InputModality = 'touch';

/** The host supplies the input it received, before it dispatches activation. */
export function noteInput(next: InputModality) {
  input = next;
}

export function lastInput(): InputModality {
  return input;
}

export function reportsFocusMoves(): boolean {
  return facts.focusMoves === true;
}

export function reportFocusMove(move: FocusMove): void {
  if (!reportsFocusMoves()) return;
  const receivedAt = performance.now();
  for (const listener of focusMoveListeners) listener(move, receivedAt);
}

export function subscribeFocusMoves(listener: FocusMoveListener): () => void {
  focusMoveListeners.add(listener);
  return () => { focusMoveListeners.delete(listener); };
}

export function reportsPressFocus(): boolean {
  return facts.pressFocus === true;
}

/** A host that keeps a control focused while a remote press that began on it is down (Apple TV: moving
 * focus mid-press cancels the press): a focus request made meanwhile waits for the press to end. Set
 * by the host once its native hook is installed; until then, and on hosts without one, it is absent. */
export type RemoteFocusGuard = (id: string | null, handoff: string | null, controls: readonly string[]) => void;
let remoteFocusGuard: RemoteFocusGuard | undefined;

export function setRemoteFocusGuard(guard: RemoteFocusGuard | undefined): void {
  remoteFocusGuard = guard;
}

export function reportsFocusGuard(): boolean {
  return remoteFocusGuard !== undefined;
}

/** Guard `id` (null: none); `handoff` is the control the host asks focus for once the guarded one's
 * presses have ended; only focus requests by `handoff` or `controls` wait for those presses. No-op on a
 * host without the guard. */
export function guardRemoteFocus(id: string | null, handoff: string | null = null, controls: readonly string[] = []): void {
  remoteFocusGuard?.(id, id === null ? null : handoff, id === null ? [] : controls);
}

export function menuPressReachesBackHandler(): boolean {
  return facts.menuPressReachesBackHandler === true;
}

export function supportsOutsetFocusShadow(): boolean {
  return facts.outsetFocusShadow !== false;
}

/** On a TV, a focused control's outline, drawn outside it so a filled control still shows it; Android
 * TV draws no box shadows. Null elsewhere, and when not focused. */
export function tvFocusOutline(focused: boolean, color: string) {
  return isTvFocus() && focused ? { outlineColor: color, outlineWidth: 2, outlineStyle: 'solid' as const, outlineOffset: 3 } : null;
}

/** True when the host uses Vela's built-in D-pad TV keyboard. */
export function usesOwnTvKeyboard(): boolean {
  return facts.tvKeyboard;
}

function subscribeKeyboard(notify: () => void): () => void {
  keyboardListeners.add(notify);
  return () => keyboardListeners.delete(notify);
}

export function useOwnTvKeyboard(): boolean {
  return useSyncExternalStore(subscribeKeyboard, usesOwnTvKeyboard, usesOwnTvKeyboard);
}

export function offersTvKeyboardPreference(): boolean {
  return facts.tvKeyboardPreference === true;
}

export function receivesRemoteSearch(): boolean {
  return facts.remoteSearch === true;
}

/** Whether the host supplies captured remote events and direction quiet signals. */
export function capturesTvRemote(): boolean {
  return facts.capturedRemote === true;
}

export function remoteEventSource(): 'android' | 'system' | 'none' {
  if (facts.androidHardwareNavigation || capturesTvRemote()) return 'android';
  return isTvFocus() ? 'system' : 'none';
}

export function usesStaticDocumentMotion(): boolean {
  return facts.staticDocumentMotion === true;
}

export function supportsImperativeNativeProps(): boolean {
  return facts.imperativeNativeProps !== false;
}

export function guideScrollHost() {
  return { nativeLayout: facts.nativeScrollLayout === true, followsChildFocus: facts.scrollFollowsChildFocus === true };
}
