import { openPlayerPreferences } from './settings-controls';
import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

describe('Quality-cap deterministic release gate', () => {
  test('a widescreen 720p film starts within the Wi-Fi cap', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const wifiCap = () => browser.evaluate(() => {
      const key = 'vela.pref.player-settings.' + JSON.stringify(['ether', 'viewer-demo']);
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      return saved?.streaming?.wifi;
    });
    // Exercise the WebKit resume path independently of the film suite's saved position.
    await app.open('/vela/watch/title-1-1?positionSeconds=99');
    await expect(screen.getByTestId('player-close')).toBeVisible({ timeout: 45_000 });
    await waitForVideoPlayback(browser, screen);
    await openPlayerPreferences(screen);
    const wifi = screen.getByRole('radiogroup', 'On Wi-Fi');
    await expect(wifi).toBeVisible();
    const capped = wifi.getByRole('radio', '720p');
    const original = wifi.getByRole('radio', 'Original');
    await expect(capped).toHaveCount(1);
    await expect(original).toHaveCount(1);
    await capped.press('Enter');
    await expect(capped).toHaveAttribute('aria-checked', 'true');
    await expect(original).toHaveAttribute('aria-checked', 'false');
    await expect.poll(wifiCap).toBe('720p');
    await screen.getByTestId('player-more-button').tap();
    await screen.getByTestId('player-close').tap();

    expect(await browser.evaluate(async () => (await fetch('/__e2e/last-playback', { method: 'DELETE' })).status)).toBe(204);
    await app.open('/vela/watch/title-4-2?positionSeconds=0');
    await expect(screen.getByTestId('player-close')).toBeVisible({ timeout: 45_000 });
    const body = await browser.evaluate(async () => {
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        const response = await fetch('/__e2e/last-playback');
        if (response.ok) return response.json() as Promise<{
          titleId?: string;
          positionSeconds?: number;
          client?: { maxWidth?: number; maxHeight?: number; maxBitrate?: number };
        }>;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('playback request was not captured within 45 seconds');
    });
    expect(body).toMatchObject({
      titleId: 'title-4-2',
      positionSeconds: 0,
      client: { maxWidth: 1280, maxHeight: 720, maxBitrate: 4_000_000 },
    });

    await waitForVideoPlayback(browser, screen, 720);
    await expect(screen.getByTestId('player-quality')).toHaveCount(0);
    await expect(screen.getByTestId('player-output-fact')).toHaveText('720p');
    await openPlayerPreferences(screen);
    await expect(capped).toHaveAttribute('aria-checked', 'true');
    await original.press('Enter');
    await expect(original).toHaveAttribute('aria-checked', 'true');
    await expect(capped).toHaveAttribute('aria-checked', 'false');
    await expect.poll(wifiCap).toBe('original');
    await screen.getByTestId('player-close').tap();
  });
});
