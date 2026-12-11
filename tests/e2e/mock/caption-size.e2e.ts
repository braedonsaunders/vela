import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('plain captions preserve the landscape font and keep portrait Fit and Fill the same size', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.hasAttribute('data-vela-subtitle')) {
        const size = Number(this.font.match(/([\d.]+)px/)?.[1]);
        const scale = this.canvas.width / this.canvas.getBoundingClientRect().width;
        this.canvas.dataset.captionFontSize = String(Math.round(size / scale * 100) / 100);
      }
      return fillText.apply(this, args);
    };
  });

  const sidecar = (settings: { enabled: boolean; selected: boolean } | null) => browser.evaluate(async settings => {
    const response = await fetch('/__admin/sidecar', settings ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
    } : undefined);
    if (!response.ok) throw new Error('Reading or updating the mock subtitle fixture failed');
    return response.json() as Promise<{ enabled: boolean; selected: boolean }>;
  }, settings);
  const watchPath = '/__admin/download-watch/title-1-1';
  const watch = await browser.evaluate(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Reading the mock watch state failed');
    return response.json();
  }, watchPath);
  const fixture = await sidecar(null);

  const size = () => page.locator('canvas[data-vela-subtitle]').getAttribute('data-caption-font-size');
  const mode = () => page.locator('video').first().evaluate(video => video.style.objectFit);
  const toggle = async () => {
    const picture = page.getByTestId('player-picture-button');
    if (!await picture.isVisible()) await page.getByTestId('player-more-button').click();
    await picture.click();
  };

  try {
    await sidecar({ enabled: true, selected: true });
    await browser.setViewport({ width: 640, height: 400 });
    await app.open('/vela/watch/title-1-1?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    await screen.getByTestId('player-toggle').press('Enter');
    // Published medium text uses 5.8% of the 360px fitted or 400px filled picture.
    await expect.poll(mode).toBe('contain');
    await expect.poll(size).toBe('20.88');
    await toggle();
    await expect.poll(mode).toBe('cover');
    await expect.poll(size).toBe('23.2');

    await browser.setViewport({ width: 390, height: 844 });
    await expect.poll(size).toBe('12.72');
    await toggle();
    await expect.poll(mode).toBe('contain');
    await expect.poll(size).toBe('12.72');
  } finally {
    await app.open('/vela/');
    await sidecar(fixture);
    const status = await browser.evaluate(async ({ path, value }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    })).status, { path: watchPath, value: watch });
    expect(status).toBe(200);
  }
});
