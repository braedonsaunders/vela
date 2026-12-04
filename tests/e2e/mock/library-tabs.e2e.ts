import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';

describe('Library tab strip layout release gate', () => {
  test('the filtered Movies library keeps all three tabs clear on compact TV', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 960, height: 540 });
    await app.open('/vela/library/movies');
    await screen.getByRole('tab', 'Library').first().tap();
    await screen.getByTestId('library-filters').first().tap();
    await screen.getByRole('checkbox', /Favou?rites/).tap();
    await screen.getByRole('button', 'Done').tap();

    try {
      await expect(screen.getByRole('button', 'Filters, 1 active')).toBeVisible();
      await expect.poll(() => browser.evaluate(() => {
        const strip = document.querySelector('[data-testid="library-toolbar"] [role="tablist"]');
        const filters = strip?.closest('[role="toolbar"]')?.querySelector('[data-testid="library-filters"]');
        if (!strip || !filters) return [];
        const bounds = strip.getBoundingClientRect();
        if (Math.abs(filters.getBoundingClientRect().top - bounds.top) > 10) return [];
        return [...strip.querySelectorAll('[role="tab"]')].filter(tab => {
          const rect = tab.getBoundingClientRect();
          return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
        }).map(tab => tab.getAttribute('aria-label'));
      })).toEqual(['Recommendations', 'Library', 'Collections']);
      await expect(screen.getByRole('button', /^(Previous|Next) tabs$/)).toHaveCount(0);
    } finally {
      await screen.getByRole('button', /Remove Favou?rites/).tap();
    }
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
    await expect(screen.getByRole('textbox', 'Search Collections')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => { const view = await geometry(); return view.search!.top >= view.strip!.bottom; }, { timeout: 10_000 }).toBe(true);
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
    }, { timeout: 15_000 }).toBe(true);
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
      await expect.poll(async () => { const view = await geometry(); return view.search!.top < view.strip!.bottom; }, { timeout: 10_000 }).toBe(true);
      const wide = await geometry();
      expect(wide.search!.width).toBe(220);
      expect(wide.same).toBe(true);
      expect(wide.value).toBe('zz');
      expect(wide.page).toBe(width);
    }
    await expect(screen.getByRole('textbox', 'Search Collections')).toHaveValue('zz');
    await screen.getByRole('textbox', 'Search Collections').fill('');
  });
});
