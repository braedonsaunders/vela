import type { KeyboardRect } from './keyboard-inset';

/** A mobile browser without VirtualKeyboard reports the occlusion via its visual viewport. */
export function subscribeKeyboardFrame(publish: (frame: KeyboardRect | undefined) => void) {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  let shown = false;
  const update = () => {
    const active = document.activeElement;
    const editing = active instanceof HTMLElement && (active.isContentEditable
      || active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement && /^(text|password|search|number|tel|email|url)$/.test(active.type));
    const top = viewport.offsetTop + viewport.height;
    const height = window.innerHeight - top;
    // The browser chrome and pinch zoom also affect visualViewport. Once a keyboard opens,
    // hold its geometry through blur/focus handoffs until the viewport actually recovers.
    shown = Math.abs(viewport.scale - 1) < 0.01 && height > (shown ? 0 : 100) && (shown || editing);
    publish(shown ? { x: 0, y: top, width: window.innerWidth, height } : undefined);
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  document.addEventListener('focusin', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    document.removeEventListener('focusin', update);
  };
}
