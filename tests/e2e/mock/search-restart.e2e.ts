import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { videoState, waitForVideoReady } from './player-ready';
import { signInMockViewer } from './sign-in';

test('Late Night restarts the same episode from Search and Continue Watching', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await browser.setViewport({ width: 1440, height: 900 });
  await waitForLaunchDismissal(screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const episode = 'episode-1-2';
  const watch = new URL(`/__admin/download-watch/${episode}`, page.url()).href;
  const original = await (await page.request.get(watch)).json();
  const expectResume = async (title: string) => {
    const detail = page.locator(`[id="title-scroll-${title}"]`);
    const restart = detail.getByRole('link', { name: 'Restart', exact: true });
    await expect.poll(() => detail.getByTestId('detail-play').getAttribute('aria-label')).toBe('Resume S1 · E2');
    await expect.poll(() => restart.isVisible()).toBe(true);
    await expect.poll(() => restart.getAttribute('href')).toBe(`/vela/watch/${episode}?positionSeconds=0`);
    return restart;
  };

  try {
    expect((await page.request.put(watch, { data: { ...original, played: false, positionSeconds: 68 } })).status()).toBe(200);
    await screen.getByTestId('profile-menu').press('Enter');
    await screen.getByTestId('skin-picker').press('Enter');
    await screen.getByRole('button', 'Late Night', { exact: true }).press('Enter');
    await app.open('/vela/');
    const continuing = page.getByRole('heading', { name: 'Continue Watching', exact: true })
      .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]').getByTestId(`title-${episode}`);
    await continuing.click();
    await expectResume(episode);
    await app.screenshot('continue-watching-episode-resume-and-restart');
    await page.keyboard.press('Escape');

    await screen.getByRole('link', 'Search', { exact: true }).tap();
    await screen.getByRole('textbox', 'Search your library', { exact: true }).fill('Meridian Station');
    await screen.getByTestId('title-show-meridian').tap();
    await expectResume('show-meridian');
    await app.screenshot('search-show-resume-and-restart');

    await screen.getByTestId('season-season-meridian-1').tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/season-meridian-1');
    await screen.getByTestId(`episode-${episode}`).tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/vela/title/${episode}`);
    const restart = await expectResume(episode);
    await app.screenshot('search-episode-resume-and-restart');

    const start = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/vela/v0/playback');
    const restartedAt = Date.now();
    await restart.click();
    expect((await start).postDataJSON()).toMatchObject({ titleId: episode, positionSeconds: 0 });
    await waitForVideoReady(browser, screen);
    expect((await videoState(browser)).position).toBeLessThan(5 + (Date.now() - restartedAt) / 1000);
    await app.screenshot('search-restarted-at-beginning');
  } finally {
    await app.open('/vela/');
    expect((await page.request.put(watch, { data: original })).status()).toBe(200);
  }
});
