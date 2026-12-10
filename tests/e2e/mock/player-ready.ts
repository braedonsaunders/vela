import { expect, type Screen } from 'e2e';
import type { Browser } from '@e2e-dev/web';

export function videoState(browser: Browser) {
  return browser.evaluate(() => {
    // A nested watch leaves the underlying stage mounted without a player.
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const video = element.shadowRoot?.querySelector('video');
      if (video) return {
        hasFrame: video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        paused: video.paused,
        muted: video.muted,
        volume: video.volume,
        seeking: video.seeking,
        position: video.currentTime,
        height: video.videoHeight,
      };
    }
    return { hasFrame: false, paused: true, muted: null, volume: null, seeking: false, position: 0, height: 0 };
  });
}

export async function waitForVideoReady(browser: Browser, screen: Screen) {
  await expect.poll(async () => (await videoState(browser)).hasFrame, { timeout: 45_000 }).toBe(true);
  await expect(screen.getByTestId('player-scrub')).toBeEnabled({ timeout: 30_000 });
  await expect(screen.getByRole('progressbar', 'Preparing your screening')).toBeHidden({ timeout: 30_000 });
}

export async function waitForVideoPlayback(browser: Browser, screen: Screen, height?: number) {
  await waitForVideoReady(browser, screen);
  // The spinner changes labels while buffering. Wait until the player has settled
  // before deciding whether WebKit needs a user gesture to start playback.
  await expect(screen.getByTestId('player-status')).toBeHidden();
  const start = await videoState(browser);
  const toggle = screen.getByTestId('player-toggle');
  if (start.paused) {
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect(toggle).toBeEnabled();
    await toggle.press('Enter');
  }
  await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 30_000 });
  await expect.poll(async () => {
    const video = await videoState(browser);
    return !video.paused && !video.seeking && video.position > start.position;
  }).toBe(true);
  if (height !== undefined) expect((await videoState(browser)).height).toBe(height);
}
