import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { signInMockViewer } from './sign-in';

test("Who's watching keeps a second Ether account and switches without signing in again", async ({ app, screen }) => {
  await signInMockViewer(app, screen);
  const menu = screen.getByRole('button', 'Profile and appearance');
  const picker = screen.getByRole('dialog', "Who's watching?");
  const open = async () => {
    await menu.click();
    await screen.getByTestId('switch-profile').first().click();
    await expect(picker).toBeVisible();
  };
  await open();
  await expect(screen.getByRole('button', 'Demo Viewer · 1 profile ✓')).toBeVisible();
  await screen.getByTestId('viewer-add-ether').click();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('second-viewer');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByRole('navigation')).toBeVisible({ timeout: 30_000 });
  await open();
  await expect(screen.getByRole('button', 'Second Viewer · 1 profile ✓')).toBeVisible();
  await screen.getByRole('button', 'Demo Viewer · 1 profile').click();
  await expect(picker).not.toBeVisible();
  await open();
  await expect(screen.getByRole('button', 'Demo Viewer · 1 profile ✓')).toBeVisible();
  await screen.getByRole('button', 'Remove Second Viewer').click();
  await screen.getByTestId('viewer-remove-confirm').click();
  await expect(screen.getByRole('button', 'Second Viewer · 1 profile')).not.toBeVisible();
  await expect(screen.getByRole('button', 'Demo Viewer · 1 profile ✓')).toBeVisible();
});

test('selecting the checked viewer abandons a failed add-account sign-in', async ({ app, screen }) => {
  await signInMockViewer(app, screen);
  const menu = screen.getByRole('button', 'Profile and appearance');
  await menu.click();
  await screen.getByTestId('switch-profile').first().click();
  await screen.getByTestId('viewer-add-ether').click();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('wrong-password');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByText('Incorrect username or password.')).toBeVisible();

  await screen.getByTestId('auth-viewer-picker').click();
  const picker = screen.getByRole('dialog', "Who's watching?");
  await expect(picker).toBeVisible();
  await picker.getByRole('button', 'Demo Viewer · 1 profile ✓').press('Enter');
  await expect(picker).not.toBeVisible();
  await expect(screen.getByTestId('auth-viewer-picker')).not.toBeVisible();
  await expect(screen.getByRole('navigation')).toBeVisible();
  await expect(screen.getByRole('link', 'Home')).toBeVisible();
});
