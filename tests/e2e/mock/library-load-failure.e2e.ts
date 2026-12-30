import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('a failed filtered library keeps its controls above the error and recovers on Retry', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await browser.setViewport({ width: 390, height: 844 });
  await app.open('/vela/library/movies?view=library');
  const filters = screen.getByTestId('library-filters').first();
  const retry = screen.getByRole('button', 'Try again', { exact: true }).first();
  const failure = screen.getByText("This library couldn't be opened.", { exact: true }).first();
  const origin = await browser.evaluate(() => location.origin);
  const page = runningBrowserPage(origin);
  const toolbar = page.getByTestId('library-toolbar').filter({ visible: true });
  const searchPrompt = async () => {
    await toolbar.getByTestId('library-search-open').click();
    const placeholder = await toolbar.getByTestId('library-search-field').getAttribute('placeholder');
    await toolbar.getByTestId('library-search-close').click();
    return placeholder;
  };
  await expect.poll(searchPrompt).toBe('Search 166 titles');
  const arm = (reads: number) => page.request.post(new URL('/__admin/faults', origin).href, { data: { libraryBrowseFailures: reads } });
  const screenshot = async (label: string, message: string) => {
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await expect.poll(() => page.getByText(message, { exact: true }).first().evaluate(element => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        if (Number(getComputedStyle(node).opacity) < 0.99) return false;
      }
      return true;
    })).toBe(true);
    await app.screenshot(label);
  };
  try {
    await filters.tap();
    expect((await arm(1)).status()).toBe(200);
    await screen.getByRole('checkbox', /Favou?rites/).tap();
    await screen.getByRole('button', 'Done', { exact: true }).tap();

    await expect(failure).toBeVisible();
    await expect(screen.getByRole('button', 'Filters, 1 active', { exact: true }).first()).toBeVisible();
    await expect.poll(searchPrompt).toBe('Search this library');
    await expect.poll(() => browser.evaluate(() => {
      const toolbar = document.querySelector('[data-testid="library-toolbar"]')?.getBoundingClientRect();
      const failure = document.getElementById('vela-library-failure')?.getBoundingClientRect();
      return !!toolbar && !!failure && toolbar.height > 0 && failure.height > 0 && toolbar.bottom <= failure.top;
    })).toBe(true);
    await screenshot('library-load-failed', "This library couldn't be opened.");

    await retry.tap();
    await expect(failure).toBeHidden();
    await expect.poll(searchPrompt).toBe('Search 1 title');
    await expect(screen.getByTestId('title-title-1-1').first()).toBeVisible();

    await app.open('/vela/library/movies?view=library&fav=true&query=NoSuchFixtureTitle');
    await expect(screen.getByText('Nothing matches these filters', { exact: true })).toBeVisible();
    await expect.poll(searchPrompt).toBe('Search 0 titles');
    await expect(retry).toBeHidden();
    await screenshot('library-empty', 'Nothing matches these filters');

    const rejected = encodeURIComponent(JSON.stringify({ favorite: true, year: 12345 }));
    await app.open(`/vela/library/movies?view=library&savedFilters=${rejected}`);
    await expect(screen.getByRole('button', 'Filters', { exact: true }).first()).toBeVisible();
    await expect.poll(searchPrompt).toBe('Search 166 titles');
    await expect(retry).toBeHidden();
  } finally {
    await arm(0);
  }
});
