import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { recoveryStart, videoState } from './player-ready';
import { tuneGuideIn } from './guide-preview';
import { signInMockViewer } from './sign-in';

async function radioFixture(app: App, browser: Browser, screen: Screen) {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  const admin = (path: string, body: Record<string, string | boolean | number>) =>
    browser.evaluate(async ({ path, body }) => (await fetch('/__admin/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).status, { path, body });
  expect(await admin('faults', { audioOnlyChannel: true })).toBe(200);
  return { page, admin };
}

test('audio-only Live TV plays without a video frame and classifies a later server stop as interrupted', async ({ app, browser, screen }) => {
  const { page, admin } = await radioFixture(app, browser, screen);
  const playback = '**/vela/v0/playback';
  let media: string | undefined;
  const capturePlan: Parameters<typeof page.route>[1] = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    // Read the actual server reply before the browser can discard its response body.
    if (response.ok() && media === undefined) media = (await response.json()).media;
    await route.fulfill({ response });
  };
  await page.route(playback, capturePlan);
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await expect.poll(() => media).toBe('audio');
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
    await page.unroute(playback, capturePlan);
    await app.open('/vela/');
    await admin('faults', { audioOnlyChannel: false });
  }
});

test('radio plays in the muted guide preview and reuses its session in Watch live', async ({ app, browser, screen }) => {
  const { page, admin } = await radioFixture(app, browser, screen);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const starts: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/v0/playback')) return;
    const body = request.postDataJSON();
    if (typeof body?.channelId === 'string' && !recoveryStart(body)) starts.push(body.channelId);
  });
  try {
    expect(await admin('faults', { guideMidnightEpochMinute: Math.floor(Date.now() / 60_000) - 30 })).toBe(200);
    await page.getByRole('link', { name: 'Live TV', exact: true }).click();
    await tuneGuideIn(page);
    await expect(screen.getByTestId('live-preview-playing')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByRole('button', 'Unmute preview')).toBeVisible();
    await app.screenshot('radio-guide-playing');
    await screen.getByTestId('guide-tile').tap();
    await expect(screen.getByTestId('watch-stage')).toBeVisible();
    await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Pause');
    expect(starts).toEqual(['channel-1']);
  } finally {
    try { await app.open('/vela/'); }
    finally { expect(await admin('faults', { audioOnlyChannel: false, guideMidnightEpochMinute: 0 })).toBe(200); }
  }
});
