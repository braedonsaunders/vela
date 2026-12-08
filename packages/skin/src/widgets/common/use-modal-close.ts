import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** Hand off to the next surface once the modal releases its native focus window. */
export function useModalClose(open: boolean, visible: boolean, onClosed?: () => void): () => void {
  const awaitingClose = useRef(false);
  const latest = useRef({ open, visible, onClosed });
  useLayoutEffect(() => {
    latest.current = { open, visible, onClosed };
    if (open) awaitingClose.current = true;
  }, [open, visible, onClosed]);

  const finishClose = useCallback(() => {
    const { open, visible, onClosed } = latest.current;
    if (open || visible || !awaitingClose.current) return;
    awaitingClose.current = false;
    onClosed?.();
  }, []);
  useEffect(() => {
    if (open || visible || !awaitingClose.current) return;
    // Some modal hosts omit onDismiss. A re-render must keep the original deadline.
    const timer = setTimeout(finishClose, 100);
    return () => clearTimeout(timer);
  }, [open, visible, finishClose]);
  return finishClose;
}
