import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { expectSeatedInRow, restingGap } from './expanded-card';
import { signInMockViewer } from './sign-in';

test('Ribbon keeps the billboard actions reachable when a phone rotates', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await screen.getByTestId('profile-menu').tap();
  await screen.getByTestId('skin-picker').tap();
  await screen.getByRole('button', 'Ribbon').tap();
  await expect(screen.getByTestId('ribbon-billboard')).toBeVisible();
  for (const [width, height] of [[390, 844], [844, 390], [768, 1024], [1920, 1080]] as const) {
    await browser.setViewport({ width, height });
    await expect.poll(() => browser.evaluate(() => {
      const action = document.querySelector('[data-testid="hero-info"]')?.getBoundingClientRect();
      const header = document.querySelector('[role="navigation"]')?.getBoundingClientRect();
      return !!action && !!header && action.top >= header.bottom && action.right <= innerWidth && action.bottom <= innerHeight;
    })).toBe(true);
    await expect(screen.getByTestId('ribbon-rail')).toHaveCount(0);
  }
  await screen.getByTestId('hero-info').tap();
  await expect(screen.getByTestId('detail-play')).toBeVisible();
});

test('Ribbon TV navigation expands for nested links and collapses on return to the billboard', async ({ app, browser, screen }) => {
  await app.open('/vela/?skin=ribbon');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    Object.assign(window, { __VELA_WEB_APP_HOST__: {
      name: 'LG webOS TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
      externalAuthPopup: false, nativeVideoCodecs: ['hevc'], exit() {},
    } });
  });
  await page.reload();
  await screen.getByTestId('connect-address-open').tap();
  await screen.getByRole('textbox', 'Server address').fill(origin);
  await screen.getByTestId('connect-continue').tap();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByTestId('profile-menu')).toBeVisible({ timeout: 45_000 });
  if (!await page.getByTestId('ribbon-rail').count()) {
    await screen.getByTestId('profile-menu').press('Enter');
    await screen.getByTestId('skin-picker').press('Enter');
    await screen.getByRole('button', 'Ribbon').press('Enter');
  }
  await expect(screen.getByTestId('ribbon-rail')).toBeVisible();
  const width = () => page.getByTestId('ribbon-rail').evaluate(el => el.getBoundingClientRect().width);
  const hero = page.getByTestId('hero-primary');
  await hero.focus();
  await expect.poll(width).toBe(68);
  await page.getByTestId('nav-Home').focus();
  await expect.poll(width).toBe(254);
  await page.getByRole('link', { name: 'Movies', exact: true }).focus();
  await expect.poll(width).toBe(254);
  await hero.focus();
  await expect.poll(width).toBe(68);
});

test('Ribbon widens a poster for a muted trailer and restores it on exit', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await screen.getByTestId('profile-menu').tap();
  await screen.getByTestId('skin-picker').tap();
  await screen.getByRole('button', 'Ribbon').tap();
  await expect(screen.getByTestId('ribbon-billboard')).toBeVisible();
  const row = page.locator('[data-vela-row^="row-1~"]');
  const card = row.getByTestId('title-title-1-3');
  await expect.poll(async () => {
    if (await card.count() === 1) return true;
    await browser.mouse.move(700, 720);
    await browser.mouse.wheel(0, 380);
    return false;
  }).toBe(true);
  await card.scrollIntoViewIfNeeded();
  const width = () => card.evaluate(el => el.parentElement!.offsetWidth);
  const before = await width();
  const gap = await restingGap(row.getByTestId('title-title-1-2'), card);
  await card.hover();
  await expect.poll(async () => (await width()) > 2 * before, { timeout: 45_000 }).toBe(true);
  expect(await card.evaluate(el => el.parentElement!.querySelector('video')?.muted)).toBe(true);
  await expectSeatedInRow(card, row.getByTestId('title-title-1-2'), row.getByTestId('title-title-1-4'), gap);
  await browser.mouse.move(5, 5);
  await expect.poll(width).toBe(before);
});
