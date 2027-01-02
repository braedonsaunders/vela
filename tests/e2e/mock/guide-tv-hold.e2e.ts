import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

test('a held key in the TV guide acts while it is still down, and its panels use the height under the menu', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const url = new URL(await browser.url());
  const page = runningBrowserPage(url.origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => Object.assign(window, { __VELA_WEB_APP_HOST__: {
    name: 'Test TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
    externalAuthPopup: false, nativeVideoCodecs: [], exit() {},
  } }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await app.open('/vela/');
  await screen.getByTestId('connect-address-open').tap();
  await screen.getByRole('textbox', 'Server address').fill(url.origin);
  await screen.getByTestId('connect-continue').tap();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });
  await app.open('/vela/live');

  const path = () => new URL(page.url()).pathname;
  const panel = page.getByTestId('live-tv-panel');
  // The grid's own buttons lie over its canvas.
  const inGuide = () => page.evaluate(() => {
    let box = document.activeElement?.tagName === 'BUTTON' ? document.activeElement.parentElement : null;
    for (let up = 0; box && up < 4; up++, box = box.parentElement) if (box.querySelector(':scope > canvas')) return true;
    return false;
  });
  await expect.poll(inGuide, { timeout: 45_000 }).toBe(true);

  // OK held: the programme's choices open before the release, which then picks none of them.
  await page.keyboard.down('Enter');
  await expect.poll(() => panel.count()).toBe(1);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.waitForTimeout(300);
  expect(await panel.count()).toBe(1);
  expect(path()).toBe('/vela/live');
  const box = (await panel.boundingBox())!;
  const days = (await page.getByTestId('guide-page').boundingBox())!;
  expect(box.y).toBeLessThan(200);
  expect(Math.round(box.y + box.height)).toBe(Math.round(days.y + days.height));
  if (process.env.VELA_SHOT) await page.screenshot({ path: `${process.env.VELA_SHOT}-options.png` });
  await page.keyboard.press('Escape');
  await expect.poll(() => panel.count()).toBe(0);

  // The remote's options button opens the same menu and closes it again.
  await expect.poll(inGuide).toBe(true);
  await page.keyboard.press('ContextMenu');
  await expect.poll(() => panel.count()).toBe(1);
  await expect.poll(() => panel.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('ContextMenu');
  await expect.poll(() => panel.count()).toBe(0);

  // Left on what is on now opens the groups, once the guide has the remote again.
  await expect.poll(inGuide).toBe(true);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => panel.count()).toBe(1);
  expect(Math.round((await panel.boundingBox())!.y)).toBe(Math.round(box.y));
  if (process.env.VELA_SHOT) await page.screenshot({ path: `${process.env.VELA_SHOT}-groups.png` });
  await page.keyboard.press('Escape');
  await expect.poll(() => panel.count()).toBe(0);

  // A short OK plays the channel in the preview.
  await expect.poll(inGuide).toBe(true);
  await page.keyboard.press('Enter');
  // Back held over a playing preview: full screen before the release, which then does not leave it.
  await page.getByTestId('guide-preview-mute').waitFor({ state: 'visible', timeout: 45_000 });
  await page.keyboard.down('Escape');
  await expect.poll(path).toMatch(/^\/vela\/watch\//);
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await page.waitForTimeout(500);
  expect(path()).toMatch(/^\/vela\/watch\//);

  // With motion on the panel slides in, and no browser gives focus to what is still hidden: it has the remote all the same.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.open('/vela/live');
  await expect.poll(inGuide, { timeout: 45_000 }).toBe(true);
  const row = () => page.evaluate(() => document.activeElement?.id);
  await page.keyboard.press('ContextMenu');
  await expect.poll(row).toBe('guide-rail-watch');
  await page.keyboard.press('ArrowDown');
  await expect.poll(row).not.toBe('guide-rail-watch');
  // Only the row with the remote is filled.
  await expect.poll(() => panel.getByTestId('live-tv-panel-row').evaluateAll(rows =>
    rows.filter(each => getComputedStyle(each).backgroundColor !== 'rgba(0, 0, 0, 0)').map(each => each.id === document.activeElement?.id))).toEqual([true]);

  // Live TV chosen a second time hands the remote to the guide kept from the first visit.
  await page.keyboard.press('Escape');
  await expect.poll(() => panel.count()).toBe(0);
  await expect.poll(inGuide).toBe(true);
  for (let visit = 0; visit < 2; visit++) {
    const home = page.getByRole('link', { name: 'Home', exact: true });
    await home.focus();
    await page.keyboard.press('Enter');
    await expect.poll(path).toMatch(/^\/vela\/?$/);
    const live = page.getByRole('link', { name: 'Live TV', exact: true });
    await live.focus();
    await page.keyboard.press('Enter');
    await expect.poll(path).toBe('/vela/live');
    await expect.poll(inGuide, { timeout: 10_000 }).toBe(true);
  }
});
