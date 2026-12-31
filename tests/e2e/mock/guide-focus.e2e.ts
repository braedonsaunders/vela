import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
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
    const guideReads: { from: string | null; until: string | null; status?: number; at: number }[] = [];
    const startedAt = performance.now();
    if (process.env.VELA_E2E_PLAYWRIGHT_TRACE === '1') {
      const recordGuideRead = (address: string, status?: number) => {
        const url = new URL(address);
        if (url.pathname !== '/vela/v0/live/guide') return;
        guideReads.push({
          from: url.searchParams.get('from'), until: url.searchParams.get('until'), status,
          at: Math.round(performance.now() - startedAt),
        });
        if (guideReads.length > 48) guideReads.shift();
      };
      page.on('request', request => recordGuideRead(request.url()));
      page.on('response', response => recordGuideRead(response.url(), response.status()));
    }
    try {
      await waitForLaunchDismissal(screen);
      await page.getByRole('link', { name: 'Live TV', exact: true }).click();
      await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/live');
      const details = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
      await expect(screen.getByRole('region', 'Selected programme').getByRole('heading')).toBeVisible();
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
        const gaps: { at: number; element: string; previous: string; previousConnected: boolean }[] = [];
        const started = performance.now();
        let frame = 0;
        let previous = '';
        let previousCell: Element | null = null;
        const sample = () => {
          const focused = document.activeElement;
          const id = focused?.getAttribute('data-testid') || focused?.id || '';
          if (/^guide-(programme|gap|empty)-/.test(id)) {
            previous = id;
            previousCell = focused;
          } else if (gaps.length < 20) gaps.push({
            at: Math.round(performance.now() - started), element: id || focused?.tagName || '',
            previous, previousConnected: previousCell?.isConnected ?? false,
          });
        };
        sample();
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
      let gaps: { at: number; element: string; previous: string; previousConnected: boolean }[];
      let failedInput: { input: number; element: string } | undefined;
      try {
        const started = performance.now();
        for (let step = 0; step * 75 < 5000; step++) {
          await page.keyboard.down(direction);
          const remaining = started + (step + 1) * 75 - performance.now();
          if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
          const focused = await activeCell();
          if (!guideCell.test(focused)) {
            failedInput = { input: step + 1, element: focused };
            break;
          }
          positions.add(focused);
        }
      } finally {
        await page.keyboard.up(direction);
        gaps = await monitor.evaluate(state => state.stop());
        await monitor.dispose();
      }
      expect({ failedInput, gaps }).toEqual({ failedInput: undefined, gaps: [] });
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
    } catch (error) {
      // The action-only trace omits network resources. Keep the listing window
      // boundaries and response statuses without the query cursor or headers.
      await page.evaluate(reads => ({ guideReads: reads }), guideReads).catch(() => {});
      throw error;
    } finally {
      await page.emulateMedia({ reducedMotion: 'reduce' });
    }
  });
}

test('the header names the focused programme when its listings arrive after the key is released', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await waitForLaunchDismissal(screen);
  await page.getByRole('link', { name: 'Live TV', exact: true }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/live');
  const heading = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
  // Cinema One's listings have no gap, so wherever the key stops there is a programme to name.
  const programmes = page.getByRole('button')
    .and(page.locator('[data-testid^="guide-programme-channel-3|"]')).filter({ visible: true });
  await programmes.first().waitFor();
  await programmes.first().evaluate((cell: HTMLElement) => cell.focus({ preventScroll: true }));

  let deliver = () => {}, waiting = 0;
  const delivered = new Promise<void>(resolve => { deliver = resolve; });
  await page.route('**/live/guide?**', async route => { waiting++; await delivered; await route.continue(); });
  try {
    await page.keyboard.down('ArrowRight');
    // A busy machine moves more slowly, so the key stays down until the guide has asked for more.
    try { await expect.poll(async () => waiting, { timeout: 20_000 }).toBeGreaterThan(0); await new Promise(resolve => setTimeout(resolve, 1000)); }
    finally { await page.keyboard.up('ArrowRight'); }
    // The viewer is past the loaded listings. Let the resting guide report its place without them.
    expect(waiting).toBeGreaterThan(0);
    await new Promise(resolve => setTimeout(resolve, 1000));
    // Focus stays in the programme area, never on the channel name beside it.
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')).toMatch(/^guide-(programme|gap|empty)-/);
  } finally { deliver(); }

  await expect.poll(async () => {
    const title = (await heading.innerText()).trim();
    return page.evaluate(title => {
      const cell = document.activeElement;
      return !!title && !!cell?.getAttribute('data-testid')?.startsWith('guide-programme-') &&
        !!cell.getAttribute('aria-label')?.startsWith(`${title},`);
    }, title);
  }).toBe(true);
});
