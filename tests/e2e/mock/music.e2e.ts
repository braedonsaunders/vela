import { expect, type App, type Screen } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';
import type { PlayerObservation } from '@vela/protocol/types';

type AudioHandoff = {
  starts: { titleId: string; prepared: boolean; status: number; sessionId?: string }[];
  observations: Record<string, PlayerObservation['state'][]>;
};

const firstTrack = 'track-gapless-sweep-aac-1-01';
const secondTrack = 'track-gapless-sweep-aac-1-02';
const thirdTrack = 'track-gapless-sweep-aac-1-03';

const scenes = [
  'Synthwire Valley', 'Basalt Ridge', 'Mercury Tide', 'Basalt Organ',
  'Geodesic World', 'Ferrofluid', 'Solaris Relic', 'Nebula',
  'Silk', 'Hyperspace', 'Aurora', 'Watercolour',
  'Ink in Water', 'Incense', 'Falling Leaves', 'Shallows',
];

async function openGaplessAlbum(app: App, screen: Screen) {
  await app.open('/vela/library/music?m=title%3Aalbum-gapless-sweep-aac');
  await expect(screen.getByRole('heading', 'Gapless Sweep (AAC)')).toBeVisible({ timeout: 45_000 });
  await expect(screen.getByTestId('music-play')).toBeVisible();
}

async function waitForVisualizerBackground(browser: Browser) {
  // The canvas is attached after the real renderer draws its first frame.
  await expect.poll(() => browser.evaluate(() => !!document.querySelector('[data-testid="visualizer-background"] canvas')),
    { timeout: 45_000 }).toBe(true);
}

async function openVisualizer(browser: Browser, screen: Screen) {
  await expect(screen.getByTestId('now-playing')).toHaveAttribute('aria-modal', 'true');
  await waitForVisualizerBackground(browser);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  // Enter swaps out the control and starts WebGL work. Assert the new page separately
  // so the harness's automatic post-action screen capture isn't part of the key press.
  await page.getByTestId('now-playing-visualizer').focus({ timeout: 45_000 });
  await page.keyboard.press('Enter');
  await expect(screen.getByTestId('visualizer-page')).toHaveAttribute('aria-modal', 'true');
  await expect(screen.getByTestId('visualizer-page')).toBeVisible();
  await expect.poll(() => browser.evaluate(() => !!document.querySelector('[data-testid="visualizer-fullscreen"] canvas')),
    { timeout: 45_000 }).toBe(true);
}

test('the player bar stays inside the window under a long album page', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await openGaplessAlbum(app, screen);
  // Geometry, not visibility: a click would scroll a bar that was pushed below the window into view.
  await expect.poll(() => browser.evaluate(() => {
    const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
    const bar = box('listen-bar'), pane = box('music-main');
    return !!bar && !!pane && bar.height > 40 && bar.top >= 0 && Math.round(bar.bottom) <= innerHeight && Math.round(pane.bottom) <= Math.round(bar.top);
  }), { timeout: 15_000 }).toBe(true);
});

test('A pointer open leaves focus outside the music playlist drawer until Tab', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await openGaplessAlbum(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const opener = page.getByTestId('music-new-playlist');
  await opener.focus();
  await opener.click();
  await expect(screen.getByTestId('playlist-drawer')).toBeVisible();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(screen.getByTestId('music-new-playlist')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(screen.getByTestId('playlist-drawer-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(screen.getByTestId('playlist-drawer')).toBeHidden();
  await expect(screen.getByTestId('music-new-playlist')).toBeFocused();
});

test('an unavailable queued track is shown briefly and then skipped', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await openGaplessAlbum(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const paths = [firstTrack, secondTrack, thirdTrack].map(id => new URL('/__admin/download-watch/' + id, page.url()).href);
  const watchBefore = await Promise.all(paths.map(async path => (await page.request.get(path)).json()));
  const fault = (value: boolean) => page.request.post(new URL('/__admin/faults', page.url()).href, { data: { musicSecondTrackUnavailable: value } });
  try {
    expect((await fault(true)).status()).toBe(200);
    await screen.getByTestId('music-play').tap();
    await expect(screen.getByTestId('bar-title')).toHaveText('Sweep, part 1');
    await expect(screen.getByTestId('bar-toggle')).toHaveAttribute('aria-label', 'Pause');
    await screen.getByTestId('bar-expand').tap();
    await screen.getByTestId('now-playing-next').tap();
    await expect(screen.getByTestId('now-playing-title')).toHaveText('Sweep, part 2');
    await expect(screen.getByTestId('now-playing-error')).toHaveText('The server couldn’t reach this title’s source. Try again in a moment.');
    await app.screenshot('music-unavailable-track');
    await expect(screen.getByTestId('now-playing-title')).toHaveText('Sweep, part 3', { timeout: 45_000 });
    await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Pause');
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect((await fault(false)).status()).toBe(200);
      await Promise.all(paths.map(async (path, i) => {
        expect((await page.request.put(path, { data: watchBefore[i] })).status()).toBe(200);
      }));
    }
  }
});

describe('Music deterministic release gate', () => {
  test('503 preparation retry, gapless change, paused seek, queue, and visualizer scenes', async ({ app, browser, screen }) => {
    // Keep the real WebGL render targets small on the runner's software adapter.
    // Each repeat needs a valid grant for the current mock-server process.
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 960, height: 600 });
    await openGaplessAlbum(app, screen);

    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const trackPaths = [firstTrack, secondTrack, thirdTrack, 'track-gapless-sweep-aac-1-04']
      .map(id => new URL('/__admin/download-watch/' + id, page.url()).href);
    const watchBefore = await Promise.all(trackPaths.map(async path => {
      const response = await page.request.get(path);
      expect(response.status()).toBe(200);
      return response.json();
    }));
    try {
      const handoff = () => browser.evaluate(async (): Promise<AudioHandoff> => {
        const response = await fetch('/__admin/audio-handoff');
        if (!response.ok) throw new Error(`Music handoff probe: HTTP ${response.status}`);
        return response.json();
      });
      const arm = (method: 'POST' | 'DELETE') => browser.evaluate(async verb => (
        await fetch('/__admin/audio-handoff', { method: verb })
      ).status, method);

      expect(await arm('POST')).toBe(200);
      try {
        await screen.getByTestId('music-play').tap();
        await expect(screen.getByTestId('now-playing-bar')).toBeVisible({ timeout: 45_000 });
        await expect.poll(async () => (await handoff()).starts
          .filter(start => start.titleId === firstTrack && !start.prepared)
          .map(start => start.status), { timeout: 45_000 }).toEqual([503, 200]);

        // Assert the actual handoff to the preloaded session. The mock keeps
        // accepted observations even after their session has stopped.
        await expect.poll(async () => {
          const { starts, observations } = await handoff();
          const first = starts.find(start => start.titleId === firstTrack && !start.prepared && start.status === 200);
          const second = starts.find(start => start.titleId === secondTrack && start.prepared && start.status === 200);
          return {
            first: first?.sessionId && observations[first.sessionId],
            second: second?.sessionId && observations[second.sessionId],
          };
        }, { timeout: 45_000 }).toMatchObject({
          first: expect.arrayContaining(['playing', 'ended']),
          second: expect.arrayContaining(['playing']),
        });
        await expect(screen.getByTestId('bar-title')).toHaveText('Sweep, part 2');
        await screen.getByTestId('bar-toggle').tap();
        await expect(screen.getByTestId('bar-toggle')).toHaveAttribute('aria-label', 'Play');
        await screen.getByTestId('bar-expand').tap();
        await expect(screen.getByTestId('now-playing-title')).toHaveText('Sweep, part 2');
        const scrubber = page.getByTestId('now-playing-scrubber');
        const clock = (time: string) => screen.getByTestId('now-playing').getByText(time, { exact: true });
        await scrubber.press('ArrowLeft');
        await expect(clock('0:00')).toBeVisible();
        await scrubber.press('ArrowRight');
        await expect(clock('0:06')).toBeVisible();
        // Stay paused beyond the initial stall budget and check the server's start log.
        await new Promise(resolve => setTimeout(resolve, 11_000));
        expect((await handoff()).starts.filter(start => start.titleId === secondTrack && !start.prepared)).toEqual([]);
        await expect(clock('0:06')).toBeVisible();
        await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Play');
        await app.screenshot('music-paused-seek');
      } finally {
        expect(await arm('DELETE')).toBe(200);
      }
      await expect(screen.getByTestId('now-playing')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('now-playing-title')).toHaveText('Sweep, part 2');
      await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Play');

      await openVisualizer(browser, screen);
      await screen.getByTestId('visualizer-picker-toggle').tap();
      await expect(screen.getByRole('radiogroup', 'Scenes')).toBeVisible();
      await expect(screen.getByRole('radio', 'Off')).toHaveCount(1);
      for (const scene of scenes) await expect(screen.getByRole('radio', scene)).toHaveCount(1);
      await screen.getByRole('radio', 'Basalt Ridge').tap();
      await expect(screen.getByTestId('visualizer-caption')).toHaveText('Basalt Ridge');
      await expect(screen.getByTestId('visualizer-page')).toBeVisible();
      await screen.getByTestId('visualizer-close').tap();
      await screen.getByTestId('now-playing-sound').tap();
      const visualizerSwitch = screen.getByTestId('now-playing-visualizer-setting-toggle');
      await expect(visualizerSwitch).toBeChecked();
      await visualizerSwitch.tap();
      await expect(visualizerSwitch).not.toBeChecked();
      await expect(screen.getByTestId('now-playing-visualizer')).toBeHidden();
      await visualizerSwitch.tap();
      await expect(visualizerSwitch).toBeChecked();
      await expect(screen.getByTestId('now-playing-visualizer')).toBeVisible();

      expect(await browser.evaluate(() => {
        const key = Object.keys(localStorage).find(candidate => candidate.includes('visualizer.scene.'));
        if (!key) return false;
        localStorage.setItem(key, 'forest');
        return true;
      })).toBe(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(screen.getByTestId('nav-Home')).toBeVisible({ timeout: 45_000 });

      // Reload retains the library URL. Opening the same URL again races WebKit's
      // hydration navigation, so wait for the retained page instead of navigating.
      await expect(screen.getByRole('heading', 'Gapless Sweep (AAC)')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('music-play')).toBeVisible();
      await screen.getByTestId('music-play').tap();
      await expect(screen.getByTestId('now-playing-bar')).toBeVisible({ timeout: 45_000 });
      await screen.getByTestId('bar-expand').tap();
      // A drawn background proves the audio output is ready. Pause that track
      // before testing the fallback so playback cannot move during scene startup.
      await waitForVisualizerBackground(browser);
      await page.getByTestId('now-playing-toggle').and(page.getByRole('button', { name: 'Pause', exact: true }))
        .click({ timeout: 45_000 });
      await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Play');
      await openVisualizer(browser, screen);
      await expect(screen.getByTestId('visualizer-caption')).toHaveText('Synthwire Valley');
      await screen.getByTestId('visualizer-close').tap();
      await screen.getByTestId('now-playing-queue-tab').tap();
      await screen.getByTestId(`now-playing-next-${thirdTrack}`).tap();
      await expect(screen.getByTestId('now-playing-title')).toHaveText('Sweep, part 3');
      await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Pause');
      await page.getByTestId('now-playing-toggle').and(page.getByRole('button', { name: 'Pause', exact: true })).click();
      await expect(screen.getByTestId('now-playing-toggle')).toHaveAttribute('aria-label', 'Play');
      await app.screenshot('music-queue-jump');
      await screen.getByTestId('now-playing-close').tap();
    } finally {
      try {
        await app.open('/vela/');
      } finally {
        await Promise.all(trackPaths.map(async (path, index) => {
          const response = await page.request.put(path, {
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(watchBefore[index]),
          });
          expect(response.status()).toBe(200);
        }));
      }
    }
  });
});
