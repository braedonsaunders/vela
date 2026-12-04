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
      const details = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
      const title = await details.innerText();
      const programmes = page.getByRole('button')
        .and(page.locator('[data-testid^="guide-programme-"]')).filter({ visible: true });
      await programmes.first().waitFor();
      // The clock can land in a schedule gap, where the heading is a channel name.
      const selected = programmes.and(page.getByRole('button', { name: title }));
      const first = await selected.count() ? selected.first() : programmes.first();
      await first.evaluate((cell: HTMLElement) => cell.focus({ preventScroll: true }));
      const initial = await activeCell();
      expect(guideCell.test(initial)).toBe(true);
      if (process.env.VELA_MOCK_GUIDE_SCALE === '1000')
        expect(initial.startsWith('guide-programme-scale-')).toBe(true);
      if (direction === 'ArrowDown') {
        await page.keyboard.press(direction);
        await expect.poll(async () => {
          const focused = await activeCell();
          return guideCell.test(focused) && focused !== initial;
        }).toBe(true);
      }
      const positions = new Set([await activeCell()]);
      const monitor = await page.evaluateHandle(() => {
        const gaps: { at: number; element: string }[] = [];
        const started = performance.now();
        let frame = 0;
        const sample = () => {
          const focused = document.activeElement;
          const id = focused?.getAttribute('data-testid') || focused?.id || '';
          if (!/^guide-(programme|gap|empty)-/.test(id) && gaps.length < 20)
            gaps.push({ at: Math.round(performance.now() - started), element: id || focused?.tagName || '' });
        };
        const nextFrame = () => { sample(); frame = requestAnimationFrame(nextFrame); };
        const afterBlur = () => queueMicrotask(sample);
        const mutation = new MutationObserver(sample);
        mutation.observe(document.body, { childList: true, subtree: true });
        document.addEventListener('focusout', afterBlur, true);
        frame = requestAnimationFrame(nextFrame);
        return {
          stop() {
            cancelAnimationFrame(frame);
            mutation.disconnect();
            document.removeEventListener('focusout', afterBlur, true);
            return gaps;
          },
        };
      });
      let gaps: { at: number; element: string }[];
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
        gaps = await monitor.evaluate(state => state.stop());
        await monitor.dispose();
      }
      expect(gaps).toEqual([]);
      expect(positions.size).toBeGreaterThan(2);
      let afterHold = '';
      let stableSince = 0;
      await expect.poll(async () => {
        const { cell, label, title } = await details.evaluate(heading => {
          const focused = document.activeElement;
          return {
            cell: focused?.getAttribute('data-testid') || focused?.id || '',
            label: focused?.getAttribute('aria-label') || '',
            title: heading.textContent?.trim() || '',
          };
        });
        // A pending last repeat can land after key-up, including on a listings gap.
        const matches = guideCell.test(cell) && title && (cell.startsWith('guide-programme-')
          ? label.startsWith(`${title},`) : label.endsWith(`Watch ${title}`));
        if (!matches) { afterHold = ''; return false; }
        if (afterHold !== cell) { afterHold = cell; stableSince = Date.now(); }
        return Date.now() - stableSince >= 250;
      }).toBe(true);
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
