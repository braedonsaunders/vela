import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';

async function signInTv({ app, browser, screen }: { app: App; browser: Browser; screen: Screen }) {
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
  return page;
}

test('TV remote opens one live channel row and traverses both picture panels', async ({ app, browser, screen }) => {
  const page = await signInTv({ app, browser, screen });
  await app.open('/vela/watch/channel-1?kind=channel');
  await waitForVideoPlayback(browser, screen);
  await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count(), { timeout: 45_000 }).toBe(2);
  const path = () => new URL(page.url()).pathname;
  const row = page.getByTestId('player-live-channel-row');
  const focus = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  const panel = page.getByTestId('live-tv-panel');
  /** Both bars of the player are away: the picture stands alone, or with the panel. */
  const barsAway = () => page.locator('[data-player-focus-zone][inert]').count();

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
  // The panel takes the place of the controls, and closing it leaves the picture alone.
  await expect.poll(barsAway).toBe(2);
  await expect.poll(() => row.count()).toBe(0);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => panel.locator('#guide-rail-all').count()).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.locator('#guide-rail-channel-1').count()).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
  await expect.poll(focus).toBe('player-stage-input');
  expect(await barsAway()).toBe(2);
  expect(path()).toBe('/vela/watch/channel-1');

  // A place left behind in the list belongs to that visit: the next one starts at the channel on air.
  const focusedRow = () => page.evaluate(() => document.activeElement?.id);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedRow).toBe('guide-rail-channel-2');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
  await expect.poll(focus).toBe('player-stage-input');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);

  // Over the bare picture the list comes alone: the controls never show, not even for a moment.
  await expect.poll(focus).toBe('player-stage-input');
  await page.evaluate(() => {
    const seen = Object.assign(window, { barsSeen: 0 });
    const look = () => {
      if (document.querySelectorAll('[data-player-focus-zone][inert]').length < 2) seen.barsSeen++;
      requestAnimationFrame(look);
    };
    look();
  });
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focusedRow).toBe('guide-rail-channel-1');
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => (window as unknown as { barsSeen: number }).barsSeen)).toBe(0);
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedRow).toBe('guide-rail-channel-2');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => panel.count()).toBe(0);
});

test('a channel keeps the place of its timeline until it can rewind', async ({ app, browser, screen }) => {
  const page = await signInTv({ app, browser, screen });
  const setRewind = (rewindSegments: number) => page.evaluate(async count => (await (await fetch('/__admin/live-faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rewindSegments: count }),
  })).json()).rewindSegments, rewindSegments);
  // Twenty seconds: a rewind window, and still too short to seek in.
  expect(await setRewind(5)).toBe(5);
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await expect.poll(async () => (await videoState(browser)).paused, { timeout: 45_000 }).toBe(false);
    await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count(), { timeout: 45_000 }).toBe(2);
    await page.keyboard.press('Enter');
    const place = page.getByTestId('player-live-timeline-place');
    const row = page.getByTestId('player-live-channel-row');
    const back = page.getByTestId('player-back-10');
    await expect.poll(() => place.count()).toBe(1);
    expect(await back.isDisabled()).toBe(true);
    await page.waitForTimeout(700);
    const before = { row: await row.boundingBox(), back: await back.boundingBox() };
    expect(await setRewind(0)).toBe(0);
    await expect.poll(async () => {
      await page.keyboard.press('ArrowRight');
      return page.getByTestId('player-live-timeline').count();
    }, { timeout: 45_000 }).toBe(1);
    expect(await place.count()).toBe(0);
    await expect.poll(() => back.isDisabled()).toBe(false);
    expect({ row: await row.boundingBox(), back: await back.boundingBox() }).toEqual(before);
  } finally {
    await setRewind(0);
  }
});
