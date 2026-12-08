import { useCallback, useEffect, useRef } from 'react';

/** Hand off to the next surface once the modal releases its native focus window. */
export function useModalClose(open: boolean, visible: boolean, onClosed?: () => void): () => void {
  const awaitingClose = useRef(false);
  const finishClose = useCallback(() => {
    if (open || !awaitingClose.current) return;
    awaitingClose.current = false;
    onClosed?.();
  }, [open, onClosed]);
  useEffect(() => {
    if (!onClosed) return;
    if (open) awaitingClose.current = true;
    if (visible || !awaitingClose.current) return;
    // Some modal hosts omit onDismiss.
    const timer = setTimeout(finishClose, 100);
    return () => clearTimeout(timer);
  }, [open, visible, onClosed, finishClose]);
  return finishClose;
}
