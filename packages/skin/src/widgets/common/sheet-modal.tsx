// A dialog over the page (Versions, playlists, a library filter): its scrim dissolves in while the
// sheet rises a little and settles, and both leave the same way, quicker, before the modal closes.
// The shared motion of presence.tsx; under reduced motion it simply appears and goes.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { KeyboardScrollRegion, KeyboardViewport } from '../../keyboard-viewport';
import { Modal, Pressable, ScrollView, StyleSheet, View, type ScrollViewProps } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { useModalEscape } from './modal-escape';
import { useModalClose } from './use-modal-close';
import { usesInlineSheet } from './sheet-layout';
import { MOTION, presenceStyle, usePresence } from '../../presence';

const SheetEntry = createContext<{ pending: boolean; landed(): void } | null>(null);

/** Keep a modal's other controls out of the initial focus search until its target receives focus. */
export function useSheetEntryFocus(target: boolean) {
  const entry = useContext(SheetEntry);
  return {
    focusable: entry?.pending ? target : undefined,
    onEntryFocus: target ? entry?.landed : undefined,
  };
}

export function SheetModal({ label, inlineWeb, open, scrim, onRequestClose, still, dismissOnBackdrop, onClosed, initialFocus, children }: {
  label?: string;
  /** Keep a web pointer open from moving focus. Keyboard opens still use initialFocus. */
  inlineWeb?: boolean;
  open: boolean;
  /** The scrim's colour. */
  scrim: string;
  onRequestClose(): void;
  /** Reduced motion; the system setting when not given. */
  still?: boolean;
  /** Whether pressing the scrim outside the sheet closes it. */
  dismissOnBackdrop?: boolean;
  /** Handoff after the modal gives back focus. */
  onClosed?(): void;
  /** The control that receives focus once the modal owns the focus window. */
  initialFocus?: RefObject<{ requestTVFocus?(): void; focus?(): void } | null>;
  /** The sheet laid out over the whole screen. */
  children: ReactNode;
}) {
  const system = useReducedMotion();
  const quiet = still ?? system;
  const { mounted, visible } = usePresence(open, MOTION.exit, quiet);
  const [shown, setShown] = useState(false);
  const [entered, setEntered] = useState(false);
  const inline = usesInlineSheet(inlineWeb, typeof document !== 'undefined');
  const dialog = useRef<ComponentRef<typeof View>>(null);
  const pendingEntry = open && !!initialFocus && !entered;
  const landEntry = useCallback(() => setEntered(true), []);
  const noteShown = useCallback(() => setShown(true), []);
  useEffect(() => { if (!mounted) setShown(false); }, [mounted]);
  useEffect(() => { if (!open) setEntered(false); }, [open]);
  useEffect(() => {
    if (!visible || (!inline && !shown) || !pendingEntry || !initialFocus) return;
    const frame = requestAnimationFrame(() => {
      const target = initialFocus.current;
      if (target?.requestTVFocus) target.requestTVFocus();
      else target?.focus?.();
    });
    // The native modal can live outside the React focus root. Its own initial focus search
    // sees the target alone. Release the other rows even if the host has no focus to transfer.
    const timer = setTimeout(landEntry, MOTION.enter);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [visible, shown, inline, pendingEntry, initialFocus, landEntry]);
  useLayoutEffect(() => {
    const root = dialog.current as unknown as HTMLElement | null;
    if (!open || !inline || !root) return;
    const controls = () => Array.from(root.querySelectorAll<HTMLElement>('button, [tabindex], a[href]'))
      .filter(el => el.tabIndex >= 0 && !el.matches(':disabled,[aria-disabled="true"]') && el.getClientRects().length);
    const contain = (event: FocusEvent) => {
      if (!root.contains(event.target as Node)) controls()[0]?.focus();
    };
    const key = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const active = document.activeElement;
      if (event.key === 'Tab') {
        const stops = controls();
        const current = stops.indexOf(active as HTMLElement);
        const next = current < 0 ? 0 : (current + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
        event.preventDefault();
        event.stopPropagation();
        stops[next]?.focus();
      } else if ((event.key === 'Enter' || event.key === ' ') && !root.contains(active)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    // A browser leaving fullscreen may deliver only the release, as it does to RN Web's Modal.
    const released = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onRequestClose();
    };
    document.addEventListener('keyup', released);
    window.addEventListener('keydown', key, true);
    document.addEventListener('focusin', contain);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', contain);
      document.removeEventListener('keyup', released);
    };
  }, [open, inline, mounted, onRequestClose]);
  const finishClose = useModalClose(open, mounted, onClosed);
  useEffect(() => { if (inline && !mounted) finishClose(); }, [finishClose, inline, mounted]);
  useModalEscape(open, onRequestClose);
  const content = (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: scrim }, presenceStyle(visible, { opacity: 0 }, quiet)]} />
      {open && dismissOnBackdrop ? <Pressable testID="sheet-backdrop" accessible={false} focusable={false} tabIndex={-1}
        onPress={onRequestClose} style={StyleSheet.absoluteFill} /> : null}
      <Animated.View pointerEvents={open ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, presenceStyle(visible, { opacity: open && initialFocus ? 1 : 0, y: 24, scale: 0.98 }, quiet)]}>
        <KeyboardViewport><SheetEntry.Provider value={{ pending: pendingEntry, landed: landEntry }}>{children}</SheetEntry.Provider></KeyboardViewport>
      </Animated.View>
    </>
  );
  // RN Web's Modal moves focus at mount, including for a pointer open.
  if (inline) return mounted ? <View ref={dialog} role="dialog" aria-modal accessibilityLabel={label}
    style={[StyleSheet.absoluteFill, { zIndex: 1000 }]}>{content}</View> : null;
  return <Modal accessibilityLabel={label} visible={mounted} transparent animationType="none" onShow={initialFocus ? noteShown : undefined} onRequestClose={onRequestClose} onDismiss={onClosed ? finishClose : undefined} supportedOrientations={['portrait', 'landscape']}>
    {content}
  </Modal>;
}

/** A bottom-aligned surface inside a SheetModal. The inset frame also bounds the scroller
 * when the modal's available height changes, including when the keyboard opens. */
export function BottomSheet({ insets, style, ...props }: ScrollViewProps & {
  insets: { top: number; bottom: number };
}) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  return <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, {
    top: insets.top, bottom: insets.bottom, justifyContent: 'flex-end', alignItems: 'center',
  }]}>
    <KeyboardScrollRegion scroll={scroll}>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" {...props}
        style={[{ width: '100%', maxHeight: '82%', flexGrow: 0, flexShrink: 1, minHeight: 0 }, style]} />
    </KeyboardScrollRegion>
  </View>;
}
