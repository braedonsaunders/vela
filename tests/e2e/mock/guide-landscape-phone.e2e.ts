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
  const rotate = (sideways: boolean) => input.send('Emulation.setDeviceMetricsOverride', {
    width: sideways ? 792 : 323, height: sideways ? 323 : 792,
    screenWidth: sideways ? 792 : 323, screenHeight: sideways ? 323 : 792,
    deviceScaleFactor: 1, mobile: true,
    screenOrientation: sideways ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  });
  const preview = page.getByTestId('guide-preview-mute');
  const stage = page.getByTestId('watch-stage');
  const video = page.locator('video');
  const day = page.getByTestId('guide-day-menu');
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
    const picture = await video.elementHandle();
    const samePicture = () => picture.evaluate(node => node instanceof HTMLVideoElement && node.isConnected && !node.paused);
    const tuneCount = tunes.length;
    const stopCount = stops.length;
    expect(tuneCount).toBeGreaterThan(0);

    await rotate(true);
    await page.waitForURL(isWatch);
    const watch = new URL(page.url()).pathname;
    await stage.waitFor();
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([792, 323]);
    await expect.poll(samePicture).toBe(true);

    await rotate(false);
    await page.waitForURL(isGuide);
    await preview.waitFor();
    await expect.poll(() => keptPlace.getAttribute('aria-selected')).toBe('true');
    await expect.poll(samePicture).toBe(true);
    expect(tunes.length).toBe(tuneCount);
    expect(stops.length).toBe(stopCount);

    await rotate(true);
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
  } finally {
    await app.open('/vela/');
    await input.send('Emulation.clearDeviceMetricsOverride');
    await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await input.detach();
  }
});
