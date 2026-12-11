import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { blockAfterNextSeek } from '../../../mock-server/seek-ui-delay';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('a playing seek survives a delayed renderer without a source reopen', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const title = 'title-1-1';
  const watch = origin + '/__admin/download-watch/' + title;
  const sidecar = origin + '/__admin/sidecar';
  const savedSidecar = await (await fetch(sidecar)).text();
  const post = (url: string, body: string, method = 'POST') =>
    fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body });
  const savedWatch = await (await fetch(watch)).text();
  const starts: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/playback')) starts.push(request.url());
  });
  try {
    expect((await post(sidecar, JSON.stringify({ enabled: true, selected: false, pathId: 'direct' }))).status).toBe(200);
    await app.open('/vela/watch/' + title + '?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    await browser.evaluate(blockAfterNextSeek);
    await screen.getByTestId('player-stage-input').press('j');
    const markers = () => browser.evaluate(() => ({
      landed: Number(document.documentElement.dataset.mockSeekLanded ?? 0),
      reopened: document.documentElement.dataset.mockSeekReopened ?? null,
    }));
    await expect.poll(async () => (await markers()).landed, { timeout: 25_000 }).toBeGreaterThan(0);
    const landed = (await markers()).landed;
    await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(landed + 5);
    expect((await markers()).reopened).toBeNull();
    expect(starts).toHaveLength(1);
    await app.screenshot('seek-after-renderer-delay');
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect((await post(sidecar, savedSidecar)).status).toBe(200);
      expect((await post(watch, savedWatch, 'PUT')).status).toBe(200);
    }
  }
});
