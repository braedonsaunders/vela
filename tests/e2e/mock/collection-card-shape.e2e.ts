import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { reachHomeCollection } from './home-pagination';
import { signInMockViewer } from './sign-in';

describe('Home collection card shape', () => {
  test('all three collection cards render square artwork on desktop and phone', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await browser.setViewport(viewport);
      await app.open('/vela/');
      const heading = screen.getByRole('heading', 'Square collections');
      await reachHomeCollection(browser, heading);
      await heading.scrollIntoView();
      const artwork = () => browser.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('img[src*="square-collection-"]')]
        .filter(image => image.complete && image.naturalWidth > 0)
        .map(image => {
          const { width, height } = image.getBoundingClientRect();
          return { width, height };
        }).filter(({ width, height }) => width > 0 && height > 0));
      await expect.poll(async () => (await artwork()).length, { timeout: 45_000 }).toBe(3);
      expect((await artwork()).map(({ width, height }) => width / height)).toEqual([1, 1, 1]);
    }
  });
});
