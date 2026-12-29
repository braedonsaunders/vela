import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { CAPTION_MOVE_MS } from '../../../packages/skin/src/widgets/player/caption-area';
import { PLAYER_CHROME_IDLE_MS } from '../../../packages/skin/src/widgets/player/idle-visibility';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('captions ease back to their resting position after the scrubber hides', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const sidecar = origin + '/__admin/sidecar';
  const watch = origin + '/__admin/download-watch/title-1-1';
  const savedSidecar = await (await fetch(sidecar)).json();
  const savedWatch = await (await fetch(watch)).json();
  const write = async (url: string, value: unknown, method = 'POST') => {
    const response = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    expect(response.status).toBe(200);
  };
  const sampleKey = 'vela.e2e.captionRows';
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(key => {
    const rows: number[] = [];
    Reflect.set(window, Symbol.for(key), rows);
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.hasAttribute('data-vela-subtitle') && text === 'TrackingCaption') rows.push(Math.round(y));
      if (maxWidth === undefined) original.call(this, text, x, y);
      else original.call(this, text, x, y, maxWidth);
    };
  }, sampleKey);
  const rows = () => page.evaluate(key => Reflect.get(window, Symbol.for(key)) as number[] ?? [], sampleKey);
  await page.route('**/subtitles.vtt*', route => route.fulfill({
    contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:00.000 --> 00:03:00.000\nTrackingCaption\n',
  }));
  try {
    await write(sidecar, { enabled: true, selected: true, pathId: 'direct', windowed: false });
    await page.clock.install();
    await app.open('/vela/watch/title-1-1?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    await expect.poll(async () => (await rows()).length).toBeGreaterThan(0);

    // Let playback start in real time, then give the dismissal a deterministic frame cadence.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));
    const scrubber = page.getByTestId('player-scrub');
    const shown = page.locator('[data-player-focus-zone]:not([inert])').filter({ has: scrubber });
    const hidden = page.locator('[data-player-focus-zone][inert]').filter({ has: scrubber });
    await page.mouse.move(740, 370);
    await shown.waitFor({ state: 'attached' });
    const beforeWake = (await rows()).length;
    await page.clock.runFor(CAPTION_MOVE_MS + 32);
    let settled = await rows();
    expect(settled.length).toBeGreaterThan(beforeWake);
    let shownY = settled.at(-1)!;

    // The clock stands still: a menu that waited for the caption to move would never appear.
    await page.getByTestId('player-quality-button').click();
    const menu = page.getByTestId('player-menu');
    await menu.waitFor({ state: 'visible' });
    await page.getByTestId('player-quality-button').click();
    await menu.waitFor({ state: 'detached' });
    await page.clock.runFor(CAPTION_MOVE_MS + 32);
    settled = await rows();
    shownY = settled.at(-1)!;

    await page.clock.fastForward(PLAYER_CHROME_IDLE_MS);
    await hidden.waitFor({ state: 'attached' });
    await page.clock.runFor(CAPTION_MOVE_MS + 32);
    const movement = (await rows()).slice(settled.length);
    expect(movement.at(-1) ?? 0).toBeGreaterThan(shownY + 40);
    const furthestY = Math.max(shownY, ...movement);
    expect(new Set(movement.filter(y => y > shownY && y < furthestY)).size).toBeGreaterThan(1);
  } finally {
    await page.clock.resume();
    await app.open('/vela/');
    await page.unroute('**/subtitles.vtt*');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await write(sidecar, savedSidecar);
    await write(watch, savedWatch, 'PUT');
  }
});
