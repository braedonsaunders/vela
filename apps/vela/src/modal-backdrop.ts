/** Portalled sheets and menus outside the detail route do not dismiss it. */
export function isDetailBackdrop(target: Pick<Element, 'closest'>): boolean {
  return !!target.closest('[data-testid="detail-route"]') && !target.closest('[data-testid="detail-frame"]');
}
