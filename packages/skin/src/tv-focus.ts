import { useSyncExternalStore, type ComponentRef, type ComponentType } from 'react';
import type { TVFocusGuideView, ViewProps } from 'react-native';

import type { LibraryDirectionPress } from './widgets/library/jump-model';
import type { FocusAwareClipping } from './viewport-clipping';
import { tvInterfaceMultiplier, type TvInterfaceSize } from './tv-pixel-scale';

export interface LibraryPressScopeProps extends ViewProps {
  enabled: boolean;
  onDirectionPress(event: { nativeEvent: LibraryDirectionPress }): void;
}

export interface NativeFocusOutlineProps {
  style: ViewProps['style'];
  opacity: number;
  native: { blurred: number; focused: number };
}

interface NativeFocusOutlineHost {
  /** Mark a focus target whose parent contains the outline view. */
  targetProps: Pick<ViewProps, 'nativeID'>;
  Outline: ComponentType<NativeFocusOutlineProps>;
}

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
  /** Focus can move without any viewer input or Vela focus request. */
  autonomousFocus?: boolean;
  libraryPressScope?: ComponentType<LibraryPressScopeProps>;
  /** Whether a presented sheet shares the page's focus or owns a separate window. */
  modalFocus?: 'document' | 'window';
  /** The host reports completed directional focus moves with the two control IDs. */
  focusMoves?: boolean;
  /** The host attaches native focus to the remote press itself. */
  pressFocus?: boolean;
  /** A remote Menu event is also delivered to BackHandler. */
  menuPressReachesBackHandler?: boolean;
  /** Back delivers a physical key-down and key-up that the app can own. */
  backPressPhases?: boolean;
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
  /** Apply skin-provided outline opacity during native focus dispatch, ahead of React paint. */
  nativeFocusOutline?: NativeFocusOutlineHost;
  /** Atomically focus a route's preferred target if its window has lost focus. */
  recoverRouteFocus?(scope: number, preferred: number | null, settled: boolean): void;
  /** Give focus back to the route on show if nothing has it, as the next press would; or, after
   * `borrowFocus`, to the control that had it. */
  reviveFocus?(): void;
  /** Controls whose id begins so are about to take focus from the page. For a host whose focus engine does not
   * find the way back by itself. */
  borrowFocus?(ids: string): void;
  /** Detach distant scroll children while keeping the requested focus neighbours available. */
  focusAwareClipping?: FocusAwareClipping;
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

export function hasAutonomousFocus(): boolean {
  // A web page on a TV lands on its first control as it opens, as a native TV focus engine does.
  return facts.autonomousFocus ?? isTvFormFactor();
}

export function libraryPressScope() {
  return facts.libraryPressScope;
}

export function nativeFocusOutline() {
  return facts.nativeFocusOutline;
}

export function routeFocusRecovery() {
  return isTvFocus() ? facts.recoverRouteFocus : undefined;
}

/** A control that had focus went away: the page under it has the remote again at once. */
export function reviveFocus(): void {
  if (isTvFocus()) facts.reviveFocus?.();
}

/** A notice over the page takes the remote for a moment; reviveFocus() gives it back. */
export function borrowFocus(ids: string): void {
  if (isTvFocus()) facts.borrowFocus?.(ids);
}

export function focusAwareClipping() {
  return facts.focusAwareClipping;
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

/** A host whose player focus requests wait for remote presses (it reports press facts: Apple TV, where
 * moving focus mid-press cancels the press). The player's hand-offs (Back to the picture, a step from the
 * picture to the timeline) then go through the guarded request (playerFocusHost().requestFocus). */
export function playerHoldsPressFocus(): boolean {
  return playerHost.onPressFact !== undefined;
}

export type FocusRequestResult = 'granted' | 'declined';

/** A remote press that began inside the player: its id (the same for every phase), its key, its phase, the
 * control it began on (`none`: unknown, not the picture) and its timestamp in ms. `reset`: the host stopped
 * hearing a press it still listed, or something may have changed for such a press; it keeps declining while
 * that press is down. Not an end, but like one a moment to ask again. `scope`: the player scope the press
 * began in (the token the player gave its Scope). A fact without its player's token reaches no player. */
export interface PlayerPressFact {
  id: number;
  type: string;
  /** `key`: React Native's key event for a claimed arrow (type: its event type, e.g. `right`, `longLeft`;
   * `keyAction`), redirected here instead of published. */
  phase: 'began' | 'ended' | 'cancelled' | 'reset' | 'interrupted' | 'armed' | 'unarmed' | 'disarmed' | 'key';
  origin: string;
  at: number;
  scope?: string;
  /** Claim facts (type `claim`, see PlayerPressClaims): the generation they belong to. */
  claim?: number;
  /** A claim's terminal fact: the owner's state when the press ended (`listening`: its generation still
   * armed; `released`: disarmed since; `superseded`: a newer generation armed on its screen). */
  reason?: 'listening' | 'released' | 'superseded';
  /** A claim's terminal fact: whether the press's screen still took Menu then (false: UIKit handled it). */
  takesMenu?: boolean;
  /** A `key` fact: React Native's key action (0 down, 1 up). */
  keyAction?: number;
  /** An arrow's `began`: the native claim took it (it began in the hand-off window, by native order). */
  claimed?: boolean;
}

/** Apple TV: the Menu presses the watch screen's player owns, decided natively when each begins. `arm` asks
 * for a generation for the player's scope, answered on the press facts with type `claim` and id `request`:
 * `armed` (with `claim`, its generation) or `unarmed`. An owned press then reaches the player only as claim
 * facts with that generation and its own id (began, then exactly one of ended, cancelled or interrupted, with
 * `reason` and `takesMenu`), never as the screen's removal or a hardware Back. Native only reports; the
 * player decides (back-holds.ts). `disarm` stops new claims, answered `disarmed` once every press the
 * generation owns has had its terminal fact, so the player keeps listening through them. */
export interface PlayerPressClaims {
  arm(scope: string, request: number): void;
  disarm(scope: string, request: number): void;
  /** Left and Right in the Back hand-off: whether a Back now hands focus to the picture with this test id
   * (null: it does not). Arrows that begin in the hand-off are then claimed: their scope facts say `claimed`
   * and React Native's events for them come as `key` facts instead of key events. */
  handOff?(scope: string, picture: string | null): void;
  /** The shared code ended the hand-off opened by this owned Menu press (generation `claim`, press `id`):
   * native's arrow window closes, if it is still that one. */
  resolveHandOff?(scope: string, claim: number, id: number): void;
}

/** A control's view, as the host focuses it: React Native TV's requestTVFocus, otherwise focus. */
export interface FocusTargetRef {
  requestTVFocus?(): void;
  focus?(): void;
}

/** The focus request of a host without press facts (Android TV, Vega, web, Windows): granted at once, inside
 * the claim. Its focus operation is the one these hosts have always used for the player's controls: the
 * control the player wants takes its preferred focus as it mounts or turns preferred (react-native-tvos
 * hasTVPreferredFocus), so this calls nothing on the view. An imperative focus call after mount would move
 * focus a frame or more later than the preferred focus does. */
export function preferFocus(): FocusRequestResult {
  return 'granted';
}

/** What the host supplies to the player for its remote focus, the same shape on every host.
 * - `Scope` wraps the player's picture and controls: on Apple TV a native view whose recognizers note each
 *   press that begins inside the player; without it the player renders no extra view. Each mounted player
 *   gives its Scope its own `scope` token.
 * - `requestFocus` asks focus for a control of the player whose scope token is `scope`, looked up only
 *   inside that player. Granted: the host issued its focus call (not that focus landed). Declined: only a
 *   host with press facts, while a press that began inside that player is down; ask again on that press's
 *   end. Rejects when the control is not mounted there. A host that answers at once may return the result.
 * - `onPressFact`: the host's press facts, each with its scope; hosts without them leave it out. */
export interface PlayerFocusHost {
  Scope?: ComponentType<ViewProps & { scope?: string }>;
  /** Hosts that send Menu to the page focus is in (Apple TV): a frame for a watch drawn above the pages, which
   * takes Menu as its page would. `onMenu`: a press the player inside did not own. */
  MenuFrame?: ComponentType<ViewProps & { takesMenu?: boolean; onMenu?(): void }>;
  requestFocus(target: string, ref: FocusTargetRef | null, scope?: string): FocusRequestResult | Promise<FocusRequestResult>;
  onPressFact?(listener: (fact: PlayerPressFact) => void): () => void;
  /** Hosts whose screen can own Menu presses (Apple TV). */
  claims?: PlayerPressClaims;
  /** The app leaving the foreground, where waiting focus requests are dropped (hosts that decline). */
  onBackground?(listener: () => void): () => void;
}
let playerHost: PlayerFocusHost = { requestFocus: preferFocus };

/** Called once at host startup. */
export function setPlayerFocusHost(host: PlayerFocusHost): void {
  playerHost = { ...host };
}

export function playerFocusHost(): PlayerFocusHost {
  return playerHost;
}

export function hasBackPressPhases(): boolean {
  return facts.backPressPhases === true;
}

export function menuPressReachesBackHandler(): boolean {
  return facts.menuPressReachesBackHandler === true;
}

export function supportsOutsetFocusShadow(): boolean {
  return facts.outsetFocusShadow !== false;
}

/** On a TV, a focused control's outline, drawn outside it so a filled control still shows it; Android
 * TV draws no box shadows. Null elsewhere, and when not focused. */
export function tvFocusOutline(focused: boolean, color: string, size?: TvInterfaceSize) {
  const scale = tvInterfaceMultiplier(size);
  return isTvFocus() && focused ? { outlineColor: color, outlineWidth: 2 * scale, outlineStyle: 'solid' as const, outlineOffset: 3 * scale } : null;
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
