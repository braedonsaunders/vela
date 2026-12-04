import { expect, test } from 'bun:test';
import { isDetailBackdrop } from '../src/modal-backdrop';

test('dismisses only from the route scrim, allowing clicks in the frame and portalled menus', () => {
  const hit = (...ids: string[]) => ({
    closest: (selector: string) => ids.some(id => selector === `[data-testid="${id}"]`) ? {} as Element : null,
  });
  expect(isDetailBackdrop(hit('detail-route'))).toBe(true);
  expect(isDetailBackdrop(hit('detail-route', 'detail-frame'))).toBe(false);
  expect(isDetailBackdrop(hit('menu'))).toBe(false);
});
