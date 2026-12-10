// All positions are relative to the chrome frame. The controls reserve their
// band even while hidden, so revealing them cannot cover the card.
export function playbackInfoLayout(
  controlsTop: number | undefined,
  gap: number,
  preferredTop: number,
  sourceHeight?: number,
): { top: number; maxHeight: number } | undefined {
  if (controlsTop === undefined) return;
  const bottom = controlsTop - gap;
  // Borrow only as much of the title band as the measured source needs.
  // In an exceptionally short band the existing scrollable card can still
  // show the start of Source, provided there is room below the title.
  const top = sourceHeight !== undefined && sourceHeight <= bottom
    ? Math.min(preferredTop, bottom - sourceHeight)
    : preferredTop;
  const maxHeight = bottom - top;
  if (maxHeight > 2) return { top, maxHeight };
}
