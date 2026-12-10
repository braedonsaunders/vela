import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('windowed subtitles follow HLS seeks and can be retried after a failed window', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const title = 'title-1-1';
  let sessionId: string;
  page.on('response', async response => {
    if (response.ok() && response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/playback')) {
      sessionId = (await response.json()).sessionId;
    }
  });
  const watch = '/__admin/download-watch/' + title;
  const sidecar = '/__admin/sidecar';
  const faults = '/__admin/faults';
  const read = async (path: string) => {
    const response = await fetch(origin + path);
    expect(response.status).toBe(200);
    return response.json();
  };
  const write = async (path: string, value: unknown, method = 'POST') => {
    const response = await fetch(origin + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    expect(response.status).toBe(200);
  };
  const serverTrack = async () => (await read('/__admin/sessions/' + sessionId + '/subtitle-selection')).trackId;
  const savedWatch = await read(watch);
  const savedSidecar = await read(sidecar);
  const { subtitleWindowFailures } = await read(faults);
  const captionIsDrawn = () => browser.evaluate(() => {
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const canvas = element.shadowRoot?.querySelector<HTMLCanvasElement>('[data-vela-subtitle]');
      const pixels = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (pixels?.some((value, index) => index % 4 === 3 && value > 0)) return true;
    }
    return false;
  });
  const scrub = screen.getByTestId('player-scrub');
  const seek = async (position: number) => {
    const max = Number(await scrub.getAttribute('aria-valuemax'));
    const box = await page.getByTestId('player-scrub').boundingBox();
    if (!box || !max) throw new Error('Playback scrubber is unavailable');
    await page.mouse.click(box.x + box.width * position / max, box.y + box.height / 2);
    await expect(screen.getByTestId('player-status')).toBeHidden();
    await expect.poll(async () => Math.abs(Number(await scrub.getAttribute('aria-valuenow')) - position)).toBeLessThan(2);
  };

  try {
    await write(sidecar, { enabled: true, selected: true, pathId: 'remux', windowed: true });
    await app.open('/vela/watch/' + title + '?positionSeconds=91');
    await waitForVideoPlayback(browser, screen);
    await screen.getByTestId('player-toggle').press('Enter');
    await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');
    await expect.poll(captionIsDrawn).toBe(true);
    await seek(196);
    await expect.poll(captionIsDrawn).toBe(true);
    await seek(91);
    await expect.poll(captionIsDrawn).toBe(true);

    const captions = screen.getByTestId('player-cc-button');
    const choice = screen.getByRole('radio', 'sidecar, English · WebVTT', { exact: true });
    const off = screen.getByTestId('player-cc-off');
    const unavailable = screen.getByText('Subtitle document HTTP 503', { exact: true });
    const failWindow = async (position: number) => {
      await write(faults, { subtitleWindowFailures: 100 });
      await seek(position);
      await captions.press('Enter');
      await expect(unavailable).toBeVisible({ timeout: 20_000 });
      await expect(choice).toHaveAttribute('aria-busy', 'false');
      await expect(choice).toHaveAttribute('aria-checked', 'true');
      await expect(off).toHaveAttribute('aria-checked', 'false');
      expect(await captionIsDrawn()).toBe(false);
      expect((await read(faults)).subtitleWindowFailures).toBe(96);
      expect(await serverTrack()).toBe('sub-en');
    };

    await failWindow(63.5);
    await app.screenshot('subtitle-window-failed');
    await write(faults, { subtitleWindowFailures: 0 });
    await choice.press('Enter');
    await expect.poll(captionIsDrawn).toBe(true);
    await expect(unavailable).toBeHidden();
    await app.screenshot('subtitle-window-retried');

    // A healthy re-pick leaves the installed canvas on the surface.
    const overlay = page.locator('[data-vela-subtitle]');
    const canvas = await overlay.elementHandle();
    try {
      await choice.press('Enter');
      expect(await canvas!.evaluate(element => element.isConnected)).toBe(true);
    } finally {
      await canvas?.dispose();
    }

    await captions.press('Enter');
    await failWindow(91);
    await write(faults, { subtitleWindowFailures: 0 });
    await expect.poll(captionIsDrawn, { timeout: 40_000 }).toBe(true);
    await expect(unavailable).toBeHidden();
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    expect(await serverTrack()).toBe('sub-en');
    await app.screenshot('subtitle-window-auto-recovered');

    await captions.press('Enter');
    await failWindow(63.5);
    await off.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    await expect(unavailable).toBeHidden();
    await expect.poll(serverTrack).toBe(null);
    await write(faults, { subtitleWindowFailures: 0 });
    await captions.press('Enter');
    await seek(196);
    await captions.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    expect(await captionIsDrawn()).toBe(false);
    expect(await serverTrack()).toBe(null);
    await app.screenshot('subtitle-window-off');
  } finally {
    await app.open('/vela/');
    await write(faults, { subtitleWindowFailures });
    await write(sidecar, savedSidecar);
    await write(watch, savedWatch, 'PUT');
  }
});
