import { useFocusEffect, usePreventRemove, useRootNavigationState, useRoute } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Platform, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { ScreenActive } from '@vela/skin';
import { backFromNavigation, holdBack, useBackHeld } from '@vela/skin/src/menu-key';
import { viewerScrolledSince } from '@vela/skin/src/opening-scroll';
import { systemTvFocus } from '@vela/skin/src/tv-focus';
import { FocusBoundary } from './focus-boundary';
import { MODAL_ENTER_KEYFRAMES, MODAL_ENTER_MS, MODAL_TEST_ID, closeModal } from './modal-motion';
import { isDetailBackdrop } from './modal-backdrop';
import { navigatorPadsSystemBars } from './screen-insets';
import { detailFrames, previousRouteKey } from './modal-scrim';

const modalSideEdges: Edge[] = Platform.isTV ? [] : ['left', 'right'];
const modalSystemBarEdges: Edge[] = ['top', 'bottom'];
const frames = detailFrames();

/** Replace the navigator's padding on native layouts that need its system-bar clearance. */
export function DetailSystemBars({ children }: { children: ReactNode }) {
  return navigatorPadsSystemBars
    ? <SafeAreaView edges={modalSystemBarEdges} style={{ flex: 1 }}>{children}</SafeAreaView>
    : children;
}

/** Close the active detail route before returning to the screen that opened it. */
export function useModalRoute(leave: () => void, enabled = true): () => void {
  const back = useCallback(() => closeModal(leave), [leave]);
  const backHeld = useBackHeld();
  usePreventRemove(enabled && backHeld, backFromNavigation);
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    const onBack = () => { back(); return true; };
    if (systemTvFocus()) return holdBack(onBack, { fallback: true });
    if (Platform.OS !== 'web') {
      const subscription = BackHandler.addEventListener('hardwareBackPress', onBack);
      return () => subscription.remove();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      back();
    };
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element)) return;
      if (isDetailBackdrop(event.target)) back();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
  }, [back, enabled]));
  return back;
}

/** The navigator's transparent presentation around the detail frame drawn by the skin. */
export function ModalRouteFrame({ active, still, entry, ready, enterWhenReady = true, children }: {
  active: boolean; still: boolean; entry: string; ready: boolean; enterWhenReady?: boolean; children: ReactNode;
}) {
  const { key } = useRoute();
  const navigation = useRootNavigationState();
  const previous = navigation ? previousRouteKey(navigation, key) ?? undefined : undefined;
  useLayoutEffect(() => frames.mount(key), [key]);
  const ownsScrim = useSyncExternalStore(frames.subscribe, () => frames.needsScrim(previous), () => true);
  const modalRef = useRef<ComponentRef<typeof View>>(null);
  const webFocusedEntry = useRef('');
  useEffect(() => {
    if (Platform.OS !== 'web' || !active || !ready || webFocusedEntry.current === entry) return;
    const opened = Date.now();
    viewerScrolledSince(opened);
    let frame = 0;
    let attempts = 0;
    const focus = () => {
      const modal = modalRef.current as unknown as HTMLElement | null;
      if (modal?.contains(document.activeElement) || viewerScrolledSince(opened)) {
        webFocusedEntry.current = entry;
        return;
      }
      const close = modal?.querySelector<HTMLElement>('[data-testid="detail-close"], [data-testid="detail-back"]');
      if (close) {
        close.focus({ preventScroll: true });
        webFocusedEntry.current = entry;
      } else if (++attempts < 120) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [active, ready, entry]);

  const content = (
    <FocusBoundary active={active} enterWhenReady={ready && enterWhenReady}
      style={{ flex: 1, backgroundColor: ownsScrim ? 'rgba(0, 0, 0, 0.75)' : 'transparent' }} accessibilityViewIsModal>
      {/* Use the native insets during resize, before the new viewport reaches the document. */}
      <SafeAreaView edges={modalSideEdges} style={{ flex: 1 }}>{children}</SafeAreaView>
    </FocusBoundary>
  );
  return (
    <ScreenActive.Provider value={active}>
      {Platform.OS === 'web' ? (
        <Reanimated.View ref={modalRef} testID={MODAL_TEST_ID} style={{ flex: 1, ...(still ? {} : {
          animationName: MODAL_ENTER_KEYFRAMES, animationDuration: MODAL_ENTER_MS, animationTimingFunction: 'ease-out', animationFillMode: 'both',
        }) }}>
          {content}
        </Reanimated.View>
      ) : content}
    </ScreenActive.Provider>
  );
}
