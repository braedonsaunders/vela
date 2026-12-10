import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('type-ahead keeps the first result focused as labelled sources arrive', async ({ app, browser, screen }) => {
  const faults = (enabled: boolean) => browser.evaluate(async enabled => {
    const response = await fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ typeAheadSearch: enabled, typeAheadUpdateDelayMs: enabled ? 3000 : 250 }),
    });
    return response.status;
  }, enabled);
  await app.open('/vela/');
  expect(await faults(true)).toBe(200);
  try {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const query = 'vela typeahead fixture';
    await app.open(`/vela/search?q=${encodeURIComponent(query)}`);
    await expect(screen.getByRole('textbox', 'Search your library', { exact: true })).toBeFocused();
    const local = page.getByTestId('title-title-1-1').filter({ visible: true });
    await local.waitFor();
    await local.focus();
    await expect(screen.getByTestId('title-title-1-1')).toBeFocused();

    await expect(screen.getByRole('heading', 'Description matches', { exact: true })).toBeVisible();
    await expect(screen.getByTestId('title-title-1-2').first()).toBeVisible();
    await expect(screen.getByRole('heading', 'More matches', { exact: true })).toBeVisible();
    await expect(screen.getByTestId('title-title-1-3').first()).toBeVisible();

    const order = await page.locator('[data-testid^="title-title-1-"]:visible').evaluateAll(cards =>
      cards.map(card => card.getAttribute('data-testid')));
    expect(order).toEqual(['title-title-1-2', 'title-title-1-1', 'title-title-1-3']);
    await expect(screen.getByTestId('title-title-1-1')).toBeFocused();
  } finally {
    expect(await faults(false)).toBe(200);
  }
});
