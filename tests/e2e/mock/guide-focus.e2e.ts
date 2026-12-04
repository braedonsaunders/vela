import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

for (const direction of ['ArrowDown', 'ArrowRight'] as const) {
  test(`the guide retains programme focus through a five-second ${direction} hold`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const activeCell = () => page.evaluate(() => {
      const focused = document.activeElement;
      return focused?.getAttribute('data-testid') || focused?.id || '';
    });
    const guideCell = /^guide-(programme|gap|empty)-/;
    try {
      await app.open('/vela/live');
      const title = await page.getByRole('region', { name: 'Selected programme' }).getByRole('heading').innerText();
      const first = page.locator('[data-testid^="guide-programme-channel-1|"]').filter({ hasText: title }).first();
      await first.waitFor({ state: 'visible' });
      await first.evaluate((cell: HTMLElement) => cell.focus({ preventScroll: true }));
      const initial = await activeCell();
      expect(guideCell.test(initial)).toBe(true);
      if (direction === 'ArrowDown') {
        await page.keyboard.press(direction);
        await expect.poll(async () => {
          const focused = await activeCell();
          return guideCell.test(focused) && focused !== initial;
        }).toBe(true);
      }
      const positions = new Set([await activeCell()]);
      try {
        const started = performance.now();
        for (let step = 0; step * 75 < 5000; step++) {
          await page.keyboard.down(direction);
          const remaining = started + (step + 1) * 75 - performance.now();
          if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
          const focused = await activeCell();
          expect({ input: step + 1, guideFocus: guideCell.test(focused) })
            .toEqual({ input: step + 1, guideFocus: true });
          positions.add(focused);
        }
      } finally {
        await page.keyboard.up(direction);
      }
      expect(positions.size).toBeGreaterThan(2);
      const afterHold = await activeCell();
      await page.keyboard.press(direction);
      await expect.poll(async () => {
        const focused = await activeCell();
        return guideCell.test(focused) && focused !== afterHold;
      }).toBe(true);
    } finally {
      await page.emulateMedia({ reducedMotion: 'reduce' });
    }
  });
}
