/** The screen's existing item action follows the same client-launch result as the title page.
 * An empty target is a declared launch that this host cannot play. */
export function screenItemRoute(id: string, detail?: { playTarget?: string }) {
  if (detail?.playTarget === `${id}|app`) return '/play/app/[id]';
  if (detail?.playTarget === '') return '/title/[id]';
  return '/watch/[id]';
}
