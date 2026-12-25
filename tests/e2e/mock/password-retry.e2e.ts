import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';

test('Ether password refusal clears only the password and focuses it for retry', async ({ app, browser, screen }) => {
  await app.clearState();
  const username = screen.getByRole('textbox', 'Username');
  const password = screen.getByRole('textbox', 'Password');
  const signIn = screen.getByRole('button', 'Sign in');
  const passwordOption = screen.getByTestId('connect-use-password');
  await expect.poll(async () => await username.isVisible() || await passwordOption.isVisible(), { timeout: 45_000 }).toBe(true);
  await waitForLaunchDismissal(screen);
  if (!await username.isVisible()) await passwordOption.press('Enter');
  await expect(username).toBeVisible();
  await username.fill('demo');
  await password.fill('incorrect');
  await signIn.press('Enter');
  await expect(screen.getByText('Incorrect username or password.', { exact: true })).toBeVisible();

  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await expect.poll(() => page.getByTestId('connect-username').inputValue()).toBe('demo');
  await expect.poll(() => page.getByTestId('connect-password').inputValue()).toBe('');
  await expect.poll(() => page.getByTestId('connect-password').evaluate(element => element === document.activeElement)).toBe(true);
  await password.fill('vela');
  await signIn.press('Enter');
  await expect(screen.getByRole('navigation')).toBeVisible({ timeout: 45_000 });
});
