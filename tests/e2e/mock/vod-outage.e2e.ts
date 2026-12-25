import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('buffered VOD keeps playing when session requests fail past the reconnect budget', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const title = 'title-1-1';
  const watchURL = '/__admin/download-watch/' + title;
  const saved = await browser.evaluate(async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  }, watchURL);
  const starts = /\/vela\/v0\/playback$/;
  let startCount = 0;
  await browser.route(starts, route => {
    if (route.request.method === 'POST') startCount++;
    return route.continue();
  });
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  let outage = '';
  try {
    const started = page.waitForResponse(response => response.ok() && response.request().method() === 'POST' &&
      starts.test(new URL(response.url()).pathname));
    await app.open('/vela/watch/' + title + '?positionSeconds=0');
    const { sessionId } = await (await started).json() as { sessionId: string };
    outage = '/__admin/sessions/' + sessionId + '/outage';
    await waitForVideoPlayback(browser, screen);
    const ahead = () => browser.evaluate(() => {
      for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
        const video = element.shadowRoot?.querySelector('video');
        if (!video) continue;
        for (let i = 0; i < video.buffered.length; i++) {
          if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) >= video.currentTime) {
            return video.buffered.end(i) - video.currentTime;
          }
        }
      }
      return 0;
    });
    await expect.poll(ahead, { timeout: 45_000 }).toBeGreaterThan(12);
    const before = (await videoState(browser)).position;
    const durationMs = 23_000;
    const firstRefusal = page.waitForResponse(response => response.status() === 503 &&
      new URL(response.url()).pathname === '/vela/v0/sessions/' + sessionId);
    // Keep media reachable so different browser buffer watermarks don't turn this
    // control connection test into a check of each browser's media retry behavior.
    expect(await browser.evaluate(async ({ url, durationMs }) => (await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ durationMs, media: false }),
    })).status, { url: outage, durationMs })).toBe(204);
    const cut = Date.now();
    await firstRefusal;
    await expect.poll(() => Date.now() - cut, { timeout: 45_000 }).toBeGreaterThan(17_000);
    const during = await videoState(browser);
    expect(during.hasFrame && !during.paused).toBe(true);
    expect(during.position).toBeGreaterThan(before + 2);
    await expect.poll(async () => (await videoState(browser)).position, { timeout: 45_000 }).toBeGreaterThan(during.position + 0.25);
    expect(startCount).toBe(1);
    const reported = page.waitForResponse(response => response.ok() &&
      new URL(response.url()).pathname === '/vela/v0/sessions/' + sessionId + '/observations');
    await reported;
    expect(startCount).toBe(1);
    await expect(screen.getByTestId('player-retry')).toBeHidden();
  } finally {
    if (outage) expect(await browser.evaluate(async url => (await fetch(url, { method: 'DELETE' })).status, outage)).toBe(204);
    try {
      const stage = screen.getByTestId('player-stage-input');
      if (await stage.isVisible()) {
        await browser.mouse.move(120, 120);
        await screen.getByTestId('player-close').tap();
        await expect(stage).toBeHidden();
      }
    } finally {
      await browser.unroute(starts);
      expect(await browser.evaluate(async ({ watchURL, saved }) => (await fetch(watchURL, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
      })).status, { watchURL, saved })).toBe(200);
    }
  }
});
