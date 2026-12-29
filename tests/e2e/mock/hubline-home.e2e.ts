import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { signInMockViewer } from './sign-in';

test('Hubline opens from Appearance and keeps Live TV and title details reachable', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  await signInMockViewer(app, screen);
  await screen.getByTestId('profile-menu').press('Enter');
  await screen.getByTestId('skin-picker').press('Enter');
  await screen.getByRole('button', 'Hubline').press('Enter');
  await screen.getByTestId('hero-slideshow').press('Enter');
  for (const [width, height] of [[390, 844], [844, 390], [1024, 768], [1920, 1080]] as const) {
    await browser.setViewport({ width, height });
    await expect(screen.getByTestId('hub-live')).toBeVisible();
    await expect(screen.getByTestId('hero-more').first()).toBeVisible();
    await expect(screen.getByTestId('hubline-libraries')).toBeVisible();
    await expect(screen.getByTestId('hero-restart')).toHaveAttribute('aria-label', 'Restart');
    await expect.poll(() => browser.evaluate(() => {
      const buttons = ['hero-primary', 'hero-restart', 'hero-more'].map(id =>
        document.querySelector('[data-testid="' + id + '"]'));
      const boxes = buttons.map(button => button?.getBoundingClientRect());
      return buttons.every((button, i) => button && (boxes[i]?.height ?? 0) >= 44
        && boxes[i]?.height === boxes[0]?.height && boxes[i]?.top === boxes[0]?.top);
    })).toBe(true);
  }
  await screen.getByTestId('hero-more').first().press('Enter');
  await expect(screen.getByTestId('detail-play')).toBeVisible();
  await screen.getByTestId('detail-close').press('Enter');
  // The browser finishes its step back after the press returns; a push before that would be undone.
  await expect.poll(() => browser.evaluate(() => location.pathname.includes('/title/'))).toBe(false);
  await screen.getByTestId('hub-live').press('Enter');
  await expect.poll(() => browser.evaluate(() => location.pathname)).toBe('/vela/live');
});
