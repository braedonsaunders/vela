/** Reference height for plain dialogue. The short side is stable through rotation.
 * Fit the source aspect into that width and cap it to the visible picture height.
 * Chrome reservations affect line placement independently of this reference. */
export function captionTextHeight(
  surfaceWidth: number, surfaceHeight: number, visibleHeight: number, videoAspect: number,
): number {
  const aspect = Number.isFinite(videoAspect) ? Math.max(1, videoAspect) : 1;
  return Math.max(0, Math.min(visibleHeight, Math.min(surfaceWidth, surfaceHeight) / aspect));
}

/** Keep the authored caption canvas proportional and inside the visible picture. */
export function captionAuthoredSize(width: number, height: number, aspect: number) {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return { width, height };
  return { width: Math.min(width, height * aspect), height: Math.min(height, width / aspect) };
}
