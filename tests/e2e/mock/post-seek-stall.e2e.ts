import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { stallAfterNextSeek } from '../../../mock-server/post-seek-stall';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('a direct-play seek that lands and then stalls reopens the same session', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const title = 'title-1-1';
  const watch = `${origin}/__admin/download-watch/${title}`;
  const sidecar = `${origin}/__admin/sidecar`;
  const savedWatch = await (await fetch(watch)).text();
  const savedSidecar = await (await fetch(sidecar)).text();
  const post = (url: string, body: string, method = 'POST') =>
    fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body });
  const starts: string[] = [];
  const reads = new Set<string>();
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.endsWith('/playback')) starts.push(path);
    const read = path.match(/\/sessions\/media\/([^/]+)\/[^/]+\/direct\.mp4$/);
    if (read) reads.add(read[1]!);
  });
  try {
    expect((await post(sidecar, JSON.stringify({ enabled: true, selected: false, pathId: 'direct' }))).status).toBe(200);
    await app.open(`/vela/watch/${title}?positionSeconds=30`);
    await waitForVideoPlayback(browser, screen);
    expect(reads.size).toBe(1);
    const before = (await videoState(browser)).position;
    await browser.evaluate(stallAfterNextSeek);
    await screen.getByTestId('player-stage-input').press('j');
    const marker = (name: string) => browser.evaluate(name => document.documentElement.dataset[name] ?? null, name);
    await expect.poll(() => marker('mockSeekStalled')).toBe('true');
    const landed = (await videoState(browser)).position;
    expect(landed).toBeLessThan(before - 5);
    await expect.poll(() => marker('mockSeekReopened'), { timeout: 45_000 }).toBe('true');
    await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(landed + 1);
    expect(starts).toHaveLength(1);
    expect(reads.size).toBe(1);
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect((await post(sidecar, savedSidecar)).status).toBe(200);
      expect((await post(watch, savedWatch, 'PUT')).status).toBe(200);
    }
  }
});
