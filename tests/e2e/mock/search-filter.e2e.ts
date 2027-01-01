import type { Response } from 'playwright-core';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('changing the kind keeps mixed results visible until the filtered response', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const setDelay = (searchFilterDelayMs: number) => page.request.post(new URL('/__admin/faults', origin).href, {
    data: { searchFilterDelayMs },
  });
  await app.open('/vela/search?q=Meridian');
  const show = screen.getByTestId('title-show-meridian');
  const movie = screen.getByTestId('title-title-1-8');
  const progress = screen.getByTestId('search-filter-progress');
  const filters = screen.getByTestId('search-filters');
  await expect(show).toBeVisible();
  await expect(movie).toBeVisible();
  expect((await setDelay(3000)).status()).toBe(200);
  let filterStatus: number | undefined;
  const observeFilter = (res: Response) => {
    const request = res.request();
    if (new URL(res.url()).pathname === '/vela/v0/search' && request.method() === 'POST'
      && request.postDataJSON()?.kind === 'show') filterStatus = res.status();
  };
  page.on('response', observeFilter);
  try {
    await filters.tap();
    await screen.getByRole('radio', 'Shows', { exact: true }).tap();
    await screen.getByRole('button', 'Done', { exact: true }).tap();
    await expect(filters).toBeFocused();
    await expect(progress).toBeVisible();
    await expect(movie).toBeVisible();
    await expect(show).toBeVisible();
    await expect(screen.getByTestId('vela-content-loader')).toBeHidden();
    expect(filterStatus).toBeUndefined();
    await expect.poll(() => filterStatus).toBe(200);
    await expect(progress).toBeHidden();
    await expect(movie).toBeHidden();
    await expect(show).toBeVisible();
    const visibleTitles = await page.locator('[data-testid^="title-"]:visible').evaluateAll(cards =>
      cards.map(card => card.getAttribute('data-testid')));
    expect(visibleTitles).toEqual(['title-show-meridian']);
    await expect(filters).toHaveAttribute('aria-label', 'Filters, 1 active');
    await filters.tap();
    await screen.getByRole('button', 'Clear all', { exact: true }).tap();
    await expect(movie).toBeVisible();
    await expect.poll(() => page.getByTestId('search-filters').getAttribute('aria-label')).toBe('Filters');
  } finally {
    page.off('response', observeFilter);
    expect((await setDelay(0)).status()).toBe(200);
  }
});
