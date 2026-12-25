import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('MSE opens on the sustainable encoder without warming or requesting an unsustainable rendition', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  test.skip(!await browser.evaluate(() => 'MediaSource' in window || 'ManagedMediaSource' in window),
    'Requires a browser with a Media Source implementation');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const faults = origin + '/__admin/faults';
  const watch = origin + '/__admin/download-watch/title-1-2';
  const saved = await (await fetch(faults)).json() as { adaptiveRungFacts: boolean };
  const savedWatch = await (await fetch(watch)).json();
  const write = async (url: string, value: unknown, method = 'POST') => {
    expect((await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    })).status).toBe(200);
  };
  const requests: string[] = [];
  const starts: unknown[] = [];
  const deliveryKey = `vela.pref.abr.body.${origin}.unmetered`;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/vela/v0/playback') starts.push(request.postDataJSON()?.abr);
    const match = /\/v(360|540|720)\/(?:init\.mp4|seg-\d+\.m4s)$/.exec(path);
    if (match) requests.push(match[1]);
    if (path.endsWith('/warm') && request.postDataJSON()?.variant === 2) requests.push('warm-720');
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'VideoDecoder', { configurable: true, value: undefined });
    // Force WebKit through the application-owned MSE path for this fixture too.
    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type === 'application/vnd.apple.mpegurl' ? '' : canPlayType.call(this, type);
    };
    HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
      return { totalVideoFrames: Math.floor(this.currentTime * 24), droppedVideoFrames: 0 } as VideoPlaybackQuality;
    };
  });
  try {
    await write(faults, { adaptiveRungFacts: true });
    for (const measured of [false, true]) {
      await page.evaluate(({ key, measured }) => {
        if (measured) localStorage.setItem(key, JSON.stringify({ bps: 1_300_000, at: Date.now() }));
        else localStorage.removeItem(key);
      }, { key: deliveryKey, measured });
      starts.length = 0;
      requests.length = 0;
      await app.open('/vela/watch/title-1-2?positionSeconds=0');
      const video = page.getByTestId('watch-stage').locator('video');
      await expect.poll(() => video.evaluate((value: HTMLVideoElement) => value.currentTime > 1),
        { timeout: 45_000 }).toBe(true);
      if (measured) {
        expect(starts[0]).toMatchObject({ estimateSource: 'history', sustainableBitrateKbps: 845 });
        expect(requests[0]).toBe('360');
      } else {
        expect(starts).toEqual([undefined]);
        expect(requests[0]).toBe('540');
      }
      expect(requests).not.toContain('720');
      expect(requests).not.toContain('warm-720');
      await app.open('/vela/');
    }
  } finally {
    await app.open('/vela/');
    await write(faults, { adaptiveRungFacts: saved.adaptiveRungFacts });
    await write(watch, savedWatch, 'PUT');
  }
});

test('MSE starts on the server rendition when a fixed path lists multiple offers', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  test.skip(!await browser.evaluate(() => 'MediaSource' in window || 'ManagedMediaSource' in window),
    'Requires a browser with a Media Source implementation');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const faults = origin + '/__admin/faults';
  const watch = origin + '/__admin/download-watch/title-1-2';
  const saved = await (await fetch(faults)).json() as { serverOwnedRungStart: boolean };
  const savedWatch = await (await fetch(watch)).json();
  const requested: number[] = [];
  page.on('request', request => {
    const height = /\/v(360|540|720)\/seg-\d+\.m4s$/.exec(new URL(request.url()).pathname)?.[1];
    if (height) requested.push(Number(height));
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'VideoDecoder', { configurable: true, value: undefined });
    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type === 'application/vnd.apple.mpegurl' ? '' : canPlayType.call(this, type);
    };
  });
  const setFault = (serverOwnedRungStart: boolean) => fetch(faults, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverOwnedRungStart }),
  });
  try {
    expect((await setFault(true)).status).toBe(200);
    await app.open('/vela/watch/title-1-2?positionSeconds=0');
    const video = page.getByTestId('watch-stage').locator('video');
    await expect.poll(() => video.evaluate((value: HTMLVideoElement) => ({
      height: value.videoHeight, playing: value.currentTime > 0,
    })), { timeout: 45_000 }).toEqual({ height: 720, playing: true });
    expect([...new Set(requested)]).toEqual([720]);
  } finally {
    await app.open('/vela/');
    expect((await setFault(saved.serverOwnedRungStart)).status).toBe(200);
    expect((await fetch(watch, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(savedWatch),
    })).status).toBe(200);
  }
});

test('cold Auto plays the original file without an opening hint', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const watch = origin + '/__admin/download-watch/title-1-2';
  const savedWatch = await (await fetch(watch)).json();
  const media: string[] = [];
  const starts: Record<string, unknown>[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.endsWith('/playback')) starts.push(request.postDataJSON());
    if (path.startsWith('/sessions/media/')) media.push(path);
  });
  try {
    await app.open('/vela/watch/title-1-2?positionSeconds=0');
    const video = page.getByTestId('watch-stage').locator('video');
    await expect.poll(() => video.evaluate((value: HTMLVideoElement) => value.currentTime > 1),
      { timeout: 45_000 }).toBe(true);
    // A loaded runner can stall a decoder, and Vela then restarts with what it measured. Only the
    // first start is cold.
    const [request, ...later] = starts;
    expect(request).toHaveProperty('titleId', 'title-1-2');
    expect(later.every(start => String(start.idempotencyKey).startsWith('recover-'))).toBe(true);
    expect(request).not.toHaveProperty('abr');
    expect(request).toHaveProperty('directStallRecovery', true);
    expect(request).not.toHaveProperty('client.measuresDirectDelivery');
    expect(media.some(path => path.endsWith('/direct.mp4'))).toBe(true);
  } finally {
    await app.open('/vela/');
    expect((await fetch(watch, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(savedWatch),
    })).status).toBe(200);
  }
});
