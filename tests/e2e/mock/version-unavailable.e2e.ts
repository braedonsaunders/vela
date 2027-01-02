import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { recoveryStart, videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const cases = [
  { mode: 1, name: 'a missing replacement leaves an advancing release playing and clears its notice' },
  { mode: 2, name: 'a missing replacement and rollback offer another version and Back' },
  { mode: 3, name: 'a slow rollback returns control and still presents its first frame' },
  { mode: 4, name: 'rollback waits through more than 20 seconds of server preparation' },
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
      body: JSON.stringify({ versionSwitchUnavailableOnce, versionRestartUnavailableOnce: false, videoStartDelayOnceMs: 0, videoStartPreparing: 0 }),
    });
    let starts = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/vela/v0/playback' && !recoveryStart(req.postDataJSON())) starts++;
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
      // Count requests from the switch. The ordinary playback stall recovery
      // can reopen the session before the viewer gets to the version picker.
      const startsBeforeSwitch = starts;
      await screen.getByRole('radio', /1080p WEB-DL/).tap();
      expect(await (await refused).json()).toMatchObject({ error: { code: 'version_unavailable' } });
      return startsBeforeSwitch;
    };
    const notice = screen.getByTestId('player-version-notice');
    const alternate = screen.getByRole('button', 'Try another version');
    try {
      // Prior playback cases may leave a resume cursor near a cold seek.
      expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'null' })).status).toBe(200);
      const startsBeforeSwitch = await startAndRefuse();
      if (mode === 1) {
        await expect(notice).toHaveText(/^This version is no longer available\./);
        await app.screenshot('unavailable-version-previous-release-playing');
        const cursor = (await videoState(browser)).position;
        await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(cursor + 1);
        expect(starts - startsBeforeSwitch).toBe(0);
        await expect(notice).toBeHidden({ timeout: 45_000 });
        await expect(screen.getByTestId('player-status')).toBeHidden();
      } else if (mode === 4) {
        await waitForVideoPlayback(browser, screen);
        expect(starts - startsBeforeSwitch).toBe(24);
      } else {
        await expect(screen.getByRole('heading', 'Playback interrupted')).toBeVisible({ timeout: 45_000 });
        await expect(notice).toBeHidden();
        await expect(alternate).toBeEnabled();
        expect(starts - startsBeforeSwitch).toBe(1);
        await app.screenshot('unavailable-version-recovery');
        if (mode === 3) {
          await waitForVideoPlayback(browser, screen);
          expect(starts - startsBeforeSwitch).toBe(1);
          return;
        }
        await alternate.tap();
        await screen.getByRole('radio', /1080p WEB-DL/).tap();
        await waitForVideoPlayback(browser, screen);
        expect(starts - startsBeforeSwitch).toBe(2);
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

test('a pinned release lost during playback restarts on Auto at the held position', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const title = 'title-1-3';
  const pinnedVersion = title + '-0000-4000-8000-000000000002';
  const startPosition = 30;
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const watch = origin + '/__admin/download-watch/' + title;
  const savedWatch = await (await fetch(watch)).text();
  const nextStart = () => page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/vela/v0/playback' && response.ok(),
  { timeout: 45_000 });
  const loseSource = async (plan: 'pinned' | 'automatic', sessionId: string) => {
    const response = await fetch(origin + '/__admin/version-source-loss', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }),
    });
    expect({ plan, status: response.status }).toEqual({ plan, status: 200 });
    return (await response.json()).positionSeconds;
  };
  const interrupted = screen.getByRole('heading', 'Playback interrupted');
  const automatic = screen.getByTestId('player-use-automatic');
  try {
    // Start the real watch route already pinned and away from either end.
    // The fault should target the pinned plan, with no setup switch or seek in flight.
    const initial = nextStart();
    await app.open(`/vela/watch/${title}?versionId=${pinnedVersion}&positionSeconds=${startPosition}`);
    const pinnedPlan = await (await initial).json();
    expect(pinnedPlan.selectedVersionId).toBe(pinnedVersion);
    await waitForVideoPlayback(browser, screen);
    // The fault uses the server cursor, which can lag behind the first rendered frame.
    await page.waitForResponse(response => {
      const request = response.request();
      return response.ok() && request.method() === 'POST'
        && new URL(response.url()).pathname === `/vela/v0/sessions/${pinnedPlan.sessionId}/observations`
        && request.postDataJSON().positionSeconds >= startPosition;
    });
    const cursor = await loseSource('pinned', pinnedPlan.sessionId);
    expect(cursor).toBeGreaterThanOrEqual(startPosition);
    await expect(interrupted).toBeVisible();
    await app.screenshot('pinned-version-recovery');
    await expect(automatic).toBeEnabled();
    const restart = nextStart();
    await automatic.tap();
    const replacement = await restart;
    const request = replacement.request().postDataJSON();
    expect(request.versionId).toBeUndefined();
    expect(request.positionSeconds).toBe(cursor);
    const automaticPlan = await replacement.json();
    expect(automaticPlan.selectedVersionId).toBe(title + '-0000-4000-8000-000000000000');
    await waitForVideoPlayback(browser, screen);
    await app.screenshot('automatic-version-resumed');
    await loseSource('automatic', automaticPlan.sessionId);
    await expect(interrupted).toBeVisible();
    await app.screenshot('already-on-auto-recovery');
    await expect(automatic).toBeHidden();
    await expect(screen.getByTestId('player-start-choose-version')).toBeEnabled();
  } finally {
    await app.open('/vela/');
    expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: savedWatch })).status).toBe(200);
  }
});
