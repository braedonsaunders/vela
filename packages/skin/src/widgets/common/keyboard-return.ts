/** How long Android takes to close the sheet's dialog window and hand focus back to the activity's
 * window: a request made before that lands in the closing dialog, and the activity then restores
 * whatever it held, which after the page redrew under the sheet was the shell's first tab. */
export const RETURN_FOCUS_MS = 120;
/** Between the sheet giving focus back and the caller's own move, so the move is the last word. */
const SETTLE_MS = 50;

let open = 0;
const waiting = new Set<() => void>();

/** A keyboard sheet mounted. Call the result as it unmounts: `restore` gives focus back once the
 * dialog window has gone, and the moves waiting on it follow. */
export function keyboardOpened(): (restore?: () => void) => void {
  open++;
  return restore => {
    setTimeout(() => {
      restore?.();
      if (--open) return;
      const moves = [...waiting];
      waiting.clear();
      for (const move of moves) move();
    }, RETURN_FOCUS_MS);
  };
}

/** Run a caller's own focus move after the sheet's return. A slow device can take longer to unmount
 * the sheet than any fixed delay, and the return would then take focus from the move. */
export function afterKeyboardReturn(move: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => { timer = setTimeout(move, SETTLE_MS); };
  if (open) waiting.add(start);
  else timer = setTimeout(move, RETURN_FOCUS_MS + SETTLE_MS);
  return () => {
    waiting.delete(start);
    clearTimeout(timer);
  };
}
