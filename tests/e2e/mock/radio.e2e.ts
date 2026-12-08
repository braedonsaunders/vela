import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState } from './player-ready';
import { signInMockViewer } from './sign-in';

async function radioFixture(app: App, browser: Browser, screen: Screen) {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const admin = (path: string, body: Record<string, string | boolean>) =>
    browser.evaluate(async ({ path, body }) => (await fetch('/__admin/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).status, { path, body });
  expect(await admin('faults', { audioOnlyChannel: true })).toBe(200);
  return { page, admin };
}

test('audio-only Live TV plays without a video frame and classifies a later server stop as interrupted', async ({ app, browser, screen }) => {
  const { page, admin } = await radioFixture(app, browser, screen);
  try {
    const start = page.waitForResponse(response => response.ok() && response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/vela/v0/playback');
    await app.open('/vela/watch/channel-1?kind=channel');
    const plan = await (await start).json();
    expect(plan.media).toBe('audio');
    await expect.poll(async () => {
      const video = await videoState(browser);
      return !video.paused && video.height === 0 && video.position > 1;
    }).toBe(true);
    await app.screenshot('radio-playing');

    // The fullscreen surface may take over after the guide tune. Stop the session whose media
    // actually advanced, which is identified by the mock's media grant path.
    const sessionId = await page.evaluate(() => {
      for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
        const video = element.shadowRoot?.querySelector('video');
        if (video?.currentSrc) return new URL(video.currentSrc).pathname.match(/\/sessions\/media\/([^/]+)/)?.[1];
      }
      return undefined;
    });
    expect(sessionId).toBeTruthy();
    expect(await admin('end-playback', { sessionId: sessionId! })).toBe(200);
    await expect(screen.getByText('Playback interrupted', { exact: true })).toBeVisible();
    await expect(screen.getByText("Playback couldn't be started.", { exact: true })).toBeHidden();
    await app.screenshot('radio-server-interrupted');
  } finally {
    await app.open('/vela/');
    await admin('faults', { audioOnlyChannel: false });
  }
});
