import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

for (const direction of ['ltr', 'rtl'] as const) {
  test(`the ${direction} guide has one tab stop and reads in visible row order`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.clock.setFixedTime(await page.evaluate(() => new Date().setHours(12, 0, 0, 0)));
    await app.open('/vela/live');
    const grid = page.locator('.vela-guide-canvas-scroll');
    await grid.getByTestId('guide-rail-channel-1').waitFor({ timeout: 10_000 });
    await waitForLaunchDismissal(screen);
    await page.evaluate(dir => { document.documentElement.dir = dir; }, direction);
    await expect.poll(() => grid.getAttribute('dir')).toBe(direction);
    const firstProgramme = grid.locator('[data-testid^="guide-programme-channel-1|"]').first();
    await firstProgramme.focus({ timeout: 10_000 });
    const navigation = page.getByRole('link', { name: 'Live TV', exact: true });
    const navigationFocused = () => navigation.evaluate(node => node === document.activeElement);
    const current = () => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.testid ?? '');
    const rail1 = grid.getByTestId('guide-rail-channel-1');
    const rail2 = grid.getByTestId('guide-rail-channel-2');
    await page.keyboard.press('Home');
    await expect.poll(current).toBe('guide-rail-channel-1');
    expect(await rail1.ariaSnapshot()).toBe('- button "Watch World News, Favourite"');
    await page.keyboard.press('ArrowDown');
    await expect.poll(current).toBe('guide-rail-channel-2');
    await page.keyboard.press('ArrowUp');
    await expect.poll(current).toBe('guide-rail-channel-1');

    await page.keyboard.press('Tab');
    expect(await grid.evaluate(element => element.contains(document.activeElement))).toBe(false);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(current).toBe('guide-rail-channel-1');
    await expect.poll(() => grid.locator('button[tabindex="0"]').count()).toBe(1);

    await page.keyboard.press(direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
    await expect.poll(current).toMatch(/^guide-programme-channel-1\|/);
    await page.keyboard.press('Escape');
    await expect.poll(navigationFocused).toBe(true);
    await rail2.focus();
    await page.keyboard.press('Escape');
    await expect.poll(navigationFocused).toBe(true);

    const box = (await grid.boundingBox())!;
    const initial = await grid.evaluate(element => element.scrollLeft);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(direction === 'rtl' ? -215 : 215, 0);
    await expect.poll(() => grid.evaluate(element => element.scrollLeft)).toBe(initial + (direction === 'rtl' ? -215 : 215));
    await expect.poll(() => grid.evaluate((element, rtl) => {
      const buttons = [...element.querySelectorAll('button:not([aria-hidden])')];
      const frame = element.getBoundingClientRect();
      let row: DOMRect | undefined;
      let previous = 0;
      let programmes = 0;
      for (const button of buttons) {
        const rect = button.getBoundingClientRect();
        const x = rtl ? frame.right - rect.right : rect.left - frame.left;
        if (button.id.startsWith('guide-rail-')) {
          if (Math.abs(x) > 1 || row && rect.top <= row.top) return false;
          row = rect;
          previous = rect.width;
        } else {
          if (!row || rect.top < Math.max(frame.top, row.top) - 1 || x < previous - 1) return false;
          previous = x;
          programmes++;
        }
      }
      return programmes > 0;
    }, direction === 'rtl')).toBe(true);

    await page.mouse.wheel(0, box.height * 2);
    const top = page.getByTestId('guide-back-to-top');
    await top.waitFor({ timeout: 10_000 });
    await top.focus();
    await page.keyboard.press('Escape');
    await expect.poll(navigationFocused).toBe(true);
    const visibleRail = grid.locator('[data-testid^="guide-rail-"]:not([aria-hidden])').first();
    const channel = (await visibleRail.getAttribute('data-testid'))!.slice('guide-rail-'.length);
    await visibleRail.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url => url.pathname === `/vela/watch/${channel}`);
    expect(new URL(page.url()).searchParams.get('kind')).toBe('channel');
  });
}

test('a layout during a mouse drag keeps the guide where the viewer dragged it', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.clock.setFixedTime(await page.evaluate(() => new Date().setHours(12, 0, 0, 0)));
  await app.open('/vela/live');
  const grid = page.locator('.vela-guide-canvas-scroll');
  await grid.getByTestId('guide-rail-channel-1').waitFor({ timeout: 10_000 });
  const box = (await grid.boundingBox())!;
  const initial = await grid.evaluate(element => element.scrollLeft);
  await page.evaluate(() => window.addEventListener('pointermove', () => window.dispatchEvent(new Event('resize'))));
  await page.mouse.move(box.x + box.width * 0.75, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75 - 200, box.y + 25, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => grid.evaluate(element => element.scrollLeft)).toBe(initial + 200);
});

test('the guide grows its text rows with text-only zoom and keeps the rail hit target aligned', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1280, height: 820 });
  // Leave room to drag in either direction, regardless of the wall clock.
  await page.clock.setFixedTime(await page.evaluate(() => new Date().setHours(12, 0, 0, 0)));
  await app.open('/vela/live');
  const grid = page.locator('.vela-guide-canvas-scroll');
  const rail = grid.getByTestId('guide-rail-channel-1');
  await rail.waitFor({ timeout: 10_000 });
  const height = (await rail.boundingBox())!.height;
  const width = (await grid.boundingBox())!.width;
  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
    document.documentElement.style.fontSize = '200%';
  });
  await expect.poll(async () => (await rail.boundingBox())?.height ?? 0).toBe(height * 2);
  const box = (await grid.boundingBox())!;
  expect(box.width).toBe(width);
  const initial = await grid.evaluate(element => element.scrollLeft);
  await page.mouse.move(box.x + box.width * 0.25, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.25 + 200, box.y + 25, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => grid.evaluate(element => element.scrollLeft)).toBe(initial - 200);
  await expect.poll(async () => {
    const hit = await rail.boundingBox();
    return Math.abs((hit?.x ?? 0) + (hit?.width ?? 0) - box.x - box.width);
  }).toBeLessThanOrEqual(1);
  const hit = (await rail.boundingBox())!;
  await page.mouse.click(hit.x + hit.width - 20, hit.y + hit.height / 2);
  await page.waitForURL(url => url.pathname === '/vela/watch/channel-1');
  expect(new URL(page.url()).searchParams.get('kind')).toBe('channel');
});
