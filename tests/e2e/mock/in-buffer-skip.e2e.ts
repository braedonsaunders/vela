import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('a buffered ten-second skip keeps the media and reports the new position on the same generation', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const title = 'title-1-1';
  const watch = origin + '/__admin/download-watch/' + title;
  const sidecar = origin + '/__admin/sidecar';
  const savedWatch = await (await fetch(watch)).text();
  const savedSidecar = await (await fetch(sidecar)).text();
  const write = (url: string, body: string, method = 'POST') =>
    fetch(url, { method, body, headers: { 'Content-Type': 'application/json' } });
  const observations: { positionSeconds: number; seekGeneration: number; sourceGeneration: number }[] = [];
  let seeks = 0;
  let starts = 0;
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/playback')) starts++;
    if (path.endsWith('/commands') && request.postDataJSON()?.kind === 'seek') seeks++;
    if (path.endsWith('/observations')) observations.push(request.postDataJSON());
  });
  try {
    expect((await write(sidecar, JSON.stringify({ enabled: true, selected: false, pathId: 'remux' }))).status).toBe(200);
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    await app.open('/vela/watch/' + title + '?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    const video = page.locator('[data-testid="watch-stage"] video').first();
    await expect.poll(() => video.evaluate(media => {
      const v = media as HTMLVideoElement;
      return Array.from({ length: v.buffered.length }, (_, i) => v.buffered.end(i) - v.currentTime)
        .some((ahead, i) => v.buffered.start(i) <= v.currentTime && ahead > 12);
    }), { timeout: 45_000 }).toBe(true);
    await expect.poll(() => observations.length).toBeGreaterThan(0);
    const before = observations.at(-1)!;
    const startsBeforeSkip = starts;
    const proof = await video.evaluateHandle(media => {
      const v = media as HTMLVideoElement;
      const sample = { video: v, position: v.currentTime, asked: performance.now(), reopens: 0, spinner: false,
        targetFrame: null as number | null };
      v.addEventListener('loadstart', () => sample.reopens++);
      const status = '[data-testid="player-status"]';
      new MutationObserver(records => {
        sample.spinner ||= records.some(record => Array.from(record.addedNodes).some(node =>
          node instanceof Element && (node.matches(status) || !!node.querySelector(status))));
      }).observe(document.body, { childList: true, subtree: true });
      const frame = (now: number, metadata: VideoFrameCallbackMetadata) => {
        // Further than playing on alone would be, however long the check takes.
        if (metadata.mediaTime - sample.position - (now - sample.asked) / 1000 > 5) sample.targetFrame = metadata.mediaTime;
        else v.requestVideoFrameCallback(frame);
      };
      v.requestVideoFrameCallback(frame);
      return sample;
    });
    await screen.getByTestId('player-stage-input').press('l');
    await expect.poll(() => proof.evaluate(sample => sample.targetFrame !== null), { timeout: 45_000 }).toBe(true);
    await expect.poll(() => observations.at(-1)?.positionSeconds ?? 0).toBeGreaterThan(before.positionSeconds + 9);
    const forward = observations.at(-1)!;
    await page.getByTestId('player-stage-input').hover();
    await screen.getByTestId('player-back-10').tap();
    await expect.poll(() => observations.at(-1)?.positionSeconds ?? Infinity).toBeLessThan(forward.positionSeconds - 7);
    expect(observations.at(-1)).toMatchObject({ seekGeneration: before.seekGeneration, sourceGeneration: before.sourceGeneration });
    expect(await proof.evaluate(sample => ({
      sameVideo: sample.video.isConnected, reopens: sample.reopens, spinner: sample.spinner,
    }))).toEqual({ sameVideo: true, reopens: 0, spinner: false });
    expect(seeks).toBe(0);
    expect(starts).toBe(startsBeforeSkip);
    await expect(screen.getByTestId('player-status')).toBeHidden();
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect((await write(sidecar, savedSidecar)).status).toBe(200);
      expect((await write(watch, savedWatch, 'PUT')).status).toBe(200);
    }
  }
});
