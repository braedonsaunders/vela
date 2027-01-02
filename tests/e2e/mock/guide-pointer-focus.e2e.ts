import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { tuneGuideIn } from './guide-preview';
import { signInMockViewer } from './sign-in';

test('the guide preview keeps no focus frame from a click, and shows one for the keyboard', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.open('/vela/live');
  await tuneGuideIn(page);
  const tile = page.getByTestId('guide-tile');
  const frame = () => tile.evaluate(element => getComputedStyle(element).boxShadow);
  await tile.click();
  await waitForVideoPlayback(browser, screen);
  await page.goBack();
  await tile.waitFor();
  await page.waitForTimeout(500);
  expect(await frame()).toBe('none');
  await page.keyboard.press('Tab');
  await tile.focus();
  await expect.poll(async () => await frame() === 'none').toBe(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await app.open('/vela/');
});

test('a guide opened over its preview watches a channel on the first click', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await app.open('/vela/live');
  await tuneGuideIn(page);
  await page.getByRole('button', { name: 'Full-screen guide', exact: true }).click();
  await page.getByTestId('guide-tile').waitFor({ state: 'hidden' });
  await page.getByTestId('guide-rail-channel-3').click();
  await waitForVideoPlayback(browser, screen);
  expect(new URL(page.url()).pathname).toBe('/vela/watch/channel-3');
  await page.goBack();
  await app.open('/vela/');
});
