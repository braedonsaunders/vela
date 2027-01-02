import { expect } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

// A provider that publishes nothing for a while and then everything at once leaves a player that much further
// behind live. Nobody chose that distance: the picture goes back to where it was by playing a little faster,
// never by a jump, and the voices keep their pitch.

const faults = (browser: Browser, body: Record<string, number>) => browser.evaluate(async value =>
  (await fetch('/__admin/live-faults', { method: 'POST', headers: { 'content-type': 'application/json' }, body: value })).status, JSON.stringify(body));

/** How far the picture is behind the wall clock, give or take a constant, and how it plays. */
const pace = (browser: Browser) => browser.evaluate(() => {
  for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
    const video = element.shadowRoot?.querySelector('video');
    if (video) return { behind: Date.now() / 1000 - video.currentTime, at: video.currentTime, buffered: video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0, ready: video.readyState, rate: video.playbackRate, pitch: video.preservesPitch, paused: video.paused };
  }
  return { behind: 0, at: 0, buffered: 0, ready: 0, rate: 0, pitch: false, paused: true };
});
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a live channel makes up what a pause of its provider cost', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const stage = screen.getByTestId('player-stage-input');
  try {
    await app.open('/vela/watch/channel-2?kind=channel');
    await waitForVideoPlayback(browser, screen);
    await wait(25_000);
    const before = await pace(browser);
    expect(before.rate).toBe(1);

    expect(await faults(browser, { stallNow: 26 })).toBe(200);
    await wait(28_000);
    await expect.poll(async () => (await pace(browser)).rate, { timeout: 40_000, interval: 250 }).toBeGreaterThan(1);
    const start = await pace(browser), at = Date.now();
    expect(start.behind - before.behind).toBeGreaterThan(5);
    expect(start.rate).toBeLessThan(1.06);
    expect(start.pitch).toBe(true);

    // Nothing but the speed moves the picture: the distance falls by what the speed gains.
    const full = Number(process.env.VELA_E2E_LIVE_PACE_SECONDS ?? 0);
    for (let last = start, next = start; Date.now() - at < Math.max(30, full) * 1000; last = next) {
      await wait(1000);
      next = await pace(browser);
      if (full) console.log(`pace ${Math.round((Date.now() - at) / 1000)} s: ${(next.behind - before.behind).toFixed(1)} s over, at ${next.at.toFixed(1)}, buffer ${next.buffered.toFixed(1)}, ready ${next.ready}, speed ${next.rate}`);
      expect(last.behind - next.behind).toBeLessThan(0.4);
    }
    // A busy runner drops below real time and gains less than the speed says. At normal speed it would gain nothing.
    expect(start.behind - (await pace(browser)).behind).toBeGreaterThan(0.3);
  } finally {
    await faults(browser, { stallAt: 0, stallSeconds: 0 });
    if (await stage.isVisible()) {
      await browser.mouse.move(120, 120);
      await screen.getByTestId('player-close').tap();
      await expect(stage).toBeHidden();
    }
  }
});
