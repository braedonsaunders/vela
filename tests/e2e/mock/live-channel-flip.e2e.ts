import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

// Issue #228: on Live TV one Up/Down press tunes at once, and keeps tuning while the bar brought up
// by the channel change stands, until any other key.

/** A web TV's remote moves focus with the arrows. */
const webTv = () => Object.assign(window, { __VELA_WEB_APP_HOST__: {
  name: 'Test TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
  externalAuthPopup: false, nativeVideoCodecs: [], exit() {},
} });

for (const tv of [false, true]) test(`${tv ? 'a web TV remote' : 'a keyboard'} keeps flipping channels under the bar a channel change brought up`, async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  if (tv) {
    // A web app host is not served by the server: it connects and signs in like a TV app.
    await page.addInitScript(webTv);
    await page.reload();
    await screen.getByTestId('connect-address-open').tap();
    await screen.getByRole('textbox', 'Server address').fill(new URL(page.url()).origin);
    await screen.getByTestId('connect-continue').tap();
    await screen.getByRole('button', 'Sign in with a username instead').tap();
    await screen.getByRole('textbox', 'Username').fill('demo');
    await screen.getByRole('textbox', 'Password').fill('vela');
    await screen.getByRole('button', 'Sign in').press('Enter');
    await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });
  }
  const path = () => new URL(page.url()).pathname;
  const hiddenZones = () => page.locator('[data-player-focus-zone][inert]').count();
  const toggleFocused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'player-toggle');
  await app.open('/vela/watch/channel-1?kind=channel');
  await waitForVideoPlayback(browser, screen);
  await browser.mouse.move(2, 2);
  await expect.poll(hiddenZones, { timeout: 45_000 }).toBe(2);

  // One press tunes at once, without the mini guide, and brings the bar up.
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[aria-label="Channels"] [role="button"]')) Reflect.set(window, 'velaMiniGuideSeen', true);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const miniGuideSeen = () => page.evaluate(() => Reflect.get(window, 'velaMiniGuideSeen') === true);
  await page.keyboard.press('ArrowDown');
  await expect.poll(path, { interval: 30 }).toBe('/vela/watch/channel-2');
  await expect.poll(hiddenZones).toBe(0);
  expect(await toggleFocused()).toBe(false);

  // The next press, a moment later and under that bar, tunes again.
  await page.waitForTimeout(900);
  expect(await hiddenZones()).toBe(0);
  await page.keyboard.press('ArrowDown');
  await expect.poll(path, { interval: 30 }).toBe('/vela/watch/channel-3');
  expect(await miniGuideSeen()).toBe(false);
  await page.waitForTimeout(900);
  await page.keyboard.press('ArrowUp');
  await expect.poll(path, { interval: 30 }).toBe('/vela/watch/channel-2');

  // Another key ends it. On a TV that press enters the bar, and Up/Down moves between its controls again.
  await page.waitForTimeout(700);
  await page.keyboard.press(tv ? 'Enter' : 'ArrowLeft');
  if (tv) {
    await expect.poll(toggleFocused).toBe(true);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(1200);
    expect(path()).toBe('/vela/watch/channel-2');
    // Back hides a bar whose control has focus.
    await page.keyboard.press('Escape');
  }
  expect(path()).toBe('/vela/watch/channel-2');

  // Presses in quick succession pass channels and open only the last one.
  await expect.poll(hiddenZones, { timeout: 45_000 }).toBe(2);
  const opened: string[] = [];
  page.on('framenavigated', () => { opened.push(path()); });
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await expect.poll(path, { timeout: 45_000 }).toBe('/vela/watch/channel-5');
  expect(opened).not.toContain('/vela/watch/channel-4');
});

test('the guide comes back on the channel flicked to in full screen', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const path = () => new URL(page.url()).pathname;
  const focusedChannel = () => page.evaluate(() =>
    document.activeElement?.closest('[data-channel]')?.getAttribute('data-channel') ?? document.activeElement?.getAttribute('data-testid') ?? '');
  await app.open('/vela/live');
  const rail = page.getByTestId('guide-rail-channel-1');
  await rail.waitFor();
  await expect.poll(async () => {
    await rail.focus();
    return rail.evaluate(node => new Promise<boolean>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(node === document.activeElement)))));
  }).toBe(true);
  await page.keyboard.press('Enter');
  await expect.poll(path, { timeout: 45_000 }).toBe('/vela/watch/channel-1');
  await waitForVideoPlayback(browser, screen);
  await browser.mouse.move(2, 2);
  await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count(), { timeout: 45_000 }).toBe(2);
  await page.keyboard.press('ArrowDown');
  await expect.poll(path, { interval: 30 }).toBe('/vela/watch/channel-2');
  await page.waitForTimeout(900);
  await page.keyboard.press('ArrowDown');
  await expect.poll(path, { interval: 30 }).toBe('/vela/watch/channel-3');
  await page.goBack();
  await expect.poll(path).toBe('/vela/live');
  await expect.poll(focusedChannel).toMatch(/channel-3\b/);
});
