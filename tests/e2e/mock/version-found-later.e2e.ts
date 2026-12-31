import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('Versions joins an open title once the server has found them, and moves nothing', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const faults = (versionReadsBeforeFound: number) => fetch(origin + '/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versionReadsBeforeFound }),
  });
  try {
    expect((await faults(2)).status).toBe(200);
    await app.open('/vela/title/title-1-1');
    const play = screen.getByTestId('detail-play');
    await expect(play).toBeVisible();
    await play.focus();
    const before = await page.getByTestId('detail-play').boundingBox();
    await expect(screen.getByTestId('detail-versions')).toBeHidden();
    await expect(screen.getByTestId('detail-versions')).toBeVisible({ timeout: 20_000 });
    expect(await page.getByTestId('detail-play').boundingBox()).toEqual(before);
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('detail-play');
    await app.screenshot('versions-found-later');
    await screen.getByTestId('detail-versions').tap();
    await expect(screen.getByRole('radio', /1080p WEB-DL/)).toBeVisible();
  } finally {
    await faults(0);
  }
});
