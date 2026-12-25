import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

for (const marked of [false, true]) {
  test(`Portrait Home plays ${marked ? 'a marked' : 'an unmarked'} trailer edge to edge`, async ({ app, browser, screen }) => {
    await browser.setViewport({ width: 1280, height: 800 });
    await app.open('/vela/');
    const markPicture = (enabled: boolean) => browser.evaluate(async value => (await fetch('/__admin/faults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markHomeTrailerPicture: value }),
    })).status, enabled);
    expect(await markPicture(marked)).toBe(200);

    try {
      await signInMockViewer(app, screen);
      await browser.setViewport({ width: 820, height: 1180 });
      const page = runningBrowserPage(await browser.evaluate(() => location.origin));
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.reload();
      const geometry = () => browser.evaluate(hasPicture => {
        const stage = document.querySelector('[data-testid="hero-artwork"]');
        const video = stage?.querySelector('video');
        if (!stage || !video || video.paused || video.readyState < 2 || !video.videoWidth) return null;
        for (let element = video.parentElement; element && element !== stage; element = element.parentElement) {
          if (Number(getComputedStyle(element).opacity) < 0.99) return null;
        }

        const box = stage.getBoundingClientRect();
        const frame = video.getBoundingClientRect();
        const picture = hasPicture
          ? { x: 0.025, y: 0.125, width: 0.9, height: 0.75 }
          : { x: 0, y: 0, width: 1, height: 1 };
        const x = frame.left + frame.width * picture.x;
        const y = frame.top + frame.height * picture.y;
        const width = frame.width * picture.width;
        const height = frame.height * picture.height;
        return {
          muted: video.muted,
          fit: getComputedStyle(video).objectFit,
          covers: x <= box.left + 1 && x + width >= box.right - 1 && y <= box.top + 1 && y + height >= box.bottom - 1,
          centered: Math.abs(x + width / 2 - (box.left + box.width / 2)) <= 1
            && Math.abs(y + height / 2 - (box.top + box.height / 2)) <= 1,
          fillsViewport: Math.abs(box.left) <= 1 && Math.abs(box.top) <= 1 && Math.abs(box.right - innerWidth) <= 1,
          croppedFrame: frame.height > box.height + 1,
        };
      }, marked);
      await expect.poll(geometry, { timeout: 45_000 }).toEqual({
        muted: true, fit: 'cover', covers: true, centered: true, fillsViewport: true, croppedFrame: marked,
      });
      await app.screenshot(marked ? 'portrait-marked-hero-trailer' : 'portrait-unmarked-hero-trailer');
    } finally {
      expect(await markPicture(false)).toBe(200);
    }
  });
}
