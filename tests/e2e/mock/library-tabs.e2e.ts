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
    await app.open('/vela/library/movies');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await screen.getByRole('tab', 'Library').first().tap();
    const card = page.locator('[data-testid^="title-title-1-"]').filter({ visible: true }).first();
    await card.focus();
    await expect.poll(() => card.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await card.evaluate(node => node === document.activeElement)).toBe(true);
  });

  test('a collections tab gives the tabs their own row on a phone and keeps one row from 820 px up', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const geometry = () => browser.evaluate(() => {
      const box = (element: Element | null) => { if (!element) return null; const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width }; };
      const visible = (element: Element) => element.getBoundingClientRect().width > 0;
      const search = [...document.querySelectorAll('input[aria-label="Search Collections"]')].find(visible) ?? null;
      return {
        strip: box([...document.querySelectorAll('[role=tablist]')].find(visible) ?? null),
        selected: box([...document.querySelectorAll('[role=tab][aria-selected=true]')].find(visible) ?? null),
        arrows: [...document.querySelectorAll('[role=button][aria-label$=" tabs"]')].filter(visible).map(box),
        search: box(search),
        same: !!search && search === (globalThis as { phoneSearch?: Element }).phoneSearch,
        value: (search as HTMLInputElement | null)?.value ?? null,
        page: document.documentElement.scrollWidth,
      };
    });

    await browser.setViewport({ width: 390, height: 844 });
    await app.open('/vela/library/movies');
    await screen.getByRole('tab', 'Collections').first().tap();
    await expect(screen.getByRole('textbox', 'Search Collections')).toBeVisible({ timeout: 45_000 });
    await expect.poll(async () => { const view = await geometry(); return view.search!.top >= view.strip!.bottom; }, { timeout: 45_000 }).toBe(true);
    // The strip scrolls the selected tab into view, smoothly on WebKit: wait until it has settled
    // wholly inside the strip and clear of the overflow arrows.
    // The overflow arrows can appear a frame after the scroll ends, so the layout must hold across two
    // reads half a second apart, and the assertions below use that settled read.
    const clear = (view: Awaited<ReturnType<typeof geometry>>) => view.selected!.left >= view.strip!.left && view.selected!.right <= view.strip!.right
      && view.arrows.every(arrow => arrow!.right <= view.selected!.left || arrow!.left >= view.selected!.right);
    let phone = await geometry();
    await expect.poll(async () => {
      const first = await geometry();
      if (!clear(first)) return false;
      await new Promise(resolve => setTimeout(resolve, 500));
      phone = await geometry();
      return clear(phone);
    }, { timeout: 45_000 }).toBe(true);
    // The selected tab is wholly inside the strip and clear of its overflow arrows; the search fills the row below.
    expect(phone.selected!.width).toBeGreaterThan(60);
    expect(phone.selected!.left).toBeGreaterThanOrEqual(phone.strip!.left);
    expect(phone.selected!.right).toBeLessThanOrEqual(phone.strip!.right);
    for (const arrow of phone.arrows) expect(arrow!.right <= phone.selected!.left || arrow!.left >= phone.selected!.right).toBe(true);
    expect(phone.search!.width).toBeGreaterThan(300);
    expect(phone.page).toBe(390);

    // Fill the field, then check it is the same element with its text across the resizes.
    await screen.getByRole('textbox', 'Search Collections').fill('zz');
    await browser.evaluate(() => {
      const search = [...document.querySelectorAll('input[aria-label="Search Collections"]')].find((element) => element.getBoundingClientRect().width > 0);
      (globalThis as { phoneSearch?: Element }).phoneSearch = search;
      return null;
    });
    for (const [width, height] of [[844, 390], [820, 1180], [1440, 900]] as const) {
      await browser.setViewport({ width, height });
      await expect.poll(async () => { const view = await geometry(); return view.search!.top < view.strip!.bottom; }, { timeout: 45_000 }).toBe(true);
      const wide = await geometry();
      expect(wide.search!.width).toBe(220);
      expect(wide.same).toBe(true);
      expect(wide.value).toBe('zz');
      expect(wide.page).toBe(width);
    }
    await expect(screen.getByRole('textbox', 'Search Collections')).toHaveValue('zz');
    await screen.getByRole('textbox', 'Search Collections').fill('');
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
