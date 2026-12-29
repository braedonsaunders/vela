import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { mutePageMedia, runningBrowserPage } from '../muted-browser';

// Kids puts Appearance behind the grown-ups gate, so visit it last.
const skins = ['Cinematic', 'Mochi', 'Marquee', 'Jelly Twin', 'Index', 'Lounge', 'Late Night', 'Broadcast', 'Kids'];

test('Movies Library Filters opens with one tablet touch in every built-in skin', async ({ app, browser }) => {
  await app.open('/vela/');
  const url = new URL(await browser.url());
  const engine = runningBrowserPage(url.origin).context().browser()!;
  const context = await engine.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1200, height: 1920 },
    hasTouch: true,
    locale: 'en-US',
  });
  try {
    await context.addInitScript(mutePageMedia);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(url.href);
    // Keep the skin's normal motion enabled so decorations participate in hit testing.
    await page.getByRole('button', { name: 'Sign in with a username instead', exact: true }).click();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
    const profile = page.getByTestId('profile-menu');
    await profile.waitFor();
    expect(page.viewportSize()).toEqual({ width: 1200, height: 1920 });
    for (const skin of skins) {
      await profile.press('Enter');
      await page.getByTestId('skin-picker').press('Enter');
      await page.getByRole('button', { name: skin, exact: true }).click();
      await page.getByRole('button', { name: skin, exact: true }).waitFor({ state: 'hidden' });
      await page.goto(new URL('/vela/library/movies?view=library', url).href);
      await page.getByTestId('library-filters').first().waitFor();
      await page.getByTestId('vela-launch').waitFor({ state: 'detached' });

      if (skin === 'Index') {
        const { topInset, rightInset, width } = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.paddingTop = 'env(safe-area-inset-top)';
          probe.style.paddingRight = 'env(safe-area-inset-right)';
          document.body.append(probe);
          const style = getComputedStyle(probe);
          const topInset = Number.parseFloat(style.paddingTop);
          const rightInset = Number.parseFloat(style.paddingRight);
          probe.remove();
          return { topInset, rightInset, width: document.documentElement.clientWidth };
        });
        const rail = await page.getByTestId('index-rail-header').boundingBox();
        const back = await page.getByTestId('index-library-back').boundingBox();
        const search = await page.getByTestId('index-header-search').boundingBox();
        if (!rail || !back || !search) throw new Error('Index header controls are hidden');
        expect(rail.y).toBeGreaterThanOrEqual(topInset);
        expect(back.y).toBeGreaterThanOrEqual(topInset);
        expect(search.y).toBeGreaterThanOrEqual(topInset);
        expect(search.x + search.width).toBeLessThanOrEqual(back.x);
        const railRight = rail.x + rail.width;
        const catalogueGutter = (width - railRight) * 0.04;
        expect(Math.abs(back.x - railRight)).toBeLessThanOrEqual(1);
        expect(back.x + back.width).toBeLessThanOrEqual(width - rightInset - catalogueGutter + 1);
        expect(search.width).toBeGreaterThanOrEqual(44);
        expect(search.height).toBeGreaterThanOrEqual(44);
      }
      if (skin === 'Lounge') {
        const search = page.getByTestId('nav-search');
        const searchDisc = await page.getByTestId('header-search-disc').boundingBox();
        const avatarDisc = await page.getByTestId('header-avatar-disc').boundingBox();
        const target = await search.boundingBox();
        if (!searchDisc || !avatarDisc || !target) throw new Error('Lounge header controls are hidden');
        expect([searchDisc.width, searchDisc.height]).toEqual([avatarDisc.width, avatarDisc.height]);
        expect(searchDisc.y + searchDisc.height / 2).toBe(avatarDisc.y + avatarDisc.height / 2);
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);

        await profile.focus();
        const rim = page.getByTestId('header-avatar-disc-rim');
        await expect.poll(() => rim.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
        expect(await rim.boundingBox()).toEqual(avatarDisc);

        const heading = await page.getByRole('heading', { name: 'Movies', exact: true }).boundingBox();
        const poster = await page.locator('[data-vela-library-grid] [data-testid^="title-"]').first().boundingBox();
        // The responsive toolbar can have a second copy outside the viewport here too: measure the onscreen one.
        const tabs = await Promise.all((await page.getByRole('tab', { name: 'Recommendations', exact: true }).all()).map(tab => tab.boundingBox()));
        const firstTab = tabs.find(tab => tab && tab.width > 0 && tab.y >= 0 && tab.y < 1920 && tab.x >= 0 && tab.x < 1200);
        const header = await page.getByRole('navigation', { name: 'Main', exact: true }).boundingBox();
        if (!heading || !header || !poster || !firstTab) throw new Error('Lounge library chrome is hidden');
        expect(heading.y - header.y - header.height).toBeGreaterThanOrEqual(24);
        expect(Math.abs(firstTab.x - heading.x)).toBeLessThanOrEqual(5);
        expect(heading.x).toBe(poster.x);
      }

      // The responsive toolbar can have a second copy outside the viewport.
      // Use the onscreen button's center even if something intercepts the tap.
      const onscreen = await page.waitForFunction(() => {
        const buttons = Array.from(document.querySelectorAll('[data-testid="library-filters"]'));
        const index = buttons.findIndex(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          const cx = x + width / 2;
          const cy = y + height / 2;
          return width > 0 && height > 0 && cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight;
        });
        return index === -1 ? null : { index };
      });
      const target = await onscreen.jsonValue();
      await onscreen.dispose();
      if (!target) throw new Error('No onscreen Filters button for ' + skin);
      await page.getByTestId('library-filters').nth(target.index).tap().catch((error: unknown) => {
        throw new Error(skin + ' could not tap the onscreen Filters button', { cause: error });
      });
      const filters = page.getByRole('dialog', { name: 'Filters', exact: true });
      const done = filters.getByRole('button', { name: 'Done', exact: true });
      await expect.poll(() => done.isVisible(), { message: skin + ' opens Filters' }).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(() => filters.isVisible(), { message: skin + ' closes Filters' }).toBe(false);
    }
  } finally {
    await context.close();
  }
});
