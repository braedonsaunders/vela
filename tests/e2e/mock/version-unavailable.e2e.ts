import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const cases = [
  { mode: 1, name: 'a missing replacement leaves an advancing release playing and clears its notice' },
  { mode: 2, name: 'a missing replacement and rollback offer another version and Back' },
  { mode: 3, name: 'a rollback that never starts returns control to the viewer' },
];

for (const { mode, name } of cases) {
  test(name, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const origin = new URL(await browser.url()).origin;
    const page = runningBrowserPage(origin);
    const watch = origin + '/__admin/download-watch/' + title;
    const savedWatch = await (await fetch(watch)).text();
    const faults = (versionSwitchUnavailableOnce: number) => fetch(origin + '/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionSwitchUnavailableOnce, versionRestartUnavailableOnce: false, videoStartDelayOnceMs: 0 }),
    });
    const starts: string[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/vela/v0/playback') starts.push(req.url());
    });
    const startAndRefuse = async () => {
      await app.open('/vela/title/' + title);
      await screen.getByTestId('detail-play').tap();
      await waitForVideoPlayback(browser, screen);
      expect((await faults(mode)).status).toBe(200);
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      const refused = page.waitForResponse(res => res.status() === 409 && res.request().method() === 'POST'
        && res.url().endsWith('/commands') && res.request().postDataJSON().kind === 'version');
      await screen.getByRole('radio', /1080p WEB-DL/).tap();
      expect(await (await refused).json()).toMatchObject({ error: { code: 'version_unavailable' } });
    };
    const notice = screen.getByTestId('player-version-notice');
    const alternate = screen.getByRole('button', 'Try another version');
    try {
      await startAndRefuse();
      if (mode === 1) {
        await expect(notice).toHaveText(/^This version is no longer available\./);
        await app.screenshot('unavailable-version-previous-release-playing');
        const cursor = (await videoState(browser)).position;
        await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(cursor + 1);
        expect(starts).toHaveLength(1);
        await expect(notice).toBeHidden({ timeout: 10_000 });
        await expect(screen.getByTestId('player-status')).toBeHidden();
      } else {
        await expect(screen.getByRole('heading', 'Playback interrupted')).toBeVisible({ timeout: 25_000 });
        await expect(notice).toBeHidden();
        await expect(alternate).toBeEnabled();
        expect(starts).toHaveLength(2);
        await app.screenshot('unavailable-version-recovery');
        await alternate.tap();
        await screen.getByRole('radio', /1080p WEB-DL/).tap();
        await waitForVideoPlayback(browser, screen);
        expect(starts).toHaveLength(3);
        await expect(notice).toBeHidden();
        if (mode === 2) {
          await startAndRefuse();
          await expect(alternate).toBeEnabled();
          await screen.getByTestId('player-failure-close').tap();
          await expect(screen.getByTestId('detail-play')).toBeVisible();
        }
      }
    } finally {
      await app.open('/vela/');
      expect((await faults(0)).status).toBe(200);
      expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: savedWatch })).status).toBe(200);
    }
  });
}
