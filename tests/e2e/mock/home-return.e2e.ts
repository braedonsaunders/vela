import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

const bootstrapPath = /\/vela\/v0\/bootstrap(?:\?|$)/;

test('Home picks up progress from another device on return, even after a failed read, and keeps focus', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const id = 'title-1-3';
  const watchPath = '/__admin/download-watch/' + id;
  const original = await page.evaluate(async url => (await fetch(url)).json(), watchPath);
  const seed = (value: unknown) => page.evaluate(async ({ url, value }) => (await fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })).status, { url: watchPath, value });
  const shelf = page.getByRole('heading', { name: 'Continue Watching', exact: true })
    .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]');
  const added = shelf.getByTestId('title-' + id);
  // React Native Web turns visibility changes into AppState foreground events.
  const foreground = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const focusedId = () => page.evaluate(() => document.activeElement?.closest('[data-testid^="title-"]')?.getAttribute('data-testid')
    ?? document.activeElement?.getAttribute('data-testid'));
  let refused = 0;

  try {
    expect(await seed({ ...(original ?? {}), played: false, positionSeconds: 0 })).toBe(200);
    await app.open('/vela/');
    await expect(screen.getByRole('heading', 'Continue Watching')).toBeVisible();
    await waitForLaunchDismissal(screen);
    expect(await added.count()).toBe(0);
    const kept = shelf.locator('a[href^="/vela/title/"]').first();
    await kept.focus();
    const focused = await focusedId();
    expect(focused).toBeTruthy();
    const scrollY = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => { document.documentElement.dataset.homeReturnTest = 'same-document'; });

    // Watched on another device while this one was away.
    expect(await seed({ ...(original ?? {}), played: false, positionSeconds: 900 })).toBe(200);

    // Back after the spacing, while the server refuses: the read fails.
    await page.route(bootstrapPath, route => {
      refused++;
      return route.fulfill({ status: 400, contentType: 'application/json',
        body: JSON.stringify({ error: { class: 'request', code: 'unavailable', message: 'Refused', retry: { allowed: false } } }) });
    });
    const away = await page.evaluate(() => Date.now()) + 61_000;
    await page.clock.setFixedTime(new Date(away));
    await foreground();
    await expect.poll(() => refused, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.unrouteAll({ behavior: 'wait' });

    // The server answers again and the viewer foregrounds a few seconds later, well inside the
    // spacing: Home reads again.
    await page.clock.setFixedTime(new Date(away + 5_000));
    await expect.poll(async () => { await foreground(); return added.count(); }, { timeout: 15_000 }).toBe(1);
    expect(await focusedId()).toBe(focused);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    expect(await page.evaluate(() => document.documentElement.dataset.homeReturnTest)).toBe('same-document');
    await app.screenshot('home-return-after-failed-read');
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    expect(await seed(original)).toBe(200);
    await app.clearState();
  }
});
