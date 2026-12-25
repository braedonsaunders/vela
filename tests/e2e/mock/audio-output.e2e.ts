import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

// Surround converted for stereo speakers can lose its center channel, so the server must know the output.
test('a browser without original playback still declares its audio output', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const watch = origin + '/__admin/download-watch/title-1-2';
  const savedWatch = await (await fetch(watch)).json();
  type Declared = { originalPlayback?: unknown; audioOutput?: { maxChannels?: number } };
  const starts: Declared[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/vela/v0/playback') {
      starts.push((request.postDataJSON() as { client: Declared }).client);
    }
  });
  await page.addInitScript(() => {
    // Original playback needs WebCodecs video, so this browser has none.
    Object.defineProperty(window, 'VideoDecoder', { configurable: true, value: undefined });
    Object.defineProperty(AudioDestinationNode.prototype, 'maxChannelCount', {
      configurable: true, get: () => Number(sessionStorage.getItem('e2e.channels')),
    });
  });
  try {
    for (const channels of [2, 6]) {
      await page.evaluate(value => sessionStorage.setItem('e2e.channels', String(value)), channels);
      starts.length = 0;
      await app.open('/vela/watch/title-1-2?positionSeconds=0');
      await expect.poll(() => starts.length, { timeout: 45_000 }).toBeGreaterThan(0);
      expect(starts[0]!.originalPlayback).toBeUndefined();
      expect(starts[0]!.audioOutput?.maxChannels).toBe(channels);
      await app.open('/vela/');
    }
  } finally {
    await app.open('/vela/');
    expect((await fetch(watch, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(savedWatch),
    })).status).toBe(200);
  }
});
