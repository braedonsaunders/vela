/**
 * A label drawn over its sizing copy can lose a pixel when the overlay's
 * independently snapped edges are closer together than the measured text.
 * Borrow from the surrounding control padding on both sides to keep the
 * centre and the control's measured size while giving the line room to paint.
 */
export function intrinsicLabelPaintInset(layoutInset: number, scale = 1): number {
  return layoutInset - 1 / scale;
}
