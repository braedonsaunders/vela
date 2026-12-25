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
  let observedPosition = Number.NaN;
  page.on('response', async response => {
    const request = response.request();
    if (!response.ok() || request.method() !== 'POST') return;
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/playback')) {
      sessionId = (await response.json()).sessionId;
    }
    if (path.endsWith(`/sessions/${sessionId}/observations`)) {
      const observation = request.postDataJSON();
      if (observation?.state === 'paused') observedPosition = observation.positionSeconds;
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
  await page.addInitScript(() => {
    const text = new WeakMap<HTMLCanvasElement, string[]>();
    Object.defineProperty(window, 'velaTestCaptionText', {
      value: (canvas: HTMLCanvasElement) => (text.get(canvas) ?? []).join(' ').replace(/\s+/g, ' ').trim(),
    });
    const { clearRect, fillText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.hasAttribute('data-vela-subtitle')) text.delete(this.canvas);
      return clearRect.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth?) {
      if (this.canvas.hasAttribute('data-vela-subtitle')) {
        const words = text.get(this.canvas) ?? [];
        words.push(value);
        text.set(this.canvas, words);
      }
      return maxWidth === undefined ? fillText.call(this, value, x, y) : fillText.call(this, value, x, y, maxWidth);
    };
  });
  const captionText = () => browser.evaluate(() => {
    const read = (window as Window & { velaTestCaptionText?: (canvas: HTMLCanvasElement) => string }).velaTestCaptionText;
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const canvas = element.shadowRoot?.querySelector<HTMLCanvasElement>('[data-vela-subtitle]');
      if (canvas) return read?.(canvas) ?? '';
    }
    return '';
  });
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
    // Both buffered and server-authorized seeks must report the landed pause position.
    observedPosition = Number.NaN;
    await page.mouse.click(box.x + box.width * position / max, box.y + box.height / 2);
    await expect.poll(() => Math.abs(observedPosition - position), { timeout: 45_000 }).toBeLessThan(2);
    await expect(screen.getByTestId('player-status')).toBeHidden();
    await expect.poll(async () => Math.abs(Number(await scrub.getAttribute('aria-valuenow')) - position)).toBeLessThan(2);
  };

  const openPausedAt = async (position: number) => {
    await app.open('/vela/watch/' + title + '?positionSeconds=' + position);
    await waitForVideoPlayback(browser, screen);
    await screen.getByTestId('player-toggle').press('Enter');
    await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');
  };

  try {
    await write(sidecar, { enabled: true, selected: true, pathId: 'remux', windowed: true });
    await openPausedAt(91);
    await expect.poll(captionText).toBe('Vela subtitle across a seek.');
    await seek(196);
    await expect.poll(captionText).toBe('Vela subtitle in a later window.');
    await seek(91);
    await expect.poll(captionText).toBe('Vela subtitle across a seek.');

    const captions = screen.getByTestId('player-cc-button');
    const choice = screen.getByRole('radio', 'sidecar, English · WebVTT', { exact: true });
    const off = screen.getByTestId('player-cc-off');
    const unavailable = screen.getByText('Subtitle document HTTP 503', { exact: true });
    const failWindow = async (position: number) => {
      await write(faults, { subtitleWindowFailures: 100 });
      await seek(position);
      await captions.press('Enter');
      await expect(unavailable).toBeVisible({ timeout: 45_000 });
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
    await expect.poll(captionIsDrawn, { timeout: 45_000 }).toBe(true);
    await expect(unavailable).toBeHidden();
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    expect(await serverTrack()).toBe('sub-en');
    await app.screenshot('subtitle-window-auto-recovered');

    // A completed subtitle document survives a buffered seek. Start this fault case
    // on a fresh stream with partial subtitle coverage.
    await app.open('/vela/');
    await openPausedAt(60);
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

test('a top WebVTT cue clears the title row and returns when the controls hide', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const sidecar = '/__admin/sidecar';
  const watch = '/__admin/download-watch/title-1-1';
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
  const subtitleTop = () => browser.evaluate(() => {
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const canvas = element.shadowRoot?.querySelector<HTMLCanvasElement>('[data-vela-subtitle]');
      const pixels = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      const ink = pixels?.findIndex((value, index) => index % 4 === 3 && value > 0) ?? -1;
      if (canvas && ink >= 0) {
        const bounds = canvas.getBoundingClientRect();
        return bounds.top + Math.floor(ink / (canvas.width * 4)) * bounds.height / canvas.height;
      }
    }
    return -1;
  });
  try {
    await write(sidecar, { enabled: true, selected: true, pathId: 'remux', windowed: true });
    await app.open('/vela/watch/title-1-1?positionSeconds=89');
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(480, 350);
    const close = screen.getByTestId('player-close');
    await expect(close).toBeVisible();
    const titleBottom = await browser.evaluate(() =>
      document.querySelector('[data-testid="player-close"]')!.getBoundingClientRect().bottom);
    const scrimBottom = await browser.evaluate(() =>
      document.querySelector('[data-testid="player-top-scrim"]')!.getBoundingClientRect().bottom);
    expect(scrimBottom).toBeGreaterThan(titleBottom);
    await expect.poll(subtitleTop).toBeGreaterThanOrEqual(scrimBottom);
    await app.screenshot('top-cue-controls-shown');

    await expect.poll(async () => {
      const y = await subtitleTop();
      return y >= 0 && y < titleBottom;
    }).toBe(true);
    await app.screenshot('top-cue-controls-hidden');
  } finally {
    await app.open('/vela/');
    await write(sidecar, savedSidecar);
    await write(watch, savedWatch, 'PUT');
  }
});
