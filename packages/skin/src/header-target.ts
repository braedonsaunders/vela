/** A header control is at least finger-sized, in the middle of which its content stays: a wordmark or
 * a plain label would otherwise sit at the top of the added room, above its neighbours. */
export function headerTarget(rows: Record<string, string | undefined>, tv: boolean): void {
  // Keep the visible TV tab and its focus fill at the document's scale on every canvas.
  const minimum = tv ? '44px' : '44, 44px';
  rows['min-width'] = `max(${minimum}, ${rows['min-width'] ?? '0px'})`;
  rows['min-height'] = `max(${minimum}, ${rows['min-height'] ?? '0px'})`;
  if (rows['flex-direction']?.startsWith('row')) rows['align-items'] ??= 'center';
  else rows['justify-content'] ??= 'center';
}
