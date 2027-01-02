import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';

test('TV remote opens one live channel row and traverses both picture panels', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const url = new URL(await browser.url());
  const page = runningBrowserPage(url.origin);
  await page.addInitScript(() => Object.assign(window, { __VELA_WEB_APP_HOST__: {
    name: 'Test TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
    externalAuthPopup: false, nativeVideoCodecs: [], exit() {},
  } }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await app.open('/vela/');
  await screen.getByTestId('connect-address-open').tap();
  await screen.getByRole('textbox', 'Server address').fill(url.origin);
  await screen.getByTestId('connect-continue').tap();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });

  await app.open('/vela/watch/channel-1?kind=channel');
  await waitForVideoPlayback(browser, screen);
  await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count(), { timeout: 45_000 }).toBe(2);
  const path = () => new URL(page.url()).pathname;
  const row = page.getByTestId('player-live-channel-row');
  const focus = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  const panel = page.getByTestId('live-tv-panel');

  await page.keyboard.press('Enter');
  await expect.poll(() => row.count()).toBe(1);
  await expect.poll(focus).toBe('player-toggle');
  await expect.poll(() => page.getByTestId('player-toggle').getAttribute('aria-label')).toBe('Pause');
  expect(path()).toBe('/vela/watch/channel-1');
  // The timeline lies between the buttons and the channel row, and is met on the way both up and down.
  await page.keyboard.press('ArrowUp');
  await expect.poll(focus).toBe('player-scrub');
  await page.keyboard.press('ArrowUp');
  await expect.poll(focus).toBe('player-live-channel-0');
  await page.keyboard.press('ArrowDown');
  await expect.poll(focus).toBe('player-scrub');
  await page.keyboard.press('ArrowDown');
  await expect.poll(focus).toBe('player-toggle');

  await page.keyboard.press('ArrowUp');
  await expect.poll(focus).toBe('player-scrub');
  await page.keyboard.press('ArrowUp');
  await expect.poll(focus).toBe('player-live-channel-0');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => panel.count()).toBe(1);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => panel.locator('#guide-rail-all').count()).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.locator('#guide-rail-channel-1').count()).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
  await expect.poll(focus).toBe('player-live-channel-0');
  expect(path()).toBe('/vela/watch/channel-1');

  // A place left behind in the list belongs to that visit: the next one starts at the channel on air.
  const focusedRow = () => page.evaluate(() => document.activeElement?.id);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedRow).toBe('guide-rail-channel-2');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
  await expect.poll(focus).toBe('player-live-channel-0');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);

  // Over the bare picture too the list has the remote, and keeps it after the controls have come up behind it.
  await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count(), { timeout: 20_000 }).toBe(2);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.waitForTimeout(1000);
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedRow).toBe('guide-rail-channel-2');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
});
