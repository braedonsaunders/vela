import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState } from './player-ready';
import { signInMockViewer } from './sign-in';

test('live video clears startup even when the engine keeps reporting buffering', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const setFixture = (pluto: number) => browser.evaluate(async pluto => {
    const response = await fetch('/__admin/live-faults', { method: 'POST', body: JSON.stringify({ pluto }) });
    return (await response.json()).pluto;
  }, pluto);
  await page.addInitScript(() => {
    // Keep the browser clock and video output real. Fault only the events that
    // tell the web engine buffering has ended: its play acknowledgement, playing
    // event, and the timeupdate fallback.
    const play = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = function() {
      return play.call(this).then(() => new Promise<void>(resolve => {
        window.addEventListener('velaReleasePlay', () => resolve(), { once: true });
      }));
    };
    const add = HTMLVideoElement.prototype.addEventListener;
    const hooked = new WeakSet<HTMLVideoElement>();
    Reflect.set(window, 'velaSuppressedPlaying', 0);
    HTMLVideoElement.prototype.addEventListener = function(
      type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions,
    ) {
      if (!hooked.has(this)) {
        hooked.add(this);
        add.call(this, 'playing', event => {
          Reflect.set(window, 'velaSuppressedPlaying', Reflect.get(window, 'velaSuppressedPlaying') + 1);
          event.stopImmediatePropagation();
          this.dispatchEvent(new Event('waiting'));
        }, true);
        add.call(this, 'timeupdate', event => event.stopImmediatePropagation(), true);
      }
      add.call(this, type, listener, options);
    };
  });
  const sessions = new Set<string>();
  const responsePattern = /\/live\/pluto\/index\.m3u8(?:\?|$)/;
  page.on('response', response => {
    if (responsePattern.test(response.url())) {
      const session = /\/sessions\/media\/([^/]+)\//.exec(response.url())?.[1];
      if (session) sessions.add(session);
    }
  });
  try {
    expect(await setFixture(1)).toBe(1);
    const playlist = page.waitForResponse(response => responsePattern.test(response.url()) && response.ok());
    await app.open('/vela/watch/channel-1?kind=channel');
    const manifest = await (await playlist).text();
    expect(manifest).toContain('#EXT-X-TARGETDURATION:5');
    expect(manifest).toContain('#EXT-X-DISCONTINUITY\n#EXTINF:5.000,');

    await expect.poll(async () => {
      const video = await videoState(browser);
      return video.hasFrame && !video.paused && !video.seeking;
    }, { timeout: 45_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => Number(Reflect.get(window, 'velaSuppressedPlaying')))).toBeGreaterThan(0);
    const start = (await videoState(browser)).position;
    // The fixture marks a discontinuity every 15 seconds. This span
    // necessarily crosses one and also outlasts the slow-start timer.
    await expect.poll(async () => (await videoState(browser)).position - start, { timeout: 45_000 }).toBeGreaterThan(16);
    await app.screenshot('live-buffering-with-picture');
    await expect(screen.getByTestId('player-status')).toBeHidden({ timeout: 500 });
    await expect(screen.getByText('Playback is taking longer than expected', { exact: false })).toBeHidden();
    expect(sessions.size).toBe(1);
  } finally {
    try {
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.dispatchEvent(new Event('velaReleasePlay')));
    } finally {
      await setFixture(0);
    }
  }
});
