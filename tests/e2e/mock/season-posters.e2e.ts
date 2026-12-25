import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('Season posters', () => {
  for (const [width, height] of [[1366, 844], [390, 844], [760, 360]] as const) {
    test(`opens season two and restores its poster focus at ${width}px`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await browser.setViewport({ width, height });
      await app.open('/vela/title/show-meridian');
      const page = runningBrowserPage(await browser.evaluate(() => location.origin));
      const settled = () => page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const animations = document.getAnimations().filter(animation =>
          animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
        await Promise.allSettled(animations.map(animation => animation.finished));
      });
      const focused = () => browser.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
      const first = screen.getByTestId('season-season-meridian-1');
      const second = screen.getByTestId('season-season-meridian-2');
      await expect(screen.getByRole('heading', 'Seasons', { exact: true })).toBeVisible();
      await expect(first).toBeVisible();
      await expect(screen.getByText(/^2025\s·\s24 episodes$/)).toBeVisible();
      await expect(screen.getByText(/^2026\s·\s24 episodes$/)).toBeVisible();
      await expect(screen.getByTestId('episode-episode-1-1')).toHaveCount(0);
      await settled();
      if (height < 500) {
        await expect.poll(focused).toBe('detail-play');
        const scroll = await page.getByTestId('season-shelf').evaluate(shelf => {
          const scroll = shelf.closest<HTMLElement>('[id="title-scroll-show-meridian"]')!;
          const frame = scroll.getBoundingClientRect();
          const bounds = shelf.getBoundingClientRect();
          const route = scroll.closest<HTMLElement>('[data-testid="detail-route"]')!;
          return {
            rootOverflow: getComputedStyle(route).overflowY,
            x: frame.left + frame.width / 2,
            y: frame.top + frame.height / 2,
            distance: (bounds.top + bounds.bottom - frame.top - frame.bottom) / 2,
          };
        });
        expect(scroll.rootOverflow).toBe('hidden');
        await page.mouse.move(scroll.x, scroll.y);
        await page.mouse.wheel(0, scroll.distance);
      } else {
        await page.mouse.move(width / 2, 680);
        await page.mouse.wheel(0, 470);
      }
      const shelfInFrame = () => page.getByTestId('season-shelf').evaluate(shelf => {
        const frame = shelf.closest('[data-testid="detail-frame"]')!.getBoundingClientRect();
        const bounds = shelf.getBoundingClientRect();
        return bounds.top >= frame.top - 1 && bounds.bottom <= frame.bottom + 1;
      });
      await expect.poll(shelfInFrame).toBe(true);
      if (height < 500) {
        const factsFit = await page.getByText(/^2026\s·\s24 episodes$/).evaluate(facts => facts.scrollHeight <= facts.clientHeight + 1);
        expect(factsFit).toBe(true);
      }
      await second.focus();
      await expect.poll(focused).toBe('season-season-meridian-2');
      await settled();
      await app.screenshot(`show-season-shelf-${width}`);
      await second.press('Enter');
      await expect(screen.getByRole('heading', 'Season 2', { exact: true })).toBeVisible();
      const season = page.locator('[id="title-scroll-season-meridian-2"]');
      expect(await season.getByTestId('detail-summary-text').textContent()).toBe('The team follows the signal across the island.');
      await expect(screen.getByTestId('episode-episode-2-1')).toBeVisible();
      await expect(screen.getByTestId('episode-episode-1-1')).toHaveCount(0);
      const markWatched = season.getByRole('button', { name: 'Mark show watched', exact: true });
      await markWatched.waitFor({ state: 'visible' });
      await settled();
      if (height < 500) {
        const episodesInFrame = () => season.getByRole('heading', { name: 'Episodes', exact: true }).evaluate(heading => {
          const frame = heading.closest('[data-testid="detail-frame"]')!.getBoundingClientRect();
          const bounds = heading.getBoundingClientRect();
          return bounds.top >= frame.top && bounds.bottom <= frame.bottom;
        });
        await expect.poll(episodesInFrame).toBe(true);
      }
      if (height < 500) {
        const heading = (await season.getByRole('heading', { name: 'Episodes', exact: true }).boundingBox())!;
        const watch = (await markWatched.boundingBox())!;
        expect(watch.x).toBeGreaterThanOrEqual(heading.x + heading.width);
        expect(watch.y + watch.height).toBeGreaterThan(heading.y);
        expect(watch.y).toBeLessThan(heading.y + heading.height);
      } else if (width > 390) {
        const play = (await season.getByTestId('detail-play').boundingBox())!;
        const watch = (await markWatched.boundingBox())!;
        expect(watch.x).toBeGreaterThanOrEqual(play.x + play.width);
        expect(Math.abs(watch.y + watch.height / 2 - play.y - play.height / 2)).toBeLessThanOrEqual(1);
      }
      await app.screenshot(`season-page-${width}`);
      await page.keyboard.press('Escape');
      await expect(second).toBeVisible();
      await expect.poll(focused).toBe('season-season-meridian-2');
      await expect.poll(shelfInFrame).toBe(true);
      await settled();
      await app.screenshot(`show-season-focus-restored-${width}`);
      if (width === 390) {
        const artwork = await page.getByTestId('season-shelf').locator('img').nth(1).elementHandle({ timeout: 45_000 });
        const frameFits = (gutter: number, bottom: number) => page.getByTestId('detail-frame').evaluate((frame, expected) => {
          const bounds = frame.getBoundingClientRect();
          return Math.abs(bounds.left - expected.gutter) <= 1
            && Math.abs(innerWidth - bounds.right - expected.gutter) <= 1
            && Math.abs(innerHeight - bounds.bottom - expected.bottom) <= 1;
        }, { gutter, bottom });
        for (const next of [430, 500, 620, 660, 720, 760]) {
          await browser.setViewport({ width: next, height: 360 });
        }
        await expect.poll(() => frameFits(30, 8), { timeout: 45_000 }).toBe(true);
        for (const next of [700, 660, 620, 500, width]) {
          await browser.setViewport({ width: next, height });
        }
        await expect.poll(() => frameFits(0, 0), { timeout: 45_000 }).toBe(true);
        await expect.poll(focused).toBe('season-season-meridian-2');
        expect(await artwork?.evaluate(image => image.isConnected)).toBe(true);
      }
    });
  }

  test('lists episodes on a single-season show', async ({ app, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/show-single-season');
    await expect(screen.getByTestId('episode-episode-single')).toBeVisible();
    await expect(screen.getByTestId('season-shelf')).toHaveCount(0);
  });
});
