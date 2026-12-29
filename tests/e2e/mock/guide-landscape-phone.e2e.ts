import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { guide } from '@vela/protocol/fixtures/catalogue';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('rotating a playing guide preview keeps the picture and Back sideways stops it', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Uses Chromium touch viewport rotation');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const input = await page.context().newCDPSession(page);
  const rotate = (sideways: boolean, long = 844, short = 390) => input.send('Emulation.setDeviceMetricsOverride', {
    width: sideways ? long : short, height: sideways ? short : long,
    screenWidth: sideways ? long : short, screenHeight: sideways ? short : long,
    deviceScaleFactor: 1, mobile: true,
    screenOrientation: sideways ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  });
  const preview = page.getByTestId('guide-preview-mute');
  const stage = page.getByTestId('watch-stage');
  const video = page.locator('video');
  const day = page.getByTestId('guide-day-menu');
  const guidePage = page.getByTestId('guide-page');
  const menu = page.getByTestId('guide-shell-menu');
  const nav = page.getByRole('navigation').or(page.getByTestId('mobile-navigation'));
  const navigationVisible = async () => (await Promise.all((await nav.all()).map(node => node.isVisible()))).some(Boolean);
  const isGuide = (url: URL) => url.pathname === '/vela/live';
  const isWatch = (url: URL) => url.pathname.startsWith('/vela/watch/') && url.searchParams.get('guideWatch') === 'rotation';
  const tunes: string[] = [];
  const stops: string[] = [];
  page.on('response', response => {
    const request = response.request();
    if (!response.ok() || request.method() !== 'POST') return;
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/playback') && request.postDataJSON()?.channelId) tunes.push(path);
    const session = /\/sessions\/([^/]+)\/commands$/.exec(path)?.[1];
    if (session && request.postDataJSON()?.kind === 'stop') stops.push(session);
  });

  try {
    await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await rotate(false);
    const tomorrow = Date.now() + 24 * 60 * 60_000;
    const channel = 'channel-2';
    const programme = guide(tomorrow, tomorrow + 60 * 60_000, [channel])[0]!;
    const query = new URLSearchParams({ ch: channel, prog: programme.id, at: programme.start });
    const keptPlace = page.getByTestId(`guide-programme-${channel}|${encodeURIComponent(programme.id)}`);
    await app.open(`/vela/live?${query}`);
    await expect.poll(() => keptPlace.getAttribute('aria-selected')).toBe('true');
    // A viewer may need to opt in to preview playback with reduced motion.
    const tuneIn = page.getByRole('button', { name: /^Tune in to / });
    await expect.poll(async () => await preview.isVisible() || await tuneIn.isVisible()).toBe(true);
    if (await tuneIn.isVisible()) await tuneIn.click();
    await preview.waitFor();
    const mountedGuide = await guidePage.elementHandle();
    const sameGuide = () => mountedGuide.evaluate(node => node.isConnected);
    const picture = await video.elementHandle();
    const samePicture = () => picture.evaluate(node => node instanceof HTMLVideoElement && node.isConnected && !node.paused);
    const tuneCount = tunes.length;
    const stopCount = stops.length;
    expect(tuneCount).toBeGreaterThan(0);

    await rotate(true);
    await page.waitForURL(isWatch);
    const watch = new URL(page.url()).pathname;
    await stage.waitFor();
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([844, 390]);
    await expect.poll(samePicture).toBe(true);

    await rotate(false);
    await page.waitForURL(isGuide);
    await preview.waitFor();
    await expect.poll(() => keptPlace.getAttribute('aria-selected')).toBe('true');
    await expect.poll(samePicture).toBe(true);
    expect(tunes.length).toBe(tuneCount);
    expect(stops.length).toBe(stopCount);
    expect(await sameGuide()).toBe(true);
    await expect.poll(navigationVisible).toBe(true);
    expect(await menu.count()).toBe(0);

    await rotate(true, 812, 375);
    await page.waitForURL(isWatch);
    expect(new URL(page.url()).pathname).toBe(watch);
    await stage.waitFor();
    await page.goBack();
    await page.waitForURL(isGuide);
    await day.waitFor();
    expect(await page.getByRole('button', { name: 'Back to top', exact: true }).count()).toBe(1);
    await page.getByTestId('guide-tile-container').waitFor({ state: 'detached' });
    await expect.poll(() => keptPlace.getAttribute('aria-selected')).toBe('true');
    await video.waitFor({ state: 'detached' });
    await expect.poll(() => stops.length).toBe(stopCount + 1);
    expect(tunes.length).toBe(tuneCount);
    expect(await sameGuide()).toBe(true);

    await menu.waitFor();
    await expect.poll(navigationVisible).toBe(false);
    const rows = page.getByTestId('guide-rows');
    const mountedRows = await rows.elementHandle();
    expect(await rows.evaluate(node => Math.floor(node.clientHeight / 44))).toBeGreaterThanOrEqual(5);
    await rows.evaluate(node => { node.scrollTop = 88; });
    await expect.poll(() => rows.evaluate(node => node.scrollTop)).toBe(88);
    await menu.click();
    await expect.poll(navigationVisible).toBe(true);
    expect(await rows.evaluate(node => node.scrollTop)).toBe(88);
    await menu.click();
    await expect.poll(navigationVisible).toBe(false);
    await menu.click();
    await expect.poll(navigationVisible).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(navigationVisible).toBe(false);
    await menu.click();
    await expect.poll(navigationVisible).toBe(true);
    await rows.dispatchEvent('pointerup', { pointerType: 'touch' });
    await expect.poll(navigationVisible).toBe(false);
    expect(await mountedRows.evaluate(node => node.isConnected && node.scrollTop === 88)).toBe(true);

    await menu.click();
    await expect.poll(navigationVisible).toBe(true);
    await rotate(false, 812, 375);
    await menu.waitFor({ state: 'detached' });
    await expect.poll(navigationVisible).toBe(true);
    await rotate(true);
    await menu.waitFor();
    await expect.poll(navigationVisible).toBe(false);
    expect(await rows.evaluate(node => Math.floor(node.clientHeight / 44))).toBeGreaterThanOrEqual(5);
    expect(await sameGuide()).toBe(true);
  } finally {
    await app.open('/vela/');
    await input.send('Emulation.clearDeviceMetricsOverride');
    await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await input.detach();
  }
});
