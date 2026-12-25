import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { installFarSeekHost } from '../../../mock-server/far-seek-host';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a stalled original far seek retries once and resumes through the remux in the same session', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = await browser.evaluate(() => location.origin);
  const page = runningBrowserPage(origin);
  const title = 'title-1-1';
  const watch = `${origin}/__admin/download-watch/${title}`;
  const savedWatch = await (await fetch(watch)).text();
  const post = (url: string, body: string, method = 'POST') =>
    fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body });
  const faults = `${origin}/__admin/faults`;
  const starts: string[] = [];
  const switches: { session: string; pathId: string; atSeconds: number }[] = [];
  page.on('response', async response => {
    const request = response.request();
    if (!response.ok() || request.method() !== 'POST') return;
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/playback')) starts.push((await response.json()).sessionId);
    const match = path.match(/\/sessions\/([^/]+)\/commands$/);
    if (match && request.postDataJSON().kind === 'switch') {
      const { pathId, atSeconds } = request.postDataJSON();
      switches.push({ session: match[1]!, pathId, atSeconds });
    }
  });
  try {
    expect((await post(faults, JSON.stringify({ unindexedMkv: true }))).status).toBe(200);
    await page.addInitScript(installFarSeekHost);
    await app.open(`/vela/watch/${title}?positionSeconds=10`);
    const scrubber = screen.getByTestId('player-scrub');
    await expect(scrubber).toHaveAttribute('aria-valuemax', '180');
    await expect.poll(async () => Number(await scrubber.getAttribute('aria-valuenow'))).toBeGreaterThan(10);
    const box = await page.getByTestId('player-scrub').boundingBox();
    if (!box) throw new Error('Playback scrubber has no layout');
    await browser.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
    await browser.mouse.down();
    await browser.mouse.up();
    await expect.poll(() => browser.evaluate(() => document.documentElement.dataset.originalReopens ?? null), { timeout: 45_000 }).toBe('1');
    await expect.poll(() => switches.length, { timeout: 45_000 }).toBe(1);
    expect(starts).toHaveLength(1);
    expect(switches[0]).toMatchObject({ session: starts[0], pathId: 'remux' });
    expect(switches[0]!.atSeconds).toBeGreaterThan(120);
    await expect.poll(async () => Number(await scrubber.getAttribute('aria-valuenow'))).toBeGreaterThan(switches[0]!.atSeconds + 1);
    await expect(screen.getByTestId('player-status')).toBeHidden();
    expect(await browser.evaluate(() => document.documentElement.dataset.originalReopens ?? null)).toBe('1');
  } finally {
    await app.open('/vela/');
    expect((await post(faults, JSON.stringify({ unindexedMkv: false }))).status).toBe(200);
    expect((await post(watch, savedWatch, 'PUT')).status).toBe(200);
  }
});
