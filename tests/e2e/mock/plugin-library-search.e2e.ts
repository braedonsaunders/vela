import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a searchable plugin level tab keeps its query and filtered results on Back', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const fixture = new URL('/__admin/plugin-library-search', await browser.url());
  expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
  try {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    await app.open('/vela/library/games-fixture');
    const input = screen.getByRole('textbox', 'Search this library').first();
    await expect(input).toBeVisible();
    await screen.getByRole('tab', 'Platforms').first().tap();
    await expect(screen.getByTestId('title-orbit-system').first()).toBeVisible();
    await expect(input).toBeVisible();
    const games = screen.getByRole('tab', 'Games', { exact: true }).first();
    await games.tap();
    await expect(games).toHaveAttribute('aria-selected', 'true');
    await expect(input).toBeVisible();
    await expect(screen.getByTestId('title-title-1-1').first()).toBeVisible();
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    // Move focus off the tab before typing into the Games search field.
    await page.getByRole('textbox', { name: 'Search this library', exact: true }).first().click();
    await expect(input).toBeFocused();
    const searchResponse = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/vela/v0/libraries/games-fixture/items' &&
        url.searchParams.get('tab') === 'games' && url.searchParams.get('query') === 'orbit' && response.ok();
    });
    await Promise.all([searchResponse, page.keyboard.type('orbit')]);
    await expect(input).toHaveValue('orbit');

    const first = screen.getByTestId('title-title-1-4').first();
    const second = screen.getByTestId('title-title-1-13').first();
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    await expect(screen.getByTestId('title-title-1-1').first()).toHaveCount(0);
    await expect(screen.getByTestId('title-orbit-system').first()).toHaveCount(0);
    for (const [size, width, height] of [
      ['desktop-1440x900', 1440, 900], ['tv-1920x1080', 1920, 1080],
      ['compact-820x540', 820, 540], ['phone-390x844', 390, 844],
    ] as const) {
      await browser.setViewport({ width, height });
      if (width <= 820) {
        const toolbar = page.getByTestId('library-toolbar').filter({ visible: true });
        const open = toolbar.getByTestId('library-search-open');
        await expect.poll(() => open.getAttribute('aria-label')).toBe('Search this library: orbit');
        await open.click();
      }
      await expect(input).toBeVisible();
      await expect(input).toHaveValue('orbit');
      await expect(first).toBeVisible();
      await app.screenshot(size);
      if (width <= 820) await page.getByTestId('library-search-close').filter({ visible: true }).click();
    }

    await browser.setViewport({ width: 1440, height: 900 });
    await first.tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/title-1-4');
    await screen.getByTestId('detail-close').first().tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/library/games-fixture');
    await expect(input).toHaveValue('orbit');
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
  } finally {
    expect((await fetch(fixture, { method: 'DELETE' })).status).toBe(204);
  }
});

test('ten plugin tabs stay in one scrolling row and reveal the active pill', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const fixture = new URL('/__admin/plugin-library-search?tabs=overflow', origin);
  expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
  try {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    await app.open('/vela/library/games-fixture');
    const page = runningBrowserPage(origin);
    const toolbar = page.getByTestId('library-toolbar');
    const row = toolbar.getByTestId('library-scrolling-tabs');
    const tabs = row.getByRole('tab');
    const findTab = (name: string) => row.getByRole('tab', { name, exact: true });
    const first = findTab('Games');
    const nearEnd = findTab('Role Playing Adventures');
    await expect.poll(() => tabs.count()).toBe(10);
    expect(await toolbar.getByRole('button', { name: /^(Previous|Next) tabs$/ }).count()).toBe(0);
    expect(await tabs.evaluateAll(pills => {
      const y = pills[0]!.getBoundingClientRect().top;
      return pills.every(pill => {
        const label = pill.getAttribute('aria-label');
        const text = Array.from(pill.querySelectorAll('div, span')).find(node =>
          node.firstChild?.nodeType === Node.TEXT_NODE && node.textContent === label && getComputedStyle(node).visibility === 'visible');
        if (!text || Math.abs(pill.getBoundingClientRect().top - y) > 1) return false;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect().width <= text.getBoundingClientRect().width + 1;
      });
    })).toBe(true);
    await expect.poll(() => first.getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => row.evaluate(el => el.scrollLeft)).toBe(0);
    const search = toolbar.getByRole('textbox', { name: 'Search this library' });
    const rowBounds = (await row.boundingBox())!;
    expect(rowBounds.x + rowBounds.width).toBeLessThanOrEqual((await search.boundingBox())!.x);
    await expect.poll(() => toolbar.getByTestId('library-tabs-fade-right').count()).toBe(1);
    expect(await toolbar.getByTestId('library-tabs-fade-left').count()).toBe(0);
    await app.screenshot('plugin-tabs-start');

    // A pointer can scroll to a later pill. Selecting it then centres the pill within the row.
    await row.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await nearEnd.click();
    await expect.poll(() => nearEnd.getAttribute('aria-selected')).toBe('true');
    const centred = () => row.evaluate(el => {
      const selected = el.querySelector('[aria-selected=true]')!.getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      const target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth,
        el.scrollLeft + (selected.left + selected.right - frame.left - frame.right) / 2));
      return selected.left >= frame.left && selected.right <= frame.right && Math.abs(el.scrollLeft - target) <= 2;
    });
    await expect.poll(centred).toBe(true);
    await expect.poll(() => toolbar.getByTestId('library-tabs-fade-left').count()).toBe(1);
    await app.screenshot('plugin-tabs-near-end');
    await page.reload();
    await expect.poll(() => nearEnd.getAttribute('aria-selected')).toBe('true');
    await expect.poll(centred).toBe(true);
  } finally {
    expect((await fetch(fixture, { method: 'DELETE' })).status).toBe(204);
  }
});
