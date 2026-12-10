// A dialog over the page (Versions, playlists, a library filter): its scrim dissolves in while the
// sheet rises a little and settles, and both leave the same way, quicker, before the modal closes.
// The shared motion of presence.tsx; under reduced motion it simply appears and goes.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { KeyboardScrollRegion, KeyboardViewport } from '../../keyboard-viewport';
import { Modal, Pressable, ScrollView, StyleSheet, View, type ScrollViewProps } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { focusElement, type Focusable } from '../../escape';
import { modalFocus, type InputModality } from '../../tv-focus';
import { useModalClose } from './use-modal-close';
import { sheetEntry, sheetEntryFocusable } from './sheet-focus';
import { SheetPortal } from './sheet-portal';
import { MOTION, presenceStyle, usePresence } from '../../presence';

const SheetEntry = createContext<{ windowEntry: ReturnType<typeof sheetEntry>['windowEntry']; landed(): void } | null>(null);

/** Restrict the native window's initial focus search to the controls allowed by the sheet policy. */
export function useSheetEntryFocus(target: boolean, editor = false) {
  const entry = useContext(SheetEntry);
  return {
    focusable: sheetEntryFocusable(entry?.windowEntry, target, editor),
    onEntryFocus: target && entry?.windowEntry === 'target' ? entry.landed : undefined,
  };
}

export function SheetModal({ label, openedBy, open, scrim, onRequestClose, still, dismissOnBackdrop, onClosed, initialFocus, returnFocus, children }: {
  label?: string;
  openedBy: InputModality;
  open: boolean;
  /** The scrim's colour. */
  scrim: string;
  onRequestClose(): void;
  /** Reduced motion; the system setting when not given. */
  still?: boolean;
  /** Whether pressing the scrim outside the sheet closes it. */
  dismissOnBackdrop?: boolean;
  /** Handoff after the modal gives back focus. */
  onClosed?(restored: boolean): void;
  /** Fallback control if the opener is no longer available. */
  returnFocus?: string;
  /** The control that receives focus once the modal owns the focus window. */
  initialFocus?: RefObject<Focusable | null>;
  /** The sheet laid out over the whole screen. */
  children: ReactNode;
}) {
  const system = useReducedMotion();
  const quiet = still ?? system;
  const { mounted, visible } = usePresence(open, MOTION.exit, quiet);
  const [shown, setShown] = useState(false);
  const [entered, setEntered] = useState(false);
  const [opening, setOpening] = useState({ open, input: openedBy });
  if (opening.open !== open) setOpening({ open, input: openedBy });
  const { enter, documentFocus, windowEntry } = sheetEntry(modalFocus(), opening.input);
  const restore = useRef<() => boolean>(undefined);
  const pendingEntry = open && initialFocus && !entered ? windowEntry : undefined;
  const landEntry = useCallback(() => setEntered(true), []);
  const noteShown = useCallback(() => setShown(true), []);
  useEffect(() => { if (!mounted) setShown(false); }, [mounted]);
  useEffect(() => { if (!open) setEntered(false); }, [open]);
  useEffect(() => {
    if (!shown || !pendingEntry || !initialFocus) return;
    if (pendingEntry === 'skip-target') {
      // Native Modal acquires window focus on show. Re-enable the entry controls afterward.
      const frame = requestAnimationFrame(landEntry);
      return () => cancelAnimationFrame(frame);
    }
    if (!visible) return;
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
  const finishClose = useModalClose(open, mounted, () => {
    const restored = documentFocus ? restore.current?.() === true : !!returnFocus && focusElement(returnFocus);
    onClosed?.(restored);
  });
  useEffect(() => { if (documentFocus && !mounted) finishClose(); }, [documentFocus, finishClose, mounted]);
  const content = (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: scrim }, presenceStyle(visible, { opacity: 0 }, quiet)]} />
      {open && dismissOnBackdrop ? <Pressable testID="sheet-backdrop" accessible={false} focusable={false} tabIndex={-1}
        onPress={onRequestClose} style={StyleSheet.absoluteFill} /> : null}
      <Animated.View pointerEvents={open ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, presenceStyle(visible, { opacity: 0, y: 24, scale: 0.98 }, quiet)]}>
        <KeyboardViewport><SheetEntry.Provider value={{ windowEntry: pendingEntry, landed: landEntry }}>{children}</SheetEntry.Provider></KeyboardViewport>
      </Animated.View>
    </>
  );
  if (documentFocus) return <SheetPortal open={open} mounted={mounted} label={label} enter={enter}
    initialFocus={initialFocus} returnFocus={returnFocus} onRequestClose={onRequestClose} restore={restore}>{content}</SheetPortal>;
  return <Modal accessibilityLabel={label} visible={mounted} transparent animationType="none" onShow={initialFocus ? noteShown : undefined} onRequestClose={onRequestClose} onDismiss={onClosed || returnFocus ? finishClose : undefined} supportedOrientations={['portrait', 'landscape']}>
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
