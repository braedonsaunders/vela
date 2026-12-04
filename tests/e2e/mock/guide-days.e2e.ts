import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('the portrait guide reveals the selected day after Now, a date tap and time paging', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 800, height: 1280 });
  await app.open('/vela/live');
  const strip = page.getByLabel('Day', { exact: true });
  const today = strip.getByRole('button', { name: /^Today\b/ });
  const tomorrow = strip.getByRole('button', { name: /^Tomorrow\b/ });
  const chipColor = (chip: typeof today) => chip.evaluate(element => getComputedStyle(element).backgroundColor);
  const inView = () => today.evaluate(chip => {
    const viewport = chip.closest('[aria-label="Day"]')?.getBoundingClientRect();
    if (!viewport) return false;
    const { left, right } = chip.getBoundingClientRect();
    return left >= viewport.left - 1 && right <= viewport.right + 1;
  });
  await expect.poll(inView).toBe(true);
  const activeColor = await chipColor(today);
  await strip.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect.poll(inView).toBe(false);
  await page.getByRole('button', { name: 'Jump to now', exact: true }).click();
  await expect.poll(inView).toBe(true);
  await tomorrow.click();
  await expect.poll(() => chipColor(tomorrow)).toBe(activeColor);
  await page.getByRole('button', { name: 'Earlier programmes', exact: true }).click();
  await expect.poll(() => chipColor(today)).toBe(activeColor);
  await expect.poll(inView).toBe(true);
});
