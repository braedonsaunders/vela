import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { PLAYER_CHROME_IDLE_MS } from '../../../packages/skin/src/widgets/player/idle-visibility';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('Tab wakes the sleeping chrome and a focused button renews its idle deadline', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watch = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), watch);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.clock.install();
  const hiddenZones = () => page.locator('[data-player-focus-zone][inert]').count();
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=0');
    await waitForVideoPlayback(browser, screen);
    await expect.poll(hiddenZones).toBe(2);
    const active = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press('Tab');
    expect(await active.evaluate(element => element === document.activeElement)).toBe(true);
    await active.dispose();
    await expect.poll(hiddenZones).toBe(0);
    await page.evaluate(() => {
      document.addEventListener('keydown', event => {
        if (event.key === 'Tab' && !event.defaultPrevented) document.body.dataset.tabPassed = 'true';
      }, { once: true });
    });
    await page.keyboard.press('Tab');
    expect(await page.locator('body').getAttribute('data-tab-passed')).toBe('true');

    const close = page.getByTestId('player-close');
    await close.focus();
    // Keep the watch route open after proving the key reached the focused control.
    await close.evaluate(button => button.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.defaultPrevented) button.dataset.enterPassed = 'true';
      event.preventDefault();
      event.stopPropagation();
    }, { once: true }));
    await page.clock.fastForward(PLAYER_CHROME_IDLE_MS - 1000);
    await page.keyboard.press('Enter');
    expect(await close.getAttribute('data-enter-passed')).toBe('true');
    await page.clock.fastForward(1500);
    expect(await hiddenZones()).toBe(0);
    await app.screenshot('player-keyboard-wake');
    await page.clock.fastForward(PLAYER_CHROME_IDLE_MS);
    await expect.poll(hiddenZones).toBe(2);
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watch, saved })).toBe(200);
  }
});
