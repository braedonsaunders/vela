import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a live channel plays on when another server\'s encoder takes it over', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const takeover = (takeoverSeconds: number) => browser.evaluate(async takeoverSeconds => {
    const response = await fetch('/__admin/live-faults', { method: 'POST', body: JSON.stringify({ takeoverSeconds }) });
    return (await response.json()).takeoverSeconds;
  }, takeoverSeconds);
  const seen: { position: number; playing: boolean; second: boolean }[] = [];
  let second = false, sessions = 0;
  page.on('request', request => {
    if (request.url().endsWith('/live/takeover/init-2.mp4') || /\/takeover\/init-2\.mp4\?/.test(request.url())) second = true;
    if (request.method() !== 'POST') return;
    if (/\/vela\/v0\/playback$/.test(request.url())) sessions++;
    if (!/\/observations$/.test(request.url())) return;
    const body = request.postDataJSON() as { positionSeconds: number; state: string };
    seen.push({ position: body.positionSeconds, playing: body.state === 'playing', second });
  });
  try {
    expect(await takeover(8)).toBe(8);
    await app.open('/vela/watch/channel-1?kind=channel');
    await expect.poll(() => seen.some(row => row.playing), { timeout: 45_000 }).toBe(true);
    await expect.poll(() => second, { timeout: 45_000 }).toBe(true);
    // Ten seconds of the second encoder's media, not only its first picture.
    await expect.poll(() => {
      const after = seen.filter(row => row.second && row.playing);
      return after.length ? after.at(-1)!.position - after[0]!.position : 0;
    }, { timeout: 45_000 }).toBeGreaterThan(10);
    expect(sessions).toBe(1);
    await app.screenshot('live-after-takeover');
  } finally {
    await takeover(0);
  }
});
