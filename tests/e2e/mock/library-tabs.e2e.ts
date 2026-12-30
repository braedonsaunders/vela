import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('Library tab strip layout release gate', () => {
  test('the selected tab draws an outer ring when it takes keyboard focus', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1600, height: 900 });
    await app.open('/vela/library/movies');
    await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
    const style = (focus: boolean | null = null) => browser.evaluate(focus => {
      // Retained library renders can share a test ID while the navigator changes scenes.
      const tabs = document.querySelectorAll<HTMLElement>('[role=tab][aria-selected=true][aria-label=Recommendations]');
      const tab = [...tabs].find(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      if (!tab) return null;
      if (focus === true && tab !== document.activeElement) tab.focus();
      if (focus === false) tab.blur();
      const { boxShadow, backgroundColor } = getComputedStyle(tab);
      return { boxShadow, backgroundColor };
    }, focus);
    await expect.poll(style).toMatchObject({ boxShadow: 'none' });
    const unfocused = await style();
    await expect.poll(async () => (await style(true))?.boxShadow).toMatch(/0px 0px 0px 4px/);
    expect((await style())?.backgroundColor).toBe(unfocused?.backgroundColor);
    await app.screenshot('selected-library-tab-focus-ring');
    await style(false);
    await expect.poll(style).toMatchObject({ boxShadow: 'none' });
  });

  test('desktop Escape leaves focus on the library grid card', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    await app.open('/vela/library/movies');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await screen.getByRole('tab', 'Library').first().tap();
    const card = page.locator('[data-testid^="title-title-1-"]').filter({ visible: true }).first();
    await card.focus();
    await expect.poll(() => card.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await card.evaluate(node => node === document.activeElement)).toBe(true);
  });

  test('compact collections use one row and keep the query on resize', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 390, height: 844 });
    await app.open('/vela/library/movies');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const toolbar = page.getByTestId('library-toolbar').filter({ visible: true });
    const views = toolbar.getByTestId('library-view-menu');
    const search = toolbar.getByTestId('library-search-open');
    const field = toolbar.getByRole('textbox', { name: 'Search Collections' });
    const close = toolbar.getByTestId('library-search-close');
    await views.click();
    await page.getByRole('radio', { name: 'Collections', exact: true }).click();
    await expect.poll(() => views.getAttribute('aria-label')).toBe('Collections');
    const height = (await toolbar.boundingBox())!.height;
    await search.click();
    await expect.poll(() => field.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await views.count()).toBe(0);
    expect((await field.boundingBox())!.width).toBeGreaterThan(245);
    expect((await toolbar.boundingBox())!.height).toBe(height);
    await field.fill('zz');
    await close.click();
    await expect.poll(() => search.getAttribute('aria-label')).toBe('Search Collections: zz');
    await expect.poll(() => search.evaluate(node => node === document.activeElement)).toBe(true);
    await search.click();
    await expect(screen.getByRole('textbox', 'Search Collections')).toHaveValue('zz');

    await browser.setViewport({ width: 1440, height: 900 });
    const strip = toolbar.getByTestId('library-scrolling-tabs');
    await expect.poll(() => strip.count()).toBe(1);
    await expect(screen.getByRole('textbox', 'Search Collections')).toHaveValue('zz');
    const [tabsBox, searchBox] = await Promise.all([strip.boundingBox(), field.boundingBox()]);
    expect(tabsBox!.x + tabsBox!.width).toBeLessThanOrEqual(searchBox!.x);
    expect(tabsBox!.y).toBeLessThan(searchBox!.y + searchBox!.height);
    expect(searchBox!.y).toBeLessThan(tabsBox!.y + tabsBox!.height);
    await field.fill('');
  });

  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    test(`choosing the sort already named again starts scrolled results at the top at ${width} x ${height}`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await browser.setViewport({ width, height });
      await app.open('/vela/library/movies?view=library&sort=title&dir=asc');
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
      // The results' own scroll view, found from the grid on show (a retained page can hide another).
      const offset = (to?: number) => page.evaluate(to => {
        const grid = [...document.querySelectorAll<HTMLElement>('[data-vela-library-grid]')]
          .find(node => node.getBoundingClientRect().width > 0 && !node.closest('[aria-hidden="true"], [inert]'));
        let scroller = grid?.parentElement ?? null;
        while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        if (!scroller) return -1;
        if (to !== undefined) scroller.scrollTop = to;
        return Math.round(scroller.scrollTop);
      }, to);
      await expect.poll(() => offset(800), { message: 'the grid scrolled to 800 px', timeout: 45_000 }).toBe(800);
      const address = page.url();
      // A page left behind can still draw its toolbar for a moment as the route changes.
      const sort = page.getByTestId('library-sort').filter({ visible: true });
      await expect.poll(() => sort.count(), { timeout: 45_000 }).toBe(1);
      await sort.click();
      // The first pick at a scrolled offset, and a second one: neither changes the request or the address.
      for (const pick of [1, 2]) {
        await page.getByRole('radio', { name: 'Title', exact: true }).click();
        await expect.poll(() => offset(), { message: `pick ${pick} starts at the top` }).toBe(0);
        expect(page.url()).toBe(address);
        expect(await offset(800)).toBe(800);
      }
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      expect(page.url()).toBe(address);
      expect(await offset()).toBe(800);
    });
  }
});
