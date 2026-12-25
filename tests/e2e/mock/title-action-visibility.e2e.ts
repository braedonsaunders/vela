import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('title actions stay inside the modal when its viewport gets shorter', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const tallTitleHeader = (enabled: boolean) => browser.evaluate(async value => (await fetch('/__admin/faults', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tallTitleHeader: value }),
  })).status, enabled);
  expect(await tallTitleHeader(true)).toBe(200);

  try {
    await app.open('/vela/title/show-meridian');
    await expect(screen.getByTestId('detail-summary-more')).toBeVisible();
    const actionIds = [
      'detail-play', 'detail-trailer', 'detail-watch-played', 'detail-watch-favourite',
      'detail-watch-watchlist', 'detail-not-interested', 'detail-thumbs-up', 'detail-add-playlist',
    ];
    for (const id of actionIds) await expect(screen.getByTestId(id)).toBeVisible();

    const viewports = [
      { width: 1440, height: 900 },
      { width: 810, height: 600 },
      { width: 1024, height: 640 },
      { width: 1280, height: 720 },
      { width: 1024, height: 560 },
      { width: 760, height: 360 },
      { width: 390, height: 600 },
      { width: 1440, height: 900 },
    ];
    for (const viewport of viewports) {
      await browser.setViewport(viewport);
      const hiddenActions = () => page.getByTestId('detail-frame').evaluate((frame, { ids, viewport }) => {
        const scroll = frame.querySelector('[id="title-scroll-show-meridian"]');
        if (innerWidth !== viewport.width || innerHeight !== viewport.height || !scroll || scroll.scrollTop > 1) {
          return ['The title is not at the top of the expected viewport'];
        }
        const bounds = scroll.getBoundingClientRect();
        const clip = frame.getBoundingClientRect();
        const bottom = Math.min(bounds.bottom, clip.bottom, innerHeight);
        return ids.filter(id => {
          const action = frame.querySelector('[data-testid="' + id + '"]')?.getBoundingClientRect();
          if (id === 'detail-play' && action && action.bottom > clip.bottom) return true;
          return !action?.height || action.top < Math.max(bounds.top, 0) - 1
            || action.bottom > bottom + 1
            || action.left < Math.max(bounds.left, 0) - 1
            || action.right > Math.min(bounds.right, innerWidth) + 1;
        });
      }, { ids: actionIds, viewport });
      await expect.poll(hiddenActions, { timeout: 45_000, message: `Action clipping at ${viewport.width}×${viewport.height}` }).toEqual([]);
      if (viewport.width === 810 || viewport.height === 360) await app.screenshot(`title-actions-${viewport.width}x${viewport.height}`);
    }
  } finally {
    expect(await tallTitleHeader(false)).toBe(200);
  }
});
