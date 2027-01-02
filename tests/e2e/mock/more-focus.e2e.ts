import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('More destinations', () => {
  test('Search clears More both when entering Search and when refocusing it', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await browser.setViewport({ width: 1000, height: 800 });
    const trigger = page.getByTestId('nav-more').filter({ visible: true });
    const menu = page.locator('#vela-more-menu [data-testid^="nav-more-"]').first();
    const search = page.getByRole('button', { name: 'Search', exact: true })
      .or(page.getByRole('link', { name: 'Search', exact: true }));
    for (let press = 0; press < 2; press++) {
      await trigger.press('Enter');
      await menu.waitFor({ state: 'visible' });
      await search.click();
      await page.waitForURL('**/vela/search');
      await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('false');
      await menu.waitFor({ state: 'hidden' });
      // The URL commits before Search's opening focus runs. Wait for the editor
      // so its focus handoff cannot interrupt the next Enter on More.
      await expect(screen.getByRole('textbox', 'Search your library')).toBeFocused();
    }
    await app.screenshot('search-after-more');
  });

  test('opening More over a Listen library keeps focus through relayout and returns it on Escape', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await browser.setViewport({ width: 1000, height: 800 });
    const bootstrap = '**/vela/v0/bootstrap*';
    const releaseBootstrap = Promise.withResolvers<void>();
    const cover = page.getByTestId('vela-launch');
    await page.route(bootstrap, async route => {
      await releaseBootstrap.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await page.goto(new URL('/vela/library/audiobooks', page.url()).href, { waitUntil: 'domcontentloaded' });
      await cover.waitFor({ state: 'visible' });
      await cover.locator('..').locator(':scope > [inert]').waitFor({ state: 'attached' });
    } finally {
      releaseBootstrap.resolve();
    }
    await cover.waitFor({ state: 'detached' });
    const trigger = page.getByTestId('nav-more');
    const bar = page.getByRole('navigation').filter({ has: trigger });
    // Calendar is on the fitted bar at 1000px. Before measurement, destinations are all in More.
    await bar.getByRole('link', { name: 'Calendar', exact: true }).waitFor({ state: 'visible' });
    await trigger.press('Enter');
    const rows = page.locator('#vela-more-menu [data-testid^="nav-more-"]');
    const first = rows.first();
    await expect.poll(() => first.evaluate(row => row === document.activeElement)).toBe(true);
    // The bar fits its links in stages, so the row read first can still move there: take one that stays.
    let testId = '', href = '';
    await expect.poll(async () => {
      [testId, href] = await first.evaluate(row => [row.getAttribute('data-testid') ?? '', row.getAttribute('href') ?? '']) as [string, string];
      return href ? bar.locator(`a[href=${JSON.stringify(href)}]`).count() : -1;
    }).toBe(0);
    if (!/^nav-more-.+$/.test(testId)) throw new Error('Expected the first More row to be a destination link');
    const barLink = bar.locator(`a[href=${JSON.stringify(href)}]`);

    // A destination that now fits on the bar leaves the open menu, along with its focus target.
    await browser.setViewport({ width: 1280, height: 800 });
    await expect(screen.getByTestId(testId)).toHaveCount(0);
    await barLink.waitFor({ state: 'visible' });
    // Fitting can commit in stages. Keep focus on the row that took it when the destination left.
    await expect.poll(() => rows.and(page.locator(':focus')).count()).toBe(1);
    await app.screenshot('more-focus-over-audiobooks');
    await page.keyboard.press('Escape');
    await first.waitFor({ state: 'hidden' });
    await expect.poll(() => trigger.evaluate(row => row === document.activeElement)).toBe(true);

    await page.getByRole('link', { name: 'Search', exact: true })
      .and(page.locator('a[href="/vela/search"]')).focus();
    await trigger.click();
    await expect.poll(() => first.evaluate(row => row === document.activeElement)).toBe(true);
  });

  test('Jelly Twin’s header-anchored More keeps focus when its first row moves onto the bar', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.getByTestId('profile-menu').press('Enter');
    await page.getByTestId('skin-picker').press('Enter');
    await page.getByRole('button', { name: 'Jelly Twin', exact: true }).click();
    await page.getByTestId('jt-search-button').waitFor({ state: 'visible' });
    await browser.setViewport({ width: 840, height: 800 });
    await app.open('/vela/library/audiobooks');
    const trigger = page.getByTestId('nav-more');
    await trigger.waitFor({ state: 'visible' });
    await page.getByTestId('vela-launch').waitFor({ state: 'detached' });
    // Wait for the fitted header before opening More. At 840px Calendar fits and Live TV overflows.
    await page.evaluate(async () => { await document.fonts.ready; });
    await expect(screen.getByRole('tab', 'Calendar')).toBeVisible();
    await expect(screen.getByRole('tab', 'Live TV')).toBeHidden();
    await trigger.press('Enter');
    const first = page.locator('#jt-more-menu [data-testid^="nav-more-"]').first();
    await first.waitFor({ state: 'visible' });
    await expect.poll(() => first.evaluate(row => row === document.activeElement)).toBe(true);
    const firstDestination = await first.getAttribute('data-testid');
    const href = await first.getAttribute('href');

    await browser.setViewport({ width: 1150, height: 800 });
    await page.getByRole('tab').and(page.locator(`a[href=${JSON.stringify(href)}]`)).waitFor({ state: 'visible' });
    await expect.poll(() => first.evaluate((row, previous) =>
      row === document.activeElement && row.getAttribute('data-testid') !== previous, firstDestination)).toBe(true);
    await page.keyboard.press('Escape');
    await first.waitFor({ state: 'hidden' });
    await expect.poll(() => trigger.evaluate(row => row === document.activeElement)).toBe(true);
  });
});
