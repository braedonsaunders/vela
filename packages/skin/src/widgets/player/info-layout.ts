// All positions are relative to the chrome frame. The controls reserve their
// band even while hidden, so revealing them cannot cover the card.
export function playbackInfoLayout(
  controlsTop: number | undefined,
  gap: number,
  preferredTop: number,
  sourceHeight?: number,
  minimumTop = 0,
): { top: number; maxHeight: number } | undefined {
  if (controlsTop === undefined) return;
  const bottom = controlsTop - gap;
  // Use the space down to the header edge when the measured source needs it.
  // In an exceptionally short band the existing scrollable card can still
  // show the start of Source, provided there is room below the header.
  const top = sourceHeight !== undefined && sourceHeight <= bottom
    ? Math.max(minimumTop, Math.min(preferredTop, bottom - sourceHeight))
    : preferredTop;
  const maxHeight = bottom - top;
  if (maxHeight > 2) return { top, maxHeight };
}
