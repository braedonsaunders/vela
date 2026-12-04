import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a plugin section offers a retry when its bootstrap announcement could not load', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const arm = (reads: number) => page.request.post(new URL('/__admin/faults', origin).href, { data: { bootstrapChangedReads: reads } });
  expect((await arm(3)).status()).toBe(200);
  try {
    await page.goto(origin + '/vela/screen/sports');
    const retry = screen.getByTestId('screen-discovery-retry');
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByText('This page isn’t available right now')).toBeVisible();
    await expect(screen.getByTestId('sports-screen-sports')).toHaveCount(0);
    await retry.tap();
    await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 30_000 });
    await expect(retry).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/vela/screen/sports');
  } finally {
    await arm(0);
  }
});
