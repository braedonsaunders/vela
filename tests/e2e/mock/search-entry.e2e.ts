import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('cold Search waits for the launch cover before focusing its field', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    const focus = HTMLInputElement.prototype.focus;
    HTMLInputElement.prototype.focus = function (...args) {
      if (this.id === 'vela-search' && this.closest('[inert]')) this.dataset.focusedWhileInert = 'true';
      focus.apply(this, args);
    };
  });
  await app.open('/vela/search');
  const field = page.locator('input#vela-search');
  await field.waitFor({ state: 'attached' });
  await page.getByTestId('vela-launch').waitFor({ state: 'detached' });
  expect(await field.getAttribute('data-focused-while-inert')).toBeNull();
  await expect(screen.getByRole('textbox', 'Search your library', { exact: true })).toBeFocused();
  await app.screenshot('cold-search-focused');
});

test('the header opens a separate Search page with its field focused', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  await signInMockViewer(app, screen);
  const input = screen.getByRole('textbox', 'Search your library', { exact: true });
  const search = screen.getByRole('link', 'Search', { exact: true });

  await expect(screen.getByTestId('hero-primary')).toBeVisible();
  await expect(input).not.toBeVisible();
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const disc = page.getByTestId('header-search-disc');
  const avatar = page.getByTestId('header-profile-avatar');
  await expect.poll(async () => {
    const [discBox, avatarBox] = await Promise.all([disc.boundingBox(), avatar.boundingBox()]);
    return discBox && avatarBox && [discBox.width - avatarBox.width, discBox.height - avatarBox.height];
  }).toEqual([0, 0]);
  await expect(search).toHaveAttribute('href', '/vela/search');
  await search.press('Enter');

  await expect(input).toBeFocused();
  expect(new URL(await browser.url()).pathname).toBe('/vela/search');
  const heading = page.getByRole('heading', { name: 'Search', exact: true });
  await expect.poll(() => heading.count()).toBe(1);
  expect(await heading.evaluate(node => getComputedStyle(node).color)).toBe('rgba(0, 0, 0, 0)');
  await expect(screen.getByTestId('hero-primary')).not.toBeVisible();

  await app.open('/vela/');
  await expect(screen.getByTestId('hero-primary')).toBeVisible();
  await expect(input).not.toBeVisible();
});

async function openTvApp(app: App, browser: Browser, screen: Screen, tvKeyboard: boolean) {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(useOnScreenKeyboard => {
    Object.assign(window, { __VELA_WEB_APP_HOST__: {
      name: 'LG webOS TV', pointer: true,
      tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: useOnScreenKeyboard },
      externalAuthPopup: false, nativeVideoCodecs: ['hevc'], exit() {},
    } });
  }, tvKeyboard);
  await page.reload();
  await screen.getByTestId('connect-address-open').tap();
  await screen.getByRole('textbox', 'Server address').fill(origin);
  await screen.getByTestId('connect-continue').tap();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');

  return page;
}

test('the TV layout opens Search with the D-pad and shows results while typing', async ({ app, browser, screen }) => {
  const page = await openTvApp(app, browser, screen, false);

  const hero = page.getByTestId('hero-primary');
  const search = page.getByRole('link', { name: 'Search', exact: true });
  const input = screen.getByRole('textbox', 'Search your library', { exact: true });
  await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });
  await expect(input).not.toBeVisible();
  await hero.focus();
  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 14 && !(await search.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(screen.getByRole('link', 'Search', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await page.keyboard.type('0');
  await expect.poll(() => page.getByRole('heading', { name: 'Results for “0”', exact: true }).count()).toBe(1);
  await input.fill('The Last Observatory');
  const result = page.getByTestId('title-title-1-1').filter({ visible: true });
  await expect.poll(() => result.count()).toBe(1);

  const searchFilters = screen.getByTestId('search-filters');
  const clear = screen.getByTestId('search-clear');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await expect(clear).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(searchFilters).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(clear).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(searchFilters).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(screen.getByRole('button', 'Done', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(searchFilters).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => result.evaluate(node => node === document.activeElement)).toBe(true);
  await page.keyboard.press('ArrowUp');
  await expect(input).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => result.evaluate(node => node === document.activeElement)).toBe(true);

  await app.open('/vela/library/movies?view=library');
  const libraryTab = page.getByRole('tab', { name: 'Library', exact: true }).filter({ visible: true });
  const filters = page.getByTestId('library-filters').filter({ visible: true });
  const disc = page.getByTestId('header-search-disc');
  const avatar = page.getByTestId('header-profile-avatar');
  // The previous route can still be on screen while the library slides in: measure once it alone remains.
  await expect.poll(() => filters.count(), { timeout: 45_000 }).toBe(1);
  await expect.poll(() => libraryTab.count(), { timeout: 45_000 }).toBe(1);
  // The page takes no focus while the launch cover is still leaving.
  await page.getByTestId('vela-launch').waitFor({ state: 'detached' });

  const expectHeaderGeometry = async (focused: boolean) => {
    await expect.poll(() => search.evaluate(element => element === document.activeElement)).toBe(focused);
    await expect.poll(async () => {
      const [searchBox, avatarBox, filtersBox, tabsBox] = await Promise.all([
        disc.boundingBox(), avatar.boundingBox(), filters.boundingBox(), libraryTab.boundingBox(),
      ]);
      if (!searchBox || !avatarBox || !filtersBox || !tabsBox) return null;
      return {
        widthDifference: searchBox.width - avatarBox.width,
        heightDifference: searchBox.height - avatarBox.height,
        clearsToolbar: searchBox.y + searchBox.height < Math.min(filtersBox.y, tabsBox.y),
      };
    }).toEqual({ widthDifference: 0, heightDifference: 0, clearsToolbar: true });
  };

  await expectHeaderGeometry(false);
  const restingBorder = await disc.evaluate(element => getComputedStyle(element).borderTopWidth);
  await libraryTab.focus();
  await page.keyboard.press('Tab');
  await search.focus();
  await expectHeaderGeometry(true);
  await expect.poll(() => disc.evaluate(element => getComputedStyle(element).borderTopWidth)).toBe('2px');
  await app.screenshot('tv-library-search-focused');
  await libraryTab.focus();
  await expectHeaderGeometry(false);
  await expect.poll(() => disc.evaluate(element => getComputedStyle(element).borderTopWidth)).toBe(restingBorder);
  await app.screenshot('tv-library-search-blurred');
});

test('the TV on-screen keyboard enters a search without typing into the field', async ({ app, browser, screen }) => {
  const page = await openTvApp(app, browser, screen, true);
  await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
  await app.open('/vela/search');
  await screen.getByTestId('vela-search-keyboard-button').tap();
  await expect(screen.getByTestId('search-0-keyboard')).toBeVisible();
  for (const letter of 'observ') {
    await screen.getByTestId(`search-0-keyboard-char-${letter.charCodeAt(0)}`).tap();
  }
  const result = page.getByTestId('title-title-1-1').filter({ visible: true });
  await expect.poll(() => result.count()).toBe(1);
  await expect(screen.getByTestId('search-0-keyboard')).toBeVisible();
  await expect(screen.getByTestId('search-0-keyboard-line')).toHaveValue('observ');
  await screen.getByTestId('search-0-keyboard-done').tap();
  await expect(screen.getByTestId('search-0-keyboard')).toBeHidden();
  const heading = page.getByRole('heading', { name: 'Results for “observ”', exact: true });
  await expect.poll(() => heading.count()).toBe(1);
  expect(await heading.evaluate(node => getComputedStyle(node).color)).toBe('rgba(0, 0, 0, 0)');
  await app.screenshot('tv-search-from-on-screen-keyboard');
});
