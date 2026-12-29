import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { reachHomeCollection } from './home-pagination';
import { signInMockViewer } from './sign-in';

describe('On Now channel artwork', () => {
  test('centres the full wide fallback logo inside the card with padding', async ({ app, browser, screen }) => {
    await browser.setViewport({ width: 1440, height: 900 });
    await signInMockViewer(app, screen);
    const heading = screen.getByRole('heading', 'On Now');
    await reachHomeCollection(browser, heading);

    const origin = await browser.evaluate(() => location.origin);
    const page = runningBrowserPage(origin);
    const logo = page.locator('img[src*="/artwork/channel-logo-fallback"]');
    await logo.scrollIntoViewIfNeeded();
    await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    const art = await logo.evaluate((image: HTMLImageElement) => {
      const { objectFit, objectPosition } = getComputedStyle(image);
      const { width, height } = image.getBoundingClientRect();
      // Home's browser image is inset directly inside the skin's full art frame.
      const frame = image.parentElement!.getBoundingClientRect();
      return { objectFit, objectPosition, ratio: image.naturalWidth / image.naturalHeight,
        letterboxed: width / height < image.naturalWidth / image.naturalHeight,
        padding: { x: Math.round(frame.width - width), y: Math.round(frame.height - height) } };
    });
    expect(art).toEqual({ objectFit: 'contain', objectPosition: '50% 50%', ratio: 4, letterboxed: true, padding: { x: 24, y: 24 } });
    await app.screenshot('on-now-logo-fallback');
  });
});
