import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { signInMockViewer } from './sign-in';

test("The launch prompt remembers its setting and waits for a viewer", async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await screen.getByRole('button', 'Profile and appearance').click();
  await screen.getByRole('button', "Who's watching?").click();
  await screen.getByTestId('viewer-settings').click();
  const setting = screen.getByTestId('viewer-ask-on-open');
  await expect(setting).toHaveText("Ask who's watching when Vela opens · Off");
  await setting.click();
  await expect(setting).toHaveText("Ask who's watching when Vela opens · On");
  await browser.reload();
  const dialog = screen.getByRole('dialog', "Who's watching?");
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByTestId('viewer-picker-close')).not.toBeVisible();
  await screen.getByRole('button', 'Demo Viewer · 1 profile ✓').click();
  await expect(dialog).not.toBeVisible();
  await expect(screen.getByRole('navigation')).toBeVisible();
});
