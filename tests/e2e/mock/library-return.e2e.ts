import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('Movies Recommendations picks up progress from another device when the viewer returns', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const id = 'title-1-3';
  const watchPath = '/__admin/download-watch/' + id;
  const original = await page.evaluate(async url => (await fetch(url)).json(), watchPath);
  const seed = (value: unknown) => page.evaluate(async ({ url, value }) => (await fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })).status, { url: watchPath, value });
  // The card's accessible name carries its progress (", 16% complete").
  const cardName = () => page.evaluate(testId => {
    const card = [...document.querySelectorAll(`[data-testid="${testId}"]`)].find(element => element.getBoundingClientRect().width > 0);
    return card?.getAttribute('aria-label') ?? card?.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '';
  }, 'title-' + id);
  // React Native Web turns visibility changes into AppState foreground events.
  const foreground = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  let rowReads = 0;
  page.on('request', request => { if (/\/vela\/v0\/libraries\/movies\/rows(?:\?|$)/.test(request.url())) rowReads++; });

  try {
    expect(await seed({ ...(original ?? {}), played: false, positionSeconds: 0 })).toBe(200);
    await app.open('/vela/library/movies');
    await expect(screen.getByRole('tab', 'Recommendations').first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(cardName, { timeout: 30_000 }).not.toBe('');
    expect(await cardName()).not.toContain('complete');

    // Watched on another device while this one was away.
    expect(await seed({ ...(original ?? {}), played: false, positionSeconds: 900 })).toBe(200);
    const readsBefore = rowReads;
    await page.clock.setFixedTime(new Date(await page.evaluate(() => Date.now()) + 61_000));
    await foreground();
    await expect.poll(cardName, { timeout: 15_000 }).toContain('complete');
    expect(rowReads).toBeGreaterThan(readsBefore);
    await app.screenshot('library-return-progress');
  } finally {
    expect(await seed(original)).toBe(200);
    await app.clearState();
  }
});
