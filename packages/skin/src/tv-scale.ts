/** Ten-foot controls occupy the same share of a 1080p TV canvas in points or dp. */
export function tvControlScale(height: number): number {
  return 1.4 * Math.min(1, height / 1080);
}
