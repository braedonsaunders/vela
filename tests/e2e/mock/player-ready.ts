import { expect, type Screen } from 'e2e';
import type { Browser } from '@e2e-dev/web';
import type { runningBrowserPage } from '../muted-browser';

type Page = ReturnType<typeof runningBrowserPage>;

/** A restart of what is already playing, not a new tune. WebKit on Linux freezes about one file
 * in fifty at its first frame, and Vela then restarts it. */
export const recoveryStart = (body: { idempotencyKey?: unknown }) => String(body.idempotencyKey).startsWith('recover-');

export async function tabTo(page: Page, button: ReturnType<Page['locator']>) {
  for (let step = 0; step < 32; step++) {
    if (await button.evaluate(el => document.activeElement === el)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab did not reach ' + await button.getAttribute('data-testid'));
}

export function videoState(browser: Browser) {
  return browser.evaluate(() => {
    // A nested watch leaves the underlying stage mounted without a player.
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const video = element.shadowRoot?.querySelector('video');
      if (video) return {
        found: true,
        hasFrame: video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        paused: video.paused,
        muted: video.muted,
        volume: video.volume,
        seeking: video.seeking,
        position: video.currentTime,
        height: video.videoHeight,
      };
    }
    // No player: `found` keeps these defaults from reading as a paused video at zero.
    return { found: false, hasFrame: false, paused: true, muted: null, volume: null, seeking: false, position: 0, height: 0 };
  });
}

/** Where a playing film is, and when that was read: the start for `jumped`. */
export async function mark(browser: Browser) {
  const at = Date.now();
  return { position: (await videoState(browser)).position, at };
}

/** Whether the film is `seconds` away from `from`, give or take what it can have played since. */
export async function jumped(browser: Browser, from: { position: number; at: number }, seconds: number, tolerance = 1) {
  const video = await videoState(browser);
  const moved = video.position - from.position;
  return !video.seeking && moved >= seconds - tolerance && moved <= seconds + tolerance + (Date.now() - from.at) / 1000;
}

export async function waitForVideoReady(browser: Browser, screen: Screen) {
  await expect.poll(async () => (await videoState(browser)).hasFrame, { timeout: 45_000 }).toBe(true);
  await expect(screen.getByTestId('player-scrub')).toBeEnabled({ timeout: 45_000 });
  await expect(screen.getByRole('progressbar', 'Preparing your screening')).toBeHidden({ timeout: 45_000 });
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
  await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
  await expect.poll(async () => {
    const video = await videoState(browser);
    return !video.paused && !video.seeking && video.position > start.position;
  }).toBe(true);
  // A stream restarted meanwhile plays a moment before its button says so; until then a press means Play.
  await expect(toggle).toHaveAttribute('aria-label', 'Pause');
  if (height !== undefined) expect((await videoState(browser)).height).toBe(height);
}
