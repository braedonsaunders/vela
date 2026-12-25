import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('repeated seeks keep the controls responsive and play from the last target', async ({ app, browser, screen }) => {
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
  const seeks: number[] = [];
  let starts = 0;
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/playback')) starts++;
    if (!path.endsWith('/commands')) return;
    const command = request.postDataJSON();
    if (command?.kind === 'seek') seeks.push(command.positionSeconds);
  });
  try {
    expect((await write(sidecar, JSON.stringify({ enabled: true, selected: true, pathId: 'remux', windowed: true }))).status).toBe(200);
    await app.open('/vela/watch/' + title + '?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    const timing = await browser.evaluate(async () => {
      const stage = document.querySelector('[data-testid="player-stage-input"]');
      if (!stage) throw new Error('Missing player input');
      const video = Array.from(document.querySelectorAll('[data-testid="watch-stage"] *'))
        .map(element => element.shadowRoot?.querySelector('video')).find(Boolean);
      if (!video) throw new Error('Missing playback video');
      // Exercise server seeks even when native HLS has prefetched the targets.
      // Report just the leading two seconds of the current buffer during the burst.
      const nativeBuffered = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'buffered')!.get!;
      Object.defineProperty(video, 'buffered', { configurable: true, get() {
        const ranges: TimeRanges = nativeBuffered.call(video);
        return { length: ranges.length, start: (i: number) => ranges.start(i),
          end: (i: number) => Math.max(ranges.start(i), Math.min(ranges.end(i), video.currentTime + 2)) };
      } });
      // Let the engine publish the updated local seek range before pressing a key.
      await new Promise(resolve => setTimeout(resolve, 300));
      video.dispatchEvent(new Event('progress'));
      await new Promise(resolve => requestAnimationFrame(resolve));
      let previous = performance.now();
      let maxFrameGap = 0;
      let frame = 0;
      const record = (now: number) => {
        maxFrameGap = Math.max(maxFrameGap, now - previous);
        previous = now;
        frame = requestAnimationFrame(record);
      };
      frame = requestAnimationFrame(record);
      try {
        const departure = video.currentTime;
        const accepted: boolean[] = [];
        // Keep all four inputs within one burst window even on a busy runner.
        for (const key of ['MediaFastForward', 'MediaFastForward', 'MediaRewind', 'MediaFastForward']) {
          accepted.push(!stage.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
        }
        await new Promise(resolve => setTimeout(resolve, 350));
        return { accepted, maxFrameGap, departure };
      } finally {
        cancelAnimationFrame(frame);
        Reflect.deleteProperty(video, 'buffered');
      }
    });
    expect(timing.accepted).toEqual([true, true, true, true]);
    expect(timing.maxFrameGap).toBeGreaterThan(0);
    await expect.poll(() => seeks.length).toBe(1);
    expect(Math.abs(seeks[0]! - (timing.departure + 20))).toBeLessThan(3);
    const scrubber = screen.getByTestId('player-scrub');
    const duration = Number(await scrubber.getAttribute('aria-valuemax'));
    const box = await page.getByTestId('player-scrub').boundingBox();
    if (!box || duration <= 0) throw new Error('Missing timeline bounds');
    await page.mouse.click(box.x + box.width * 110 / duration, box.y + box.height / 2);
    await expect(screen.getByTestId('player-status')).toBeHidden();
    await expect.poll(async () => Number(await scrubber.getAttribute('aria-valuenow'))).toBeGreaterThan(112);
    expect((await videoState(browser)).paused).toBe(false);
    expect(starts).toBe(1);
    await page.mouse.move(box.x + box.width / 2, box.y - 100);
    await app.screenshot('after-repeated-seeks');
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect((await write(sidecar, savedSidecar)).status).toBe(200);
      expect((await write(watch, savedWatch, 'PUT')).status).toBe(200);
    }
  }
});
