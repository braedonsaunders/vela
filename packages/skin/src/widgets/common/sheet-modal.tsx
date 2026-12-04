// A dialog over the page (Versions, playlists, a library filter): its scrim dissolves in while the
// sheet rises a little and settles, and both leave the same way, quicker, before the modal closes.
// The shared motion of presence.tsx; under reduced motion it simply appears and goes.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { KeyboardViewport } from '../../keyboard-viewport';
import { Modal, Pressable, StyleSheet } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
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

export function SheetModal({ open, scrim, onRequestClose, still, dismissOnBackdrop, onClosed, initialFocus, children }: {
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
  const pendingEntry = open && !!initialFocus && !entered;
  const landEntry = useCallback(() => setEntered(true), []);
  const noteShown = useCallback(() => setShown(true), []);
  useEffect(() => { if (!mounted) setShown(false); }, [mounted]);
  useEffect(() => { if (!open) setEntered(false); }, [open]);
  useEffect(() => {
    if (!visible || !shown || !pendingEntry || !initialFocus) return;
    const frame = requestAnimationFrame(() => {
      const target = initialFocus.current;
      if (target?.requestTVFocus) target.requestTVFocus();
      else target?.focus?.();
    });
    // The native modal can live outside the React focus root. Its own initial focus search
    // sees the target alone. Release the other rows even if the host has no focus to transfer.
    const timer = setTimeout(landEntry, MOTION.enter);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [visible, shown, pendingEntry, initialFocus, landEntry]);
  const awaitingClose = useRef(false);
  const finishClose = useCallback(() => {
    if (open || !awaitingClose.current) return;
    awaitingClose.current = false;
    onClosed?.();
  }, [open, onClosed]);
  useEffect(() => {
    if (!onClosed) return;
    if (open) awaitingClose.current = true;
    if (mounted || !awaitingClose.current) return;
    // Some modal hosts omit onDismiss. Give them time to remove the modal's focus window.
    const timer = setTimeout(finishClose, 100);
    return () => clearTimeout(timer);
  }, [open, mounted, onClosed, finishClose]);
  useEffect(() => {
    if (!open || !dismissOnBackdrop || typeof document === 'undefined') return;
    // React Native Web handles Escape on keyup. Claim keydown before the title behind the sheet sees it.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onRequestClose();
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [open, dismissOnBackdrop, onRequestClose]);
  return (
    <Modal visible={mounted} transparent animationType="none" onShow={initialFocus ? noteShown : undefined} onRequestClose={onRequestClose} onDismiss={onClosed ? finishClose : undefined} supportedOrientations={['portrait', 'landscape']}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: scrim }, presenceStyle(visible, { opacity: 0 }, quiet)]} />
      {open && dismissOnBackdrop ? <Pressable testID="sheet-backdrop" accessible={false} focusable={false}
        onPress={onRequestClose} style={StyleSheet.absoluteFill} /> : null}
      <Animated.View pointerEvents={open ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, presenceStyle(visible, { opacity: open && initialFocus ? 1 : 0, y: 24, scale: 0.98 }, quiet)]}>
        <KeyboardViewport><SheetEntry.Provider value={{ pending: pendingEntry, landed: landEntry }}>{children}</SheetEntry.Provider></KeyboardViewport>
      </Animated.View>
    </Modal>
  );
}
