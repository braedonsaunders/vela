import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('a link to a live channel asks the server for it once', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const asked: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/playback')) asked.push(request.url());
  });
  await app.open('/vela/watch/channel-2?kind=channel');
  await waitForVideoPlayback(browser, screen);
  expect(asked.length).toBe(1);
  await app.open('/vela/');
});

test('the browser\'s own HLS player joins a rewindable channel near live, no further than it can seek', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  test.skip(await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Only Safari plays through its own HLS player');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    for (const name of ['VideoDecoder', 'MediaSource', 'ManagedMediaSource'])
      Object.defineProperty(window, name, { value: undefined, configurable: true });
    const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
    const past: number[] = [];
    Object.assign(window, { soughtPastSeekable: past });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      ...clock, set(this: HTMLMediaElement, value: number) {
        const { seekable } = this;
        if (!seekable.length || value > seekable.end(seekable.length - 1)) past.push(value);
        clock.set!.call(this, value);
      },
    });
  });
  await app.open('/vela/watch/channel-2?kind=channel');
  await waitForVideoPlayback(browser, screen);
  const video = page.getByTestId('watch-stage').locator('video');
  const behind = await video.evaluate((element: HTMLVideoElement) =>
    element.seekable.end(element.seekable.length - 1) - element.currentTime);
  expect(behind).toBeLessThan(30);
  expect(await page.evaluate(() => (window as unknown as { soughtPastSeekable: number[] }).soughtPastSeekable)).toEqual([]);
  await app.open('/vela/');
});
