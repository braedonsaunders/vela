interface Size { width: number; height: number }
interface Rect extends Size { x: number; y: number }
interface Insets { top: number; right: number; bottom: number; left: number }

/** Convert host chrome to CSS-pixel rectangles in the player's own coordinate space. */
export function interactiveLayout(surface: Size, frame: Rect, insets: Insets, toolbar?: Rect) {
  const { width, height } = surface;
  const regions: Rect[] = [
    { x: 0, y: 0, width, height: insets.top },
    { x: width - insets.right, y: 0, width: insets.right, height },
    { x: 0, y: height - insets.bottom, width, height: insets.bottom },
    { x: 0, y: 0, width: insets.left, height },
  ];
  if (toolbar) regions.push(toolbar);

  const reserved = regions.flatMap(region => {
    const x = Math.max(0, Math.floor(region.x - frame.x));
    const y = Math.max(0, Math.floor(region.y - frame.y));
    const right = Math.min(frame.width, Math.ceil(region.x + region.width - frame.x));
    const bottom = Math.min(frame.height, Math.ceil(region.y + region.height - frame.y));
    return region.width > 0 && region.height > 0 && right > x && bottom > y
      ? [{ x, y, width: right - x, height: bottom - y }] : [];
  });
  // A new slot measurement matters even when the clipped rectangles happen to be the same.
  const key = JSON.stringify([
    width, height, frame.x, frame.y, frame.width, frame.height,
    insets.top, insets.right, insets.bottom, insets.left,
    toolbar?.x, toolbar?.y, toolbar?.width, toolbar?.height,
  ]);
  return { key, reserved };
}
