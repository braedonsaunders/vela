import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { choiceIn, leaveSettings, openSettings } from './settings-controls';
import { signInMockViewer } from './sign-in';

test("The launch prompt remembers its setting and waits for a viewer", async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await openSettings(screen);
  const group = "Ask who's watching when Vela opens";
  await expect(choiceIn(screen, group, 'Off')).toHaveAttribute('aria-checked', 'true');
  await choiceIn(screen, group, 'On').click();
  await expect(choiceIn(screen, group, 'On')).toHaveAttribute('aria-checked', 'true');
  await leaveSettings(screen);
  await browser.reload();
  const dialog = screen.getByRole('dialog', "Who's watching?");
  await expect(dialog).toBeVisible({ timeout: 45_000 });
  await expect(screen.getByTestId('viewer-picker-close')).not.toBeVisible();
  await expect(screen.getByTestId('viewer-add-ether')).toHaveCount(0);
  await screen.getByTestId('viewer-manage').click();
  await screen.getByTestId('viewer-picker-close').click();
  await expect(screen.getByTestId('viewer-picker-close')).toHaveCount(0);
  await screen.getByRole('button', 'Demo Viewer, Current').click();
  await expect(dialog).not.toBeVisible();
  await expect(screen.getByRole('navigation')).toBeVisible();
});

test('Returning before the idle threshold keeps the current viewer', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await screen.getByRole('button', 'Profile and appearance').click();
  await screen.getByRole('button', "Who's watching?").click();
  await screen.getByTestId('viewer-manage').click();
  await screen.getByTestId('viewer-settings').click();
  await screen.getByTestId('viewer-away-2').click();
  await expect(screen.getByTestId('viewer-away-2')).toHaveText('After 2 hours away ✓');
  await screen.getByTestId('viewer-picker-close').click();
  await screen.getByTestId('viewer-picker-close').click();
  await screen.getByTestId('viewer-picker-close').click();
  const dialog = screen.getByRole('dialog', "Who's watching?");
  const returnAfter = (elapsed: number) => browser.evaluate(ms => {
    const originalNow = Date.now;
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    const base = originalNow();
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Date.now = () => base + ms;
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      Date.now = originalNow;
      if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
      else Reflect.deleteProperty(document, 'hidden');
    }
    return null;
  }, elapsed);
  await returnAfter(3_600_000);
  await expect(dialog).not.toBeVisible();
  await returnAfter(7_200_100);
  await expect(dialog).toBeVisible();
});
