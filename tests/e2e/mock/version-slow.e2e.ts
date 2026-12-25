import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

// Ether issue #2009: on a source too slow for a picture within 20 seconds, Vela went back to the release that
// ran before, so a viewer could not leave the one that kept stalling.
test('a picked version stays picked while a slow source takes more than 20 seconds to show it', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const title = 'title-1-1';
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const watch = origin + '/__admin/download-watch/' + title;
  const savedWatch = await (await fetch(watch)).text();
  /** How long the source takes to its first byte, for every request from now on. */
  const delay = (stallMs: number) => fetch(origin + '/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stallMs }),
  });
  try {
    expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'null' })).status).toBe(200);
    await app.open('/vela/title/' + title);
    await screen.getByTestId('detail-play').tap();
    await waitForVideoPlayback(browser, screen);
    const starts: (string | undefined)[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/vela/v0/playback') starts.push(request.postDataJSON().versionId);
    });
    expect((await delay(30_000)).status).toBe(200);
    await browser.mouse.move(720, 440);
    await screen.getByTestId('player-quality-button').tap();
    const taken = page.waitForResponse(response => response.request().method() === 'POST'
      && response.url().endsWith('/commands') && response.request().postDataJSON().kind === 'version');
    await screen.getByRole('radio', /1080p WEB-DL/).tap();
    const answer = await taken;
    expect(answer.status()).toBe(200);
    const picked: string = answer.request().postDataJSON().versionId;

    // Past the point where Vela used to give up on it, and until its picture is there.
    await new Promise(resolve => setTimeout(resolve, 24_000));
    expect(starts.filter(version => version !== picked)).toEqual([]);
    expect((await delay(0)).status).toBe(200);
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(720, 440);
    // The menu the pick was made in stays open.
    if (!await screen.getByTestId('player-menu').isVisible()) await screen.getByTestId('player-quality-button').tap();
    await expect(screen.getByRole('radio', /1080p WEB-DL.*Playing now/)).toBeVisible();
    // Opening it again is fine; opening another release is not.
    expect(starts.filter(version => version !== picked)).toEqual([]);
    await app.screenshot('slow-version-stays-picked');
  } finally {
    await app.open('/vela/');
    expect((await delay(0)).status).toBe(200);
    expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: savedWatch })).status).toBe(200);
  }
});
