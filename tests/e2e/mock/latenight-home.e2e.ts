import { expect } from 'e2e';
import { test } from '@e2e-dev/web';

test('Late Night shows an empty feed below the header and keeps Search reachable', async ({ app, browser, screen }) => {
  const setEmpty = (value: boolean) => browser.evaluate(async bootstrapEmpty => {
    const response = await fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bootstrapEmpty }),
    });
    return response.status;
  }, value);
  await app.open('/vela/');
  // The proxy serves the app shell before the mock API finishes starting.
  await expect.poll(() => browser.evaluate(async () => (await fetch('/__admin/faults')).status)).toBe(200);
  expect(await setEmpty(true)).toBe(200);
  try {
    await app.clearState();
    await screen.getByRole('button', 'Sign in with a username instead').tap();
    await screen.getByRole('textbox', 'Username').fill('demo');
    await screen.getByRole('textbox', 'Password').fill('vela');
    await screen.getByRole('button', 'Sign in').press('Enter');
    await expect(screen.getByRole('navigation')).toBeVisible({ timeout: 45_000 });
    await browser.setViewport({ width: 1280, height: 720 });
    await screen.getByTestId('profile-menu').press('Enter');
    await screen.getByTestId('skin-picker').press('Enter');
    await screen.getByRole('button', 'Late Night').press('Enter');
    await expect(screen.getByTestId('latenight-home-empty')).toBeVisible();
    await expect(screen.getByTestId('search-0')).not.toBeVisible();
    await screen.getByRole('link', 'Search', { exact: true }).tap();
    await expect(screen.getByTestId('search-0')).toBeFocused();
    await expect.poll(() => browser.evaluate(() => {
      const navigation = document.querySelector('[role="navigation"]');
      const search = document.querySelector('[data-testid="search-0"]');
      return !!navigation && !!search && search.getBoundingClientRect().top >= navigation.getBoundingClientRect().bottom;
    })).toBe(true);
  } finally {
    expect(await setEmpty(false)).toBe(200);
  }
});
