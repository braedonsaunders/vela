export interface KeyboardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of this surface still covered by the keyboard, after any host resize. */
export function keyboardInset(surface: KeyboardRect, keyboard: KeyboardRect | undefined): number {
  if (!keyboard || keyboard.width <= 0 || keyboard.height <= 0
    || keyboard.x >= surface.x + surface.width || keyboard.x + keyboard.width <= surface.x
    || keyboard.y + keyboard.height <= surface.y) return 0;
  return Math.ceil(Math.max(0, Math.min(surface.height, surface.y + surface.height - keyboard.y)));
}

/** Scroll only as far as needed to show the whole control. */
export function keyboardScrollDelta(top: number, height: number, visibleTop: number, visibleBottom: number): number {
  if (top < visibleTop || height >= visibleBottom - visibleTop) return top - visibleTop;
  return Math.max(0, top + height - visibleBottom);
}
