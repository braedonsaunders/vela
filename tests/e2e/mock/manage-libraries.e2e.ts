import { expect, type Screen } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';
import { runningBrowserPage } from '../muted-browser';

const PREFERENCE = 'vela.pref.library-order';
// The manager's rows in order, a hidden one marked.
const managerRows = (browser: Browser) => browser.evaluate(() => [...document.querySelectorAll('[data-testid^="library-row-"]')]
  .filter(row => row.getBoundingClientRect().width > 0)
  .map(row => `${row.getAttribute('data-testid')!.slice('library-row-'.length)}${row.textContent?.includes('Hidden') ? ' (hidden)' : ''}`));
const openManager = async (screen: Screen) => {
  await screen.getByTestId('profile-menu').tap();
  await screen.getByTestId('manage-libraries').tap();
  await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible({ timeout: 45_000 });
};
const clearPreference = (browser: Browser) =>
  browser.evaluate(key => { try { localStorage.removeItem(key); } catch { /* No page to clear. */ } return null; }, PREFERENCE).catch(() => {});
// The mock's libraries after its first three, in the server's order.
const later = ['live', 'videos', 'all', 'music', 'books', 'audiobooks', 'podcasts', 'photos'];
// The skin a viewer picked is kept per server and viewer (vela.pref.skin.<origin>.<viewer>).
const clearSkin = (browser: Browser) => browser.evaluate(() => {
  try { for (const key of Object.keys(localStorage)) if (key.startsWith('vela.pref.skin')) localStorage.removeItem(key); } catch { /* No page to clear. */ }
  return null;
}).catch(() => {});
const pickSkin = async (screen: Screen, name: string) => {
  await expect(screen.getByRole('heading', 'Appearance')).toBeVisible();
  await screen.getByRole('button', name).tap();
  await expect(screen.getByRole('heading', 'Appearance')).toBeHidden();
};
// The library row that holds the focused control, and that control's name.
const focusedRow = (browser: Browser) => browser.evaluate(() => {
  const focused = document.activeElement;
  return { row: focused?.closest('[data-testid^="library-row-"]')?.getAttribute('data-testid') ?? '', label: focused?.getAttribute('aria-label') ?? '' };
});

describe('Manage libraries release gate', () => {
  test('a phone viewer reorders and hides libraries in the menu from the profile menu, keeps it after a reload, and resets it', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    // The libraries in the manager, and the destinations of the phone's navigation menu, in order.
    const rows = () => managerRows(browser);
    const menu = async (names: string[]) => {
      await screen.getByTestId('mobile-navigation').tap();
      const navigation = screen.getByRole('navigation', 'Main navigation');
      await expect(navigation).toBeVisible();
      await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll('[role=navigation][aria-label="Main navigation"] [aria-label]')]
        .filter(item => item.getBoundingClientRect().width > 0).map(item => item.getAttribute('aria-label')))).toEqual(names);
      await screen.getByTestId('mobile-navigation').tap();
      await expect(navigation).toBeHidden();
    };
    const manage = () => openManager(screen);
    const rest = ['Creator videos', 'Studio Collection', 'Music', 'Books', 'Audiobooks', 'Podcasts', 'Photos'];
    const serverMenu = ['Home', 'Movies', 'TV Shows', 'Calendar', 'Our Living World', 'Live TV', 'Sports', ...rest];
    try {
      await menu(serverMenu);

      await manage();
      await expect.poll(rows).toEqual(['movies', 'shows', 'documentaries', ...later]);
      await expect(screen.getByRole('button', 'Move Movies up')).toBeDisabled();
      await screen.getByRole('button', 'Move TV Shows up').tap();
      await screen.getByRole('button', 'Hide Our Living World').tap();
      // The hidden library stays in its place in the list, marked hidden, with Show in place of Hide.
      await expect.poll(rows).toEqual(['shows', 'movies', 'documentaries (hidden)', ...later]);
      await expect(screen.getByRole('button', 'Show Our Living World')).toBeVisible();
      const page = await browser.evaluate(() => document.documentElement.scrollWidth);
      expect(page).toBe(390);

      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();
      const arranged = ['Home', 'TV Shows', 'Movies', 'Calendar', 'Live TV', 'Sports', ...rest];
      await menu(arranged);

      // Kept on this device: the same order after a reload, and in the manager.
      await app.open('/vela/');
      await expect(screen.getByTestId('mobile-navigation')).toBeVisible({ timeout: 45_000 });
      await menu(arranged);
      await manage();
      await expect.poll(rows).toEqual(['shows', 'movies', 'documentaries (hidden)', ...later]);

      // Reset asks first, then puts back the server's order with every library shown.
      await screen.getByRole('button', 'Reset').tap();
      await screen.getByRole('button', 'Cancel').tap();
      await expect(screen.getByRole('button', 'Cancel')).toBeHidden();
      expect(await rows()).toEqual(['shows', 'movies', 'documentaries (hidden)', ...later]);
      await screen.getByRole('button', 'Reset').tap();
      await expect(screen.getByRole('button', 'Cancel')).toBeVisible();
      await screen.getByRole('button', 'Reset').tap();
      await expect.poll(rows).toEqual(['movies', 'shows', 'documentaries', ...later]);
      await expect.poll(() => browser.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), PREFERENCE)).toEqual({});
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();
      await menu(serverMenu);
    } finally {
      // The choice lives in this browser only; nothing on the mock server changes.
      await clearPreference(browser);
    }
  });

  test('a library list the server could not give says so, and Try again reads it again', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    const list = /\/vela\/v0\/libraries(\?|$)/;
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    // The server answers again only from the press on: the app also asks by itself, which would take the button away.
    const pressed = () => page.evaluate(() => 'velaPressedAgain' in window).catch(() => false);
    await browser.route(list, async route => {
      if (await pressed()) return route.continue();
      await route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: JSON.stringify({ error: { class: 'transient', code: 'unavailable', message: 'Libraries are unavailable', retry: { allowed: false } } }) });
    });
    const failed = screen.getByText('Couldn’t load the libraries from this server.');
    try {
      await app.open('/vela/libraries');
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible({ timeout: 45_000 });
      await expect(failed).toBeVisible({ timeout: 45_000 });
      expect(await managerRows(browser)).toEqual([]);
      await page.evaluate(() => document.addEventListener('click', () => Object.assign(window, { velaPressedAgain: true }), { capture: true, once: true }));
      await screen.getByRole('button', 'Try again').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'shows', 'documentaries', ...later]);
      await expect(failed).toBeHidden();
    } finally {
      await browser.unroute(list);
    }
  });

  test('Home still preparing offers the libraries in the viewer order, without the hidden ones', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    const offered = () => browser.evaluate(() => [...document.querySelectorAll('[data-testid^="home-library-"]')]
      .filter(item => item.getBoundingClientRect().width > 0).map(item => item.getAttribute('data-testid')!.slice('home-library-'.length)));
    const delayBootstrap = (ms: number) => browser.evaluate(value => fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bootstrapDelayMs: value }),
    }).then(reply => reply.ok), ms);
    try {
      await openManager(screen);
      await screen.getByRole('button', 'Move TV Shows up').tap();
      await screen.getByRole('button', 'Hide Our Living World').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['shows', 'movies', 'documentaries (hidden)', ...later]);
      expect(await delayBootstrap(20_000)).toBe(true);
      await app.open('/vela/');
      await expect(screen.getByTestId('home-still-loading')).toBeVisible({ timeout: 45_000 });
      // Calendar is already offered by the server. Live TV waits for its channel check.
      await expect.poll(offered).toEqual(['shows', 'movies', '@vela/calendar', ...later.slice(1)]);
    } finally {
      expect(await delayBootstrap(0)).toBe(true);
      await clearPreference(browser);
    }
  });

  test('two libraries with the same name and kind are told apart, and each Hide acts on its own', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    // The server names a second library of kind movies "Movies" too.
    const list = /\/vela\/v0\/libraries(\?|$)/;
    await browser.route(list, async route => {
      const response = await route.fetch();
      if (response.status !== 200) return route.continue();
      const body = await response.json<{ items: { id: string; name: string; kind: string }[] }>();
      await route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        json: { ...body, items: body.items.map(item => item.id === 'documentaries' ? { ...item, name: 'Movies' } : item) } });
    });
    const detail = (id: string) => browser.evaluate(row => document.querySelector(`[data-testid="library-row-${row}"]`)?.textContent ?? '', id);
    try {
      await app.open('/vela/libraries');
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'shows', 'documentaries', ...later]);
      expect(await detail('movies')).toContain('movies · 1');
      expect(await detail('documentaries')).toContain('movies · 2');
      await expect(screen.getByRole('button', 'Move Movies, movies 1 up')).toBeDisabled();
      await screen.getByRole('button', 'Hide Movies, movies 2').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'shows', 'documentaries (hidden)', ...later]);
      expect(await detail('documentaries')).toContain('movies · 2 · Hidden');
      await expect(screen.getByRole('button', 'Show Movies, movies 2')).toBeVisible();
      await screen.getByRole('button', 'Hide Movies, movies 1').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['movies (hidden)', 'shows', 'documentaries (hidden)', ...later]);
      await screen.getByRole('button', 'Show Movies, movies 2').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['movies (hidden)', 'shows', 'documentaries', ...later]);
      // The number is the server's place, so it stays with the library when the viewer moves it.
      await screen.getByRole('button', 'Move Movies, movies 2 up').tap();
      await screen.getByRole('button', 'Move Movies, movies 2 up').tap();
      await expect.poll(() => managerRows(browser)).toEqual(['documentaries', 'movies (hidden)', 'shows', ...later]);
      expect(await detail('documentaries')).toContain('movies · 2');
      expect(await detail('documentaries')).not.toContain('Hidden');
      expect(await detail('movies')).toContain('movies · 1 · Hidden');
    } finally {
      await browser.unroute(list);
      await clearPreference(browser);
    }
  });

  test('arrows from Back reach row controls and a move keeps focus in the moved row, also once it reaches the end', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openManager(screen);
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'shows', 'documentaries', ...later]);
      const { keyboard } = runningBrowserPage(new URL(await browser.url()).origin);
      const focused = () => expect.poll(() => focusedRow(browser));
      await focused().toEqual({ row: '', label: 'Back' });
      await keyboard.press('ArrowDown');
      await focused().toEqual({ row: 'library-row-movies', label: 'Hide Movies' });
      await keyboard.press('Enter');
      await expect(screen.getByRole('button', 'Show Movies')).toBeVisible();
      await keyboard.press('Enter');
      await keyboard.press('ArrowRight');
      await focused().toEqual({ row: 'library-row-movies', label: 'Move Movies down' });
      await keyboard.press('ArrowDown');
      await focused().toEqual({ row: 'library-row-shows', label: 'Move TV Shows down' });
      await keyboard.press('ArrowLeft');
      await focused().toEqual({ row: 'library-row-shows', label: 'Move TV Shows up' });
      await keyboard.press('ArrowRight');
      await keyboard.press('Enter');
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'documentaries', 'shows', ...later]);
      await focused().toEqual({ row: 'library-row-shows', label: 'Move TV Shows down' });
      await app.screenshot('manage-libraries-arrow-focus');
      // Podcasts reaches the bottom: its Move down turns off and focus goes to its Move up.
      for (const _ of later.slice(1)) await keyboard.press('ArrowDown');
      await focused().toEqual({ row: 'library-row-podcasts', label: 'Move Podcasts down' });
      await keyboard.press('Enter');
      await expect.poll(() => managerRows(browser)).toEqual(['movies', 'documentaries', 'shows', 'live', 'videos', 'all', 'music', 'books', 'audiobooks', 'photos', 'podcasts']);
      await expect(screen.getByRole('button', 'Move Podcasts down')).toBeDisabled();
      await expect.poll(() => focusedRow(browser)).toEqual({ row: 'library-row-podcasts', label: 'Move Podcasts up' });
    } finally {
      await clearPreference(browser);
    }
  });

  for (const input of ['hold', 'right-click'] as const) {
    test(`Marquee libraries can be arranged from the sidebar by ${input}`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await screen.getByTestId('profile-menu').tap();
      await screen.getByTestId('skin-picker').tap();
      await pickSkin(screen, 'Marquee');

      const phone = input === 'hold';
      await browser.setViewport(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const sidebar = page.getByTestId('marquee-sidebar').filter({ visible: true });
      const edit = sidebar.getByTestId('sidebar-manage-libraries');
      const order = () => sidebar.locator('a[href]').evaluateAll(links => links
        .map(link => link.getAttribute('href')).filter(href => /\/library\/(movies|shows)$/.test(href ?? '')));
      const open = async (name: string) => {
        const row = sidebar.getByTestId(`nav-${name}`);
        await row.click(phone ? { delay: 850 } : { button: 'right' });
        await expect(screen.getByRole('menu', `Actions for ${name}`)).toBeVisible();
        await expect.poll(() => page.getByTestId('card-context-menu').evaluate(panel => Number(getComputedStyle(panel).opacity))).toBe(1);
      };
      const drawer = async () => {
        if (phone) {
          const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
          await trigger.waitFor({ state: 'visible' });
          if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
        }
        await edit.waitFor({ state: 'visible' });
      };
      const back = async () => {
        await screen.getByRole('button', 'Back').tap();
        await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();
        await drawer();
      };
      try {
        await drawer();
        if (phone) {
          const navigation = page.getByRole('navigation', { name: 'Main navigation', exact: true });
          const close = navigation.getByRole('button', { name: 'Close navigation', exact: true });
          await close.waitFor({ state: 'visible' });
          await navigation.locator('img').first().waitFor({ state: 'visible' });
        }
        await expect.poll(order).toEqual(['/vela/library/movies', '/vela/library/shows']);
        await open('TV Shows');
        await app.screenshot(`sidebar-library-menu-${input}`);
        await expect(screen.getByRole('menuitem', 'Show hidden libraries')).toBeHidden();
        await screen.getByRole('menuitem', 'Move up').tap();
        await expect.poll(order).toEqual(['/vela/library/shows', '/vela/library/movies']);
        await open('TV Shows');
        expect(await page.getByTestId('card-context-hide').locator('svg path[d="M3 3l18 18"]').count()).toBe(1);
        await screen.getByRole('menuitem', 'Hide').tap();
        await expect.poll(order).toEqual(['/vela/library/movies']);
        await open('Movies');
        await screen.getByRole('menuitem', 'Show hidden libraries').tap();
        await screen.getByRole('button', 'Show TV Shows').tap();
        await back();
        await expect.poll(order).toEqual(['/vela/library/shows', '/vela/library/movies']);
        await edit.click();
        await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible();
        await expect.poll(() => managerRows(browser)).toEqual(['shows', 'movies', 'documentaries', ...later]);
      } finally {
        await clearPreference(browser);
        await clearSkin(browser);
      }
    });
  }

  test('Broadcast and Index offer the manager, and a hidden Live TV leaves their navigation while Home still loads', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    // Broadcast's monitor and in-page guide controls follow the Live TV preference.
    const fullGuide = () => browser.evaluate(() => [...document.querySelectorAll('[aria-label="Full guide"]')].filter(item => item.getBoundingClientRect().width > 0).length);
    try {
      await openManager(screen);
      await screen.getByRole('button', 'Hide Live TV').tap();
      await expect(screen.getByRole('button', 'Show Live TV')).toBeVisible();
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();

      await screen.getByTestId('profile-menu').tap();
      await screen.getByTestId('skin-picker').tap();
      await pickSkin(screen, 'Broadcast');
      await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
      await expect.poll(fullGuide).toBe(0);
      await expect(screen.getByRole('link', 'Live TV')).toBeHidden();
      await screen.getByTestId('profile-menu').tap();
      await screen.getByTestId('manage-libraries').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByRole('button', 'Show Live TV')).toBeVisible();
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();

      await screen.getByTestId('profile-menu').tap();
      await screen.getByRole('button', 'Appearance').tap();
      await pickSkin(screen, 'Index');
      await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByRole('link', 'Movies')).toBeVisible();
      await expect(screen.getByRole('link', 'Live TV')).toBeHidden();
      // Index's reader menu opens from the viewer's plate in its rail.
      await screen.getByTestId('profile-menu').tap();
      await screen.getByTestId('manage-libraries').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeVisible({ timeout: 45_000 });
      await screen.getByRole('button', 'Show Live TV').tap();
      await expect(screen.getByRole('button', 'Hide Live TV')).toBeVisible();
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByRole('heading', 'Manage libraries')).toBeHidden();
      // Shown again, Live TV is back in Index's rail.
      await expect(screen.getByRole('link', 'Live TV')).toBeVisible();
    } finally {
      await clearPreference(browser);
      await clearSkin(browser);
    }
  });
});

test('guide-only Live TV checks channels and follows the viewer’s order and visibility', async ({ app, browser, screen }) => {
  const faults = (noLiveChannels: boolean, noLiveLibrary: boolean) => browser.evaluate(async flags => {
    const response = await fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(flags),
    });
    return response.ok;
  }, { noLiveChannels, noLiveLibrary });
  const live = screen.getByRole('link', 'Live TV');
  const hide = screen.getByRole('button', 'Hide Live TV');
  const show = screen.getByRole('button', 'Show Live TV');
  const home = screen.getByTestId('hero-primary');
  await signInMockViewer(app, screen);
  try {
    expect(await faults(true, false)).toBe(true);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const reloadAndProbe = async () => {
      const probe = (url: URL) => url.pathname === '/vela/v0/live/channels' && url.searchParams.get('limit') === '1';
      let received: { status: number; items: unknown[] } | undefined;
      await page.route(probe, async route => {
        // Read the independent API response before handing it back to the page.
        const response = await route.fetch();
        try {
          received = { status: response.status(), items: (await response.json()).items };
          await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      });
      try {
        await app.open('/vela/');
        await expect.poll(() => received?.status, { timeout: 45_000 }).toBe(200);
        return received?.items;
      } finally {
        await page.unroute(probe);
      }
    };
    expect(await reloadAndProbe()).toEqual([]);
    await expect(home).toBeVisible({ timeout: 45_000 });
    await expect(live).toBeHidden();
    await openManager(screen);
    await expect.poll(() => managerRows(browser)).toEqual(['movies', 'shows', 'documentaries', ...later.slice(1)]);
    await expect(hide).toBeHidden();
    await app.screenshot('manage-libraries-no-channels');

    expect(await faults(false, true)).toBe(true);
    expect(await reloadAndProbe()).toHaveLength(1);
    await browser.setViewport({ width: 1920, height: 1080 });
    await expect(home).toBeVisible({ timeout: 45_000 });
    await openManager(screen);
    await expect(hide).toBeVisible();
    const ordinary = ['movies', 'shows', 'documentaries', ...later.slice(1)];
    const moveUp = screen.getByRole('button', 'Move Live TV up');
    for (const _ of ordinary) await moveUp.tap();
    await expect.poll(() => managerRows(browser)).toEqual(['vela:live-tv', ...ordinary]);
    await app.screenshot('manage-libraries-live-first');
    await screen.getByRole('button', 'Back').tap();
    await expect(live).toBeVisible();
    await expect.poll(() => browser.evaluate(() => Array.from(document.querySelectorAll('nav a, [role=navigation] a'))
      .filter(item => item.getBoundingClientRect().width > 0 && /\/vela\/(?:live|library\/movies)$/.test(item.getAttribute('href') ?? ''))
      .map(item => item.getAttribute('href')))).toEqual(['/vela/live', '/vela/library/movies']);
    await app.screenshot('live-tv-first-wide-nav');

    await openManager(screen);
    await hide.tap();
    await expect(show).toBeVisible();
    await app.screenshot('manage-libraries-live-hidden');
    await screen.getByRole('button', 'Back').tap();
    await expect(home).toBeVisible();
    await expect(live).toBeHidden();
    await browser.setViewport({ width: 390, height: 844 });
    await screen.getByTestId('mobile-navigation').tap();
    const navigation = screen.getByRole('navigation', 'Main navigation');
    await expect(navigation).toBeVisible();
    await expect(live).toBeHidden();
    await app.screenshot('live-tv-hidden-phone-menu');

    await browser.setViewport({ width: 1440, height: 900 });
    await app.open('/vela/live');
    // Both the programme hero and the channel hero in a listings gap offer live Watch.
    await expect(screen.getByRole('button', { name: 'Watch live', exact: true })).toBeVisible({ timeout: 45_000 });
    await expect(live).toBeHidden();
  } finally {
    await clearPreference(browser);
    expect(await faults(false, false)).toBe(true);
  }
});
