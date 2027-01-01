import { expect, type App, type Screen } from 'e2e';
import { describe, test, type Browser, type WebRoute } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';

// Each entry is stored under its own key, `vela.pref.library-views.v3.<["server","viewer","library"]>`.
const PREFERENCE = 'vela.pref.library-views.v3';
// The library page on show: its selected tab's name and the address's parameters, and with `sort`
// the sort control's summary. A tab draws its label twice (a hidden copy keeps its width), so its
// name is read from its accessible label, as the other library specs read controls.
const shown = (browser: Browser, sort = false) => browser.evaluate(withSort => {
  const visible = (element: Element) => element.getBoundingClientRect().width > 0;
  return {
    tab: [...document.querySelectorAll('[role=tab][aria-selected=true]')].find(visible)?.getAttribute('aria-label')
      ?? [...document.querySelectorAll('[data-testid=library-view-menu]')].find(visible)?.getAttribute('aria-label') ?? '',
    ...(withSort ? { sort: [...document.querySelectorAll('[data-testid="library-sort"]')].find(visible)?.getAttribute('aria-label') ?? '' } : {}),
    params: Object.fromEntries(new URLSearchParams(location.search)),
  };
}, sort);
// The saved entries by viewer and library (the key's server id left out), in key order.
const saved = (browser: Browser) => browser.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(`${prefix}.`) && localStorage.getItem(key)).sort()
  .map(key => { const [, viewer = '', library = ''] = JSON.parse(key.slice(prefix.length + 1)) as string[]; return { viewer, library, choice: JSON.parse(localStorage.getItem(key)!) as Record<string, string> }; }), PREFERENCE);
// Every stored entry key of the library view memory.
const preferenceKeys = (browser: Browser) => browser.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(`${prefix}.`)), PREFERENCE);
const clearPreference = (browser: Browser) =>
  browser.evaluate(prefix => { try { for (const key of Object.keys(localStorage)) if (key.startsWith(`${prefix}.`)) localStorage.removeItem(key); } catch { /* No page to clear. */ } return null; }, PREFERENCE).catch(() => {});
const openMovies = async (app: App, screen: Screen, search = '') => {
  await app.open(`/vela/library/movies${search}`);
  await expect(screen.getByTestId('library-toolbar').first()).toBeVisible({ timeout: 45_000 });
};
const chosen = { tab: 'Library', sort: 'Sort: Year, Descending', params: { view: 'library', sort: 'year', dir: 'desc' } };
const opening = { tab: 'Recommendations', params: {} };
const entry = [{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library', sort: 'year', direction: 'desc' } }];
const path = (browser: Browser) => browser.evaluate(() => location.pathname);
// A reload through the browser's own navigation, not an in-page `location.reload()` (WebKit can drop
// the page's context under that evaluate). The old document is marked first, and the reload counts
// as done once the page on show is a new document without the mark.
const reload = async (browser: Browser) => {
  await browser.evaluate(() => { (window as unknown as { beforeReload?: boolean }).beforeReload = true; return null; });
  await browser.reload();
  await expect.poll(() => browser.evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload ?? false), { timeout: 45_000 }).toBe(false);
};
// The first viewer picks the Library tab, Year and Descending in Movies.
const pickYear = async (browser: Browser, screen: Screen) => {
  await screen.getByRole('tab', 'Library').first().tap();
  await screen.getByTestId('library-sort').first().tap();
  await screen.getByRole('radio', 'Year').tap();
  await screen.getByRole('radio', 'Descending').tap();
  await screen.getByRole('button', 'Done').tap();
  await expect.poll(() => shown(browser, true)).toEqual(chosen);
  await expect.poll(() => saved(browser)).toEqual(entry);
};
// The addresses the page's links to Movies carry.
const moviesLinks = (browser: Browser) => browser.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')]
  .map(link => link.getAttribute('href') ?? '').filter(href => /\/library\/movies(\?|$)/.test(href)))]);
// Movies opened from the navigation, by way of Home.
const fromNavigation = async (browser: Browser, screen: Screen) => {
  await screen.getByRole('link', 'Home').first().tap();
  await expect.poll(() => path(browser), { timeout: 45_000 }).toBe('/vela/');
  await screen.getByRole('link', 'Movies').first().tap();
  await expect.poll(() => path(browser), { timeout: 45_000 }).toBe('/vela/library/movies');
};
// A title opened from the library page on show, then Back, Forward and Back again through it.
const throughTitle = async (browser: Browser, screen: Screen, expected: object) => {
  await screen.getByRole('link', /^Open .*, \d{4}$/).first().tap();
  await expect.poll(() => path(browser), { timeout: 45_000 }).toMatch(/^\/vela\/title\//);
  await browser.back();
  await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(expected);
  await browser.forward();
  await expect.poll(() => path(browser), { timeout: 45_000 }).toMatch(/^\/vela\/title\//);
  await browser.back();
  await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(expected);
};
// The mock's sign-in and refresh answer another viewer id, as a second viewer on this device.
const auth = /\/vela\/v0\/auth\/(sign-in|refresh)(\?|$)/;
const second = async (route: WebRoute) => {
  const response = await route.fetch();
  if (response.status !== 200) return route.fulfill({ status: response.status, headers: response.headers, body: await response.text() });
  const tokens = await response.json<{ viewer: { id: string; name: string } }>();
  await route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    json: { ...tokens, viewer: { ...tokens.viewer, id: 'viewer-second', name: 'Second Viewer' } } });
};

describe('Library view memory release gate', () => {
  test('keeps Favorites across Home and clears the saved filters from the toolbar', async ({ agent, app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    // Home stays mounted, hidden, and holds the same card.
    const movie = screen.getByTestId('section-library:movies').getByTestId('title-title-1-1').first();
    const toolbarCount = () => browser.evaluate(() => {
      const toolbar = [...document.querySelectorAll('[data-testid="library-filters"]')].find(button =>
        button.getBoundingClientRect().width > 0 && !button.closest('[aria-hidden="true"]'));
      return toolbar?.closest('[data-testid="library-toolbar"]')?.querySelector('[aria-live="polite"]')?.textContent ?? '';
    });
    const filtered = screen.getByRole('button', 'Filters, 1 active').first();
    const choice = [{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library', filters: { favorite: true } } }];
    try {
      await openMovies(app, screen);
      await screen.getByRole('tab', 'Library').first().tap();
      await expect(movie).toBeVisible();
      await screen.getByTestId('library-filters').first().tap();
      await screen.getByRole('checkbox', /Favou?rites/).tap();
      await screen.getByRole('button', 'Done').tap();
      await expect(filtered).toBeVisible();
      await expect.poll(toolbarCount).toBe('1 title');
      await expect.poll(() => saved(browser)).toEqual(choice);

      await agent.act('Tap the Home link in the main navigation.');
      await expect.poll(() => path(browser)).toBe('/vela/');
      await screen.getByRole('link', 'Movies').first().tap();
      await expect.poll(() => path(browser)).toBe('/vela/library/movies');
      await expect(filtered).toBeVisible();
      await expect.poll(toolbarCount).toBe('1 title');
      const restored = await shown(browser);
      await movie.tap();
      await expect.poll(() => path(browser)).toBe('/vela/title/title-1-1');
      await browser.back();
      await expect.poll(() => shown(browser)).toEqual(restored);
      await expect(filtered).toBeVisible();
      await expect(movie).toBeVisible();

      // A removed field is skipped; a missing value in a declared field is still a selection.
      const stale = encodeURIComponent(JSON.stringify({ favorite: true, facets: { removed: ['value'], studios: ['removed-studio'] } }));
      await openMovies(app, screen, `?view=library&savedFilters=${stale}`);
      await expect(screen.getByRole('button', 'Filters, 2 active').first()).toBeVisible();
      await expect.poll(toolbarCount).toBe('0 titles');
      await screen.getByRole('button', 'Filters, 2 active').first().tap();
      const obsolete = screen.getByRole('button', 'Remove removed-studio').first();
      await expect(obsolete).toBeVisible();
      await obsolete.tap();
      await screen.getByRole('button', 'Done').tap();
      await expect(filtered).toBeVisible();
      await expect.poll(toolbarCount).toBe('1 title');

      // The mock rejects years over four digits. The normal browse falls back once, leaving
      // the saved preference intact.
      const rejected = encodeURIComponent(JSON.stringify({ favorite: true, year: 12345 }));
      await openMovies(app, screen, `?view=library&savedFilters=${rejected}`);
      await expect(screen.getByRole('button', 'Filters', { exact: true }).first()).toBeVisible();
      await expect.poll(toolbarCount).toBe('166 titles');
      expect(await saved(browser)).toEqual(choice);

      await openMovies(app, screen, '?view=library&year=2015');
      await expect(filtered).toBeVisible();
      await expect(screen.getByTestId('title-title-1-4').first()).toBeVisible();
      expect(await saved(browser)).toEqual(choice);

      await fromNavigation(browser, screen);
      await expect(filtered).toBeVisible();
      await expect.poll(toolbarCount).toBe('1 title');
      await filtered.tap();
      await screen.getByRole('button', 'Clear all').tap();
      await screen.getByRole('button', 'Done').tap();
      await expect(movie).toBeVisible();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library' } }]);

      await fromNavigation(browser, screen);
      await expect(screen.getByRole('button', 'Filters', { exact: true }).first()).toBeVisible();
      await expect.poll(toolbarCount).toBe('166 titles');
      await expect(movie).toBeVisible();
    } finally {
      await clearPreference(browser);
    }
  });

  test('a library opened from the navigation opens on the tab and sort its viewer last picked, a reload keeps them, a link with its own view wins, and another viewer gets the library opening', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    let routed = false;
    try {
      await openMovies(app, screen);
      await expect.poll(() => shown(browser)).toEqual(opening);
      await pickYear(browser, screen);
      // The navigation's link to the library on show follows the pick at once.
      await expect.poll(() => moviesLinks(browser)).toContain('/vela/library/movies?view=library&sort=year&dir=desc');

      // From the navigation the library opens on that tab and sort, and the address says so; the
      // navigation's link to it carries them too.
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(chosen);
      expect(await moviesLinks(browser)).toEqual(['/vela/library/movies?view=library&sort=year&dir=desc']);
      // A reload keeps them, and launching writes nothing over the stored entries.
      await browser.addInitScript(prefix => {
        const writes: string[] = [];
        (window as unknown as { preferenceWrites: string[] }).preferenceWrites = writes;
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name: string, value: string) {
          if (name.startsWith(`${prefix}.`)) writes.push(value);
          return set.call(this, name, value);
        };
      }, PREFERENCE);
      await reload(browser);
      // The write log exists only in a document loaded after the init script was added.
      await expect.poll(() => browser.evaluate(() => Array.isArray((window as unknown as { preferenceWrites?: string[] }).preferenceWrites)), { timeout: 45_000 }).toBe(true);
      await expect(screen.getByRole('tablist', 'Library views').first()).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(chosen);
      expect(await browser.evaluate(() => (window as unknown as { preferenceWrites?: string[] }).preferenceWrites ?? null)).toEqual([]);

      // A link that names its view opens that view, and is not remembered.
      await openMovies(app, screen, '?view=collections');
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual({ tab: 'Collections', params: { view: 'collections' } });
      expect(await saved(browser)).toEqual(entry);

      // The second viewer signs in on this device with the first viewer's choice still stored.
      const stored = await browser.evaluate(keys => keys.map(key => [key, localStorage.getItem(key) ?? '']), await preferenceKeys(browser));
      await browser.route(auth, second);
      routed = true;
      await app.clearState();
      await screen.getByRole('button', 'Sign in with a username instead').tap();
      await screen.getByRole('textbox', 'Username').fill('demo');
      await screen.getByRole('textbox', 'Password').fill('vela');
      await screen.getByRole('button', 'Sign in').tap();
      await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
      await browser.evaluate(entries => { for (const [key, value] of entries) localStorage.setItem(key!, value!); return null; }, stored);
      await reload(browser);
      await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual(opening);
      expect(await saved(browser)).toEqual(entry);
      // The second viewer's own pick is stored under that viewer, beside the first viewer's.
      await screen.getByRole('tab', 'Collections').first().tap();
      await expect.poll(() => saved(browser)).toEqual([...entry, { viewer: 'viewer-second', library: 'movies', choice: { view: 'collections' } }]);
    } finally {
      if (routed) await browser.unroute(auth);
      // The choice lives in this browser only; nothing on the mock server changes.
      await clearPreference(browser);
    }
  });

  test('Back and Forward through a title keep what each library entry showed, and leaving a collection by its heading keeps the saved sort', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(chosen);
      await throughTitle(browser, screen, chosen);
      expect(await saved(browser)).toEqual(entry);

      // A link with a view of its own keeps showing it through a title.
      await openMovies(app, screen, '?view=library');
      const linked = { tab: 'Library', sort: 'Sort: Recommended order, Ascending', params: { view: 'library' } };
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(linked);
      await throughTitle(browser, screen, linked);
      expect(await saved(browser)).toEqual(entry);

      // A collection opened from a link to the Collections tab, left by its heading's Back.
      await openMovies(app, screen, '?view=collections');
      await screen.getByRole('link', 'Open Studio North, 46 titles', { exact: true }).tap();
      await expect.poll(() => browser.evaluate(() => new URLSearchParams(location.search).get('facetTitle')), { timeout: 45_000 }).toMatch(/^Studio North/);
      await screen.getByRole('button', 'Back to Collections').first().tap();
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual({ tab: 'Collections', params: { view: 'collections' } });
      expect(await saved(browser)).toEqual(entry);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(chosen);
    } finally {
      await clearPreference(browser);
    }
  });

  test('on a phone, the open navigation menu\'s link to the library on show follows a tab picked behind it, on the same element', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    try {
      await openMovies(app, screen);
      await expect.poll(() => shown(browser)).toEqual(opening);
      await screen.getByTestId('mobile-navigation').tap();
      await expect(screen.getByRole('link', 'Movies').first()).toBeVisible({ timeout: 45_000 });
      // Mark the rendered link to Movies and read the same element after picking a view.
      expect(await browser.evaluate(() => {
        const links = [...document.querySelectorAll('a[href]')].filter(link => /\/library\/movies(\?|$)/.test(link.getAttribute('href') ?? ''));
        links.forEach(link => link.setAttribute('data-movies-link', ''));
        return links.map(link => link.getAttribute('href'));
      })).toEqual(['/vela/library/movies']);
      // A click while the navigation menu is still opening can be lost: ask again until the choices are there.
      await expect.poll(() => browser.evaluate(() => {
        const choice = document.querySelector<HTMLElement>('[role=radio][aria-label="Library"]');
        (choice ?? document.querySelector<HTMLElement>('[data-testid="library-view-menu"]'))?.click();
        return !!choice;
      })).toBe(true);
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library' } }]);
      await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll('[data-movies-link]')].map(link => link.getAttribute('href'))))
        .toEqual(['/vela/library/movies?view=library']);
    } finally {
      await clearPreference(browser);
    }
  });

  test('choosing the library opening again clears the saved entry, and the navigation opens the library as before', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await screen.getByTestId('library-sort').first().tap();
      await screen.getByRole('radio', 'Recommended order').tap();
      await screen.getByRole('button', 'Done').tap();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library' } }]);
      await screen.getByRole('tab', 'Recommendations').first().tap();
      await expect.poll(() => saved(browser)).toEqual([]);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual(opening);
      expect(await moviesLinks(browser)).toEqual(['/vela/library/movies']);
    } finally {
      await clearPreference(browser);
    }
  });

  test('after a link to Library, picking the Recommended order on show is kept with the saved tab', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await openMovies(app, screen, '?view=library');
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual({ tab: 'Library', sort: 'Sort: Recommended order, Ascending', params: { view: 'library' } });
      expect(await saved(browser)).toEqual(entry);
      await screen.getByTestId('library-sort').first().tap();
      await screen.getByRole('radio', 'Recommended order').tap();
      await screen.getByRole('button', 'Done').tap();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library' } }]);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual({ tab: 'Library', sort: 'Sort: Recommended order, Ascending', params: { view: 'library' } });
    } finally {
      await clearPreference(browser);
    }
  });

  test('after a link to the opening, tapping its selected tab is kept with the saved sort', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await openMovies(app, screen, '?view=recommended');
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual({ tab: 'Recommendations', params: { view: 'recommended' } });
      expect(await saved(browser)).toEqual(entry);
      await screen.getByRole('tab', 'Recommendations').first().tap();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { sort: 'year', direction: 'desc' } }]);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual({ tab: 'Recommendations', params: { sort: 'year', dir: 'desc' } });
    } finally {
      await clearPreference(browser);
    }
  });

  test('after a link with another direction, tapping the selected direction is kept with the saved tab', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await openMovies(app, screen, '?view=library&sort=year&dir=asc');
      const ascending = { tab: 'Library', sort: 'Sort: Year, Ascending', params: { view: 'library', sort: 'year', dir: 'asc' } };
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(ascending);
      expect(await saved(browser)).toEqual(entry);
      await screen.getByTestId('library-sort').first().tap();
      await screen.getByRole('radio', 'Ascending').tap();
      await screen.getByRole('button', 'Done').tap();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library', sort: 'year', direction: 'asc' } }]);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(ascending);
    } finally {
      await clearPreference(browser);
    }
  });

  test('after a link to another tab, picking a tab keeps the saved sort', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    try {
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await openMovies(app, screen, '?view=collections');
      await expect.poll(() => shown(browser), { timeout: 45_000 }).toEqual({ tab: 'Collections', params: { view: 'collections' } });
      await screen.getByRole('tab', 'Library').first().tap();
      await expect.poll(() => shown(browser)).toEqual({ tab: 'Library', params: { view: 'library' } });
      await expect.poll(() => saved(browser)).toEqual(entry);
      await fromNavigation(browser, screen);
      await expect.poll(() => shown(browser, true), { timeout: 45_000 }).toEqual(chosen);
    } finally {
      await clearPreference(browser);
    }
  });

  test('a second tab keeps an unrelated library\'s saved choice, and an entry cleared in one tab stays cleared', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    const first = browser.tabs().find(tab => tab.isActive())!;
    const shows = { viewer: 'viewer-demo', library: 'shows' };
    let second: Awaited<ReturnType<Browser['newTab']>> | undefined;
    try {
      // TV Shows open in a second tab; Movies saved in the first; then Library picked in TV Shows.
      second = await browser.newTab();
      await app.open('/vela/library/shows');
      await expect(screen.getByRole('tablist', 'Library views').first()).toBeVisible({ timeout: 45_000 });
      await first.activate();
      await openMovies(app, screen);
      await pickYear(browser, screen);
      await second.activate();
      await screen.getByRole('tab', 'Library').first().tap();
      await expect.poll(() => saved(browser)).toEqual([...entry, { ...shows, choice: { view: 'library' } }]);

      // Movies picks its opening again in the first tab; then TV Shows picks Collections.
      await first.activate();
      await screen.getByTestId('library-sort').first().tap();
      await screen.getByRole('radio', 'Recommended order').tap();
      await screen.getByRole('button', 'Done').tap();
      await screen.getByRole('tab', 'Recommendations').first().tap();
      await expect.poll(() => saved(browser)).toEqual([{ ...shows, choice: { view: 'library' } }]);
      await second.activate();
      await screen.getByRole('tab', 'Collections').first().tap();
      await expect.poll(() => saved(browser)).toEqual([{ ...shows, choice: { view: 'collections' } }]);

      // A TV Shows save lands between a Movies save's read and its write: the first tab's next write
      // to Movies first writes TV Shows' Library, as the second tab's save landing in that gap would.
      await first.activate();
      await browser.evaluate(prefix => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name: string, value: string) {
          if (name.startsWith(`${prefix}.`) && name.endsWith(',"movies"]')) {
            Storage.prototype.setItem = set;
            set.call(this, name.replace(',"movies"]', ',"shows"]'), JSON.stringify({ view: 'library' }));
          }
          return set.call(this, name, value);
        };
        return null;
      }, PREFERENCE);
      await screen.getByRole('tab', 'Library').first().tap();
      await expect.poll(() => saved(browser)).toEqual([{ viewer: 'viewer-demo', library: 'movies', choice: { view: 'library' } }, { ...shows, choice: { view: 'library' } }]);
    } finally {
      if (second && !second.isClosed()) await second.close();
      await clearPreference(browser);
    }
  });
});
