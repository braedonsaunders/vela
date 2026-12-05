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
  /** Whether Vela renders its own built-in D-pad TV keyboard alongside text fields. */
  tvKeyboard: boolean;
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

let facts: TvHostFacts = { tvFocus: 'none', tvKeyboard: false };

/** Called once at host startup to declare this host's TV focus and keyboard capabilities. */
export function setTvHostFacts(next: TvHostFacts): void {
  facts = { ...next };
}

/** The active host's TV focus mode. */
export function tvFocus(): TvFocusMode {
  return facts.tvFocus;
}

/** True when the host drives D-pad focus itself (Android TV, Vega OS). */
export function guidedTvFocus(): boolean {
  return facts.tvFocus === 'guided';
}

/** True when the platform's focus engine drives TV navigation (tvOS). */
export function systemTvFocus(): boolean {
  return facts.tvFocus === 'system';
}

/** True on any TV host (`'guided'` or `'system'`). */
export function isTvFocus(): boolean {
  return facts.tvFocus !== 'none';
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
