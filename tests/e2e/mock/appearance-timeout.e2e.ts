import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a stalled appearance catalog releases the launch cover', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const catalog = '**/vela/skins/catalog.json';
  const stalledUrl = new URL('/__admin/stalled-appearance-catalog', page.url()).href;
  await page.route(catalog, route => route.continue({ url: stalledUrl }));
  try {
    const stalled = page.waitForResponse(response => response.url() === stalledUrl || response.url().endsWith('/vela/skins/catalog.json'));
    await app.open('/vela/');
    expect((await stalled).status()).toBe(200);
    // The 2.5 s deadline may already have released the cover by the time the stalled response
    // is seen on a slow runner, so only its release and Home are asserted.
    await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
    await expect(screen.getByRole('link', 'Home')).toBeVisible();
  } finally {
    await page.unroute(catalog);
  }
});
