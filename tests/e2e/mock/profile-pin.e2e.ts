import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('the fourth profile PIN digit submits once, clears on error, and allows retry', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const configure = (enabled: boolean) => browser.evaluate(async value => (await fetch('/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plexHomeProfiles: value }),
  })).status, enabled);
  expect(await configure(true)).toBe(200);

  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const attempts: string[] = [];
  let release!: () => void;
  const waitForScreenshot = new Promise<void>(resolve => { release = resolve; });
  const selectProfile = '**/vela/v0/auth/plex/profile';
  await page.route(selectProfile, async route => {
    attempts.push(route.request().postDataJSON().pin);
    if (attempts.length === 1) await waitForScreenshot;
    await route.continue();
  });
  try {
    await page.getByTestId('profile-menu').click();
    await page.getByRole('button', { name: "Who's watching?", exact: true }).click();
    await page.getByRole('button', { name: /^Demo Viewer · 1 profile/ }).click();
    await page.getByTestId('viewer-more-profiles').click();
    const dialog = screen.getByRole('dialog', 'Switch Plex Home profile');
    await expect(dialog).toBeVisible();
    await page.getByTestId('plex-profile-owner').click();
    const digits = (count: number) => page.locator(`[aria-label="${count} of 4 PIN digits entered"]`);
    for (const digit of '123') await page.getByTestId('plex-pin-' + digit).click();
    await expect.poll(() => digits(3).count()).toBe(1);
    expect(attempts).toEqual([]);
    await page.getByTestId('plex-pin-5').click();
    await expect.poll(() => attempts.slice()).toEqual(['1235']);
    await expect.poll(() => digits(4).count()).toBe(1);
    await page.keyboard.press('4');
    await page.keyboard.press('Enter');
    await app.screenshot('profile-pin-fourth-digit');
    release();
    await expect(screen.getByText('That Plex Home PIN was not accepted.', { exact: true })).toBeVisible();
    await expect.poll(() => digits(0).count()).toBe(1);
    for (const digit of '1234') await page.keyboard.press(digit);
    await expect.poll(() => attempts.slice()).toEqual(['1235', '1234']);
    await expect(dialog).toBeHidden();
    await expect(screen.getByRole('link', 'Home')).toBeVisible();
    await app.screenshot('profile-pin-unlocked');
  } finally {
    release();
    await page.unroute(selectProfile);
    expect(await configure(false)).toBe(200);
    await app.clearState();
  }
});
