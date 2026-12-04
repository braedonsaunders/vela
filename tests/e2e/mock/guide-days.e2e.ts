import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('Now reveals Today again in the portrait guide day strip', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 800, height: 1280 });
  await app.open('/vela/live');
  const strip = page.getByLabel('Day', { exact: true });
  const today = strip.getByRole('button', { name: /^Today\b/ });
  const inView = () => today.evaluate(chip => {
    const viewport = chip.closest('[aria-label="Day"]')?.getBoundingClientRect();
    if (!viewport) return false;
    const { left, right } = chip.getBoundingClientRect();
    return left >= viewport.left - 1 && right <= viewport.right + 1;
  });
  await expect.poll(inView).toBe(true);
  await strip.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect.poll(inView).toBe(false);
  await page.getByRole('button', { name: 'Jump to now', exact: true }).click();
  await expect.poll(inView).toBe(true);
});
