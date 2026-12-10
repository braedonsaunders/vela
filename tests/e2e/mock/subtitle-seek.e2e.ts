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

    await write(faults, { subtitleWindowFailures: 100 });
    await seek(63.5);
    await screen.getByTestId('player-cc-button').press('Enter');
    await expect(screen.getByText('Subtitle document HTTP 500', { exact: true })).toBeVisible();
    const choice = screen.getByRole('radio', 'sidecar, English · WebVTT', { exact: true });
    expect(await captionIsDrawn()).toBe(false);
    await app.screenshot('subtitle-window-failed');
    await expect(choice).toHaveAttribute('aria-busy', 'false');
    await expect(choice).toHaveAttribute('aria-checked', 'false');
    await write(faults, { subtitleWindowFailures: 0 });
    await choice.press('Enter');
    await expect.poll(captionIsDrawn).toBe(true);
    await app.screenshot('subtitle-window-retried');
  } finally {
    await app.open('/vela/');
    await write(faults, { subtitleWindowFailures });
    await write(sidecar, savedSidecar);
    await write(watch, savedWatch, 'PUT');
  }
});
