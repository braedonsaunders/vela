import type { Response } from 'playwright-core';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a direct search displays results while the Home feed is still loading', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const delayHome = (bootstrapDelayMs: number) => page.request.post(new URL('/__admin/faults', origin).href, {
    data: { bootstrapDelayMs },
  });

  expect((await delayHome(12_000)).status()).toBe(200);
  let homeSettled = false;
  const observeHome = (response: Response) => {
    if (new URL(response.url()).pathname === '/vela/v0/bootstrap' && response.ok()) homeSettled = true;
  };
  page.on('response', observeHome);
  try {
    // A cold open shares the session but must load the feed again.
    await page.goto(new URL('/vela/search?q=The+Last+Observatory', origin).href);
    await expect.poll(() => page.getByRole('heading', { name: 'Results for “The Last Observatory”', exact: true }).count()).toBe(1);
    const result = page.getByTestId('title-title-1-1').filter({ visible: true });
    await result.waitFor();
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    expect(homeSettled).toBe(false);
    expect(await page.getByTestId('vela-content-loader').filter({ visible: true }).count()).toBe(0);
    expect(await result.evaluate(card => {
      const rect = card.getBoundingClientRect();
      return rect.top >= 0 && rect.top < innerHeight;
    })).toBe(true);
    await expect.poll(() => homeSettled, { timeout: 45_000 }).toBe(true);
    await expect(screen.getByTestId('vela-content-loader')).toBeHidden();
  } finally {
    page.off('response', observeHome);
    expect((await delayHome(0)).status()).toBe(200);
  }
});
