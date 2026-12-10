import { useLayoutEffect, useRef } from 'react';
import { sheetDismisses } from './sheet-focus';

interface EscapeOptions { isTop(): boolean; release?: boolean }
const dialogs = new Set<{ dismiss(): void; options(): EscapeOptions | undefined }>();
let claimed = false;
let unlisten: (() => void) | undefined;

/** Only the top modal handles Escape. Keep its release away from RN Web's keyup
 * handler, even if the press already unmounted the modal. */
export function useModalEscape(open: boolean, onClose: () => void, options?: EscapeOptions) {
  const latest = useRef({ onClose, options });
  latest.current = { onClose, options };
  useLayoutEffect(() => {
    if (!open || typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
    const dialog = { dismiss: () => latest.current.onClose(), options: () => latest.current.options };
    dialogs.add(dialog);
    listen();
    return () => {
      dialogs.delete(dialog);
      stopIfIdle();
    };
  }, [open]);
}

function stopIfIdle() {
  if (!claimed && !dialogs.size) {
    unlisten?.();
    unlisten = undefined;
  }
}

function listen() {
  if (unlisten) return;
  const swallow = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const down = (event: KeyboardEvent) => {
    if (!sheetDismisses(true, event.key, event.defaultPrevented, event.isComposing)) return;
    if (!event.repeat) claimed = false;
    const dialog = [...dialogs].pop();
    const top = dialog && (dialog.options()?.isTop() ?? true) ? dialog : undefined;
    if (!top && !claimed) {
      stopIfIdle();
      return;
    }
    swallow(event);
    claimed = true;
    if (!event.repeat) top?.dismiss();
  };
  const release = () => {
    claimed = false;
    stopIfIdle();
  };
  const up = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    if (claimed) {
      swallow(event);
      release();
      return;
    }
    // Leaving fullscreen can deliver just the release to the document.
    const dialog = [...dialogs].pop();
    const options = dialog?.options();
    if (options?.release && sheetDismisses(options.isTop(), event.key, event.defaultPrevented, event.isComposing)) {
      swallow(event);
      dialog?.dismiss();
    }
  };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', release);
  unlisten = () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', release);
  };
}
