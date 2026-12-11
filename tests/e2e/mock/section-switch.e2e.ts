import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

const switchTimeoutMs = 15_000;
const bootstrapPath = /\/vela\/v0\/bootstrap(?:\?|$)/;
type Page = ReturnType<typeof runningBrowserPage>;
type SwitchFrames = {
  homeSelectedAtCommit?: boolean;
  cachedContentAtCommit?: boolean;
  outgoingHiddenAtCommit?: boolean;
  blankFrame: boolean;
  showedSkeleton: boolean;
  settled: boolean;
};

async function expectHomeSwitch(page: Page, { cached = false } = {}) {
  const home = page.getByRole('link', { name: 'Home', exact: true });
  const calendar = page.getByRole('link', { name: 'Calendar', exact: true });
  expect(await calendar.getAttribute('aria-current')).toBe('page');
  await calendar.focus();
  const homeFocused = () => home.evaluate(node => node === document.activeElement);
  for (let tab = 0; tab < 20 && !await homeFocused(); tab++) {
    await page.keyboard.press('Shift+Tab');
  }
  expect(await homeFocused()).toBe(true);

  // Sample the outgoing and incoming scenes together. Cached Home stays mounted
  // while hidden, so DOM presence alone cannot tell us what a frame shows.
  const measurement = await page.evaluateHandle(timeout => ({
    result: new Promise<SwitchFrames>(resolve => {
      const result: SwitchFrames = { blankFrame: false, showedSkeleton: false, settled: false };
      const visible = (element: Element | undefined | null) => {
        if (!element?.getBoundingClientRect().width) return false;
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor);
          if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
        }
        return true;
      };
      const onScreen = (element: Element | undefined | null) => {
        const bounds = element?.getBoundingClientRect();
        return !!bounds && bounds.height > 0 && bounds.bottom > 0 && bounds.top < innerHeight
          && bounds.right > 0 && bounds.left < innerWidth;
      };
      let frame = 0;
      const finish = () => {
        cancelAnimationFrame(frame);
        window.removeEventListener('keydown', onKey, true);
        clearTimeout(timer);
        resolve(result);
      };
      const timer = window.setTimeout(finish, timeout);
      function sample() {
        const scene = document.querySelector('[data-testid="section-home:home"]');
        const headings = [...(scene?.querySelectorAll('[role="heading"], h1, h2') ?? [])];
        const hero = headings.find(node => node.textContent === 'The Last Observatory');
        const shelf = headings.find(node => node.textContent === 'Continue Watching');
        const skeleton = scene?.querySelector('[data-testid="section-skeleton"]');
        const calendar = document.querySelector('[data-testid="calendar-week"]');
        const cachedContentVisible = visible(hero) && visible(shelf);
        const skeletonVisible = visible(skeleton);
        const calendarVisible = visible(calendar);
        // The selection drives the underline. It must already target Home when
        // Home first takes over as the interactive section, even on a cold visit.
        if (scene && getComputedStyle(scene).pointerEvents !== 'none') {
          result.homeSelectedAtCommit ??= !!document.querySelector('[aria-current="page"][aria-label="Home"]');
          result.cachedContentAtCommit ??= cachedContentVisible;
          const departing = calendar?.closest('[data-testid^="section-"]');
          result.outgoingHiddenAtCommit ??= departing?.getAttribute('aria-hidden') === 'true' && departing.hasAttribute('inert');
        }
        result.blankFrame ||= ![hero, shelf, skeleton, calendar].some(node => onScreen(node) && visible(node));
        result.showedSkeleton ||= skeletonVisible;
        result.settled = cachedContentVisible && onScreen(hero) && !calendarVisible;
        if (result.settled) finish();
        else frame = requestAnimationFrame(sample);
      }
      function onKey(event: KeyboardEvent) {
        if (event.key !== 'Enter') return;
        window.removeEventListener('keydown', onKey, true);
        frame = requestAnimationFrame(sample);
      }
      window.addEventListener('keydown', onKey, true);
    }),
  }), switchTimeoutMs);
  try {
    await page.keyboard.press('Enter');
    const frames = await measurement.evaluate(handle => handle.result);
    expect(frames.homeSelectedAtCommit).toBe(true);
    expect(frames.outgoingHiddenAtCommit).toBe(true);
    expect(frames.blankFrame).toBe(false);
    expect(frames.settled).toBe(true);
    if (cached) {
      expect(frames.cachedContentAtCommit).toBe(true);
      expect(frames.showedSkeleton).toBe(false);
    }
    expect(await home.getAttribute('aria-current')).toBe('page');
    expect(await calendar.getAttribute('aria-current')).toBeNull();
  } finally {
    await measurement.dispose();
  }
}

test('Calendar Week returns to cached Home while bootstrap revalidates', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await signInMockViewer(app, screen);
  const origin = await browser.evaluate(() => location.origin);
  const page = runningBrowserPage(origin);
  const allowRefresh = Promise.withResolvers<void>();
  try {
    await expect(screen.getByRole('heading', 'Continue Watching')).toBeVisible();
    await waitForLaunchDismissal(screen);
    await page.getByRole('link', { name: 'Calendar', exact: true }).press('Enter');
    await expect(screen.getByTestId('calendar-week')).toBeVisible();
    // Age Home past the ambient refresh spacing without leaving the browser idle.
    await page.clock.setFixedTime(new Date(Date.now() + 61_000));
    await page.route(bootstrapPath, async route => {
      await allowRefresh.promise;
      await route.continue();
    });
    await expectHomeSwitch(page, { cached: true });
    const bootstrap = page.waitForResponse(response => bootstrapPath.test(response.url()), { timeout: switchTimeoutMs });
    // Release only after the switch assertions. The response then proves Home
    // did revalidate, and the result above proves it could paint independently.
    allowRefresh.resolve();
    expect((await bootstrap).status()).toBe(200);
  } finally {
    allowRefresh.resolve();
    await page.unrouteAll({ behavior: 'wait' });
    await app.clearState();
  }
});

test('opening Home for the first time from Calendar Week keeps the section visible', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await signInMockViewer(app, screen);
  try {
    await app.open('/vela/calendar');
    await expect(screen.getByTestId('calendar-week')).toBeVisible();
    await waitForLaunchDismissal(screen);
    const page = runningBrowserPage(await browser.evaluate(() => location.origin));
    expect(await page.getByTestId('section-home:home').count()).toBe(0);
    await expectHomeSwitch(page);
  } finally {
    await app.clearState();
  }
});
