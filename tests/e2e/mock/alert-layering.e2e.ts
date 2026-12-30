import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const eventId = 'sports:sports:nfl-nyg-phi';

describe('Page alert layering', () => {
  for (const [layout, width, height] of [
    ['phone', 402, 874],
    ['tablet', 1024, 768],
    // At 1600px and up the web host selects the skin's TV layout.
    ['TV', 1920, 1080],
  ] as const) {
    test(`a close-game alert stays behind the profile menu on ${layout}`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await browser.setViewport({ width, height });
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const alertStream = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname.endsWith('/live/stream') && url.searchParams.get('alerts') === '1' && response.ok();
      });
      await Promise.all([alertStream, page.reload()]);
      const home = screen.getByTestId('section-home:home');
      await expect(home).toBeVisible();
      // The launch cover fades on the page clock; let it finish before the clock is held.
      await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });

      // Layering and dismissal are independent of the toast's 12-second lifetime.
      // Keep it on the same clock tick through the screenshot and both assertions.
      await page.clock.install();
      await page.clock.pauseAt(Date.now() + 1_000);
      const banner = page.getByTestId('live-alert');
      const closeGame = banner.getByText('Close game', { exact: true }).first();
      await expect.poll(async () => {
        if (await closeGame.isVisible()) return true;
        // Home can reconnect its alert stream as the plugin's topics arrive.
        const status = await browser.evaluate(async eventId => {
          const response = await fetch('/__admin/sports', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ alert: { kind: 'close', eventId } }),
          });
          return response.status;
        }, eventId);
        expect(status).toBe(200);
        return false;
      }, { interval: 1_000 }).toBe(true);

      await screen.getByTestId('profile-menu').tap();
      const viewer = page.getByTestId('profile-menu-viewer');
      await viewer.waitFor({ state: 'visible' });
      // Require real overlap and sample the topmost hit inside it. Visibility alone also passes
      // with the alert painted on top of the viewer row.
      await expect.poll(() => viewer.evaluate(row => {
        // Wait for the menu's enter animation to finish before sampling or capturing it.
        for (let node: Element | null = row; node; node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) < 1) return 'menu entering';
        }
        const alert = document.querySelector('[data-testid="live-alert"]');
        if (!alert) return 'missing alert';
        const a = alert.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        const left = Math.max(a.left, b.left);
        const right = Math.min(a.right, b.right);
        const top = Math.max(a.top, b.top);
        const bottom = Math.min(a.bottom, b.bottom);
        if (left >= right || top >= bottom) return 'no overlap';
        return row.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
          ? 'profile menu on top' : 'profile menu covered';
      })).toBe('profile menu on top');
      await page.getByTestId('profile-settings').click({ trial: true });
      await app.screenshot(`alert-behind-profile-menu-${layout}`);
      await screen.getByTestId('profile-menu-dismiss').press('Escape');
      await expect(screen.getByTestId('profile-menu-viewer')).toBeHidden();
      await expect(screen.getByTestId('live-alert')).toBeVisible();

      if (layout === 'phone') {
        await screen.getByTestId('profile-menu').tap();
        await screen.getByTestId('manage-libraries').tap();
        const manager = page.getByTestId('library-manager');
        await manager.getByRole('heading', { name: 'Manage libraries' }).waitFor({ state: 'visible' });
        const back = manager.getByRole('button', { name: 'Back', exact: true });
        await expect(screen.getByTestId('live-alert')).toBeHidden();
        await back.click({ trial: true });
        await app.screenshot('manage-libraries-with-active-score-alert');
        await back.click();
        await expect(screen.getByTestId('library-manager')).toBeHidden();
        await expect(screen.getByTestId('live-alert')).toBeVisible();
      }
    });
  }
});

test('a close-game alert is actionable above an open title', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await browser.setViewport({ width: 1024, height: 768 });
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const stream = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/live/stream') && url.searchParams.get('alerts') === '1' && response.ok();
  });
  await Promise.all([stream, page.reload()]);
  await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });

  const titleLink = page.locator('a[href*="/title/title-1-1"]').first();
  await titleLink.click();
  await expect(screen.getByTestId('detail-close')).toBeVisible();
  const alert = page.getByTestId('live-alert');
  await expect.poll(async () => {
    if (await alert.getByText('Close game', { exact: true }).first().isVisible()) return true;
    const response = await page.request.post(new URL('/__admin/sports', page.url()).href, { data: { alert: { kind: 'close', eventId } } });
    expect(response.status()).toBe(200);
    return false;
  }, { interval: 1_000 }).toBe(true);
  expect(await page.getByTestId('live-alerts').count()).toBe(1);
  // DOM visibility alone accepts a toast painted under the title's scrim.
  await alert.getByTestId('live-alert-watch').click({ trial: true });
  await app.screenshot('score-alert-over-title');
  await alert.getByTestId('live-alert-dismiss').click();
  await expect(screen.getByTestId('live-alert')).toBeHidden();
  await expect(screen.getByTestId('detail-close')).toBeVisible();
});

test('a close-game alert is actionable above the guide picture', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await browser.setViewport({ width: 402, height: 874 });
  await app.open('/vela/live?ch=channel-2');
  await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const mute = page.getByTestId('guide-preview-mute');
  const tuneIn = page.getByRole('button', { name: /^Tune in to / });
  await mute.or(tuneIn).first().waitFor({ state: 'visible' });
  // A viewer may need to opt in to preview playback with reduced motion.
  if (await tuneIn.isVisible()) await tuneIn.click();
  await mute.waitFor({ state: 'visible' });

  const alert = page.getByTestId('live-alert');
  await expect.poll(async () => {
    if (await alert.getByText('Close game', { exact: true }).first().isVisible()) return true;
    const response = await page.request.post(new URL('/__admin/sports', page.url()).href, { data: { alert: { kind: 'close', eventId } } });
    expect(response.status()).toBe(200);
    return false;
  }, { interval: 1_000 }).toBe(true);
  expect(await page.getByTestId('live-alerts').count()).toBe(1);
  // The alert must really lie over the picture for the press below to mean anything.
  const [box, picture] = [await alert.boundingBox(), await page.locator('video').first().boundingBox()];
  expect(!!box && !!picture && box.y < picture.y + picture.height && picture.y < box.y + box.height).toBe(true);
  await app.screenshot('score-alert-over-guide-picture');
  await alert.getByTestId('live-alert-watch').click({ trial: true });
  await alert.getByTestId('live-alert-dismiss').click();
  await expect(screen.getByTestId('live-alert')).toBeHidden();
  await mute.waitFor({ state: 'visible' });
});
