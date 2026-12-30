import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('clears Search with a pointer or keyboard', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 820, height: 1180 });
  const field = screen.getByRole('textbox', 'Search your library', { exact: true });
  const clear = screen.getByRole('button', 'Clear search', { exact: true });

  await screen.getByRole('link', 'Search', { exact: true }).tap();
  await expect(field).toBeFocused();
  await field.fill('Fast X');
  await screen.getByRole('link', 'Search', { exact: true }).tap();
  await expect(field).toHaveValue('Fast X');
  await expect(field).toBeFocused();
  for (const query of ['Presto', 'Shrek 2']) {
    await clear.tap();
    await page.keyboard.type(query);
    await expect(field).toHaveValue(query);
    await expect(field).toBeFocused();
    await expect.poll(() => page.getByRole('heading', { name: `Results for “${query}”`, exact: true }).count()).toBe(1);
  }

  await clear.tap();
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await page.keyboard.type('Shrek 2');
  await expect(field).toHaveValue('Shrek 2');

  await page.getByRole('textbox', { name: 'Search your library', exact: true }).blur();
  await expect(field).not.toBeFocused();
  await clear.tap();
  await expect(field).toHaveValue('');

  await field.fill('Fast X');
  await page.keyboard.press('Tab');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('');

  await field.fill('Fast X');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('');
});
