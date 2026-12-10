import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('A closing Calendar sheet immediately hands Tab and Escape to the sheet below', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await browser.setViewport({ width: 390, height: 844 });
  await app.open('/vela/calendar');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  const day = page.getByTestId('calendar-month').locator('[role="button"][data-testid^="calendar-day-"]').first();
  await day.waitFor();
  await page.getByTestId('calendar-filter-menu').click();
  const filter = page.getByTestId('calendar-filter-sheet');
  await filter.waitFor();
  // Open the day as if its request arrived while the filters were already open.
  await day.evaluate(node => (node as HTMLElement).click());
  const closeDay = page.getByRole('button', { name: 'Close day' });
  await closeDay.waitFor();
  const time = new Date();
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
  await page.keyboard.press('Escape');
  expect(await closeDay.count()).toBe(0);
  expect(await filter.evaluate(node => [...document.querySelectorAll('[aria-modal="true"]')]
    .filter(layer => !layer.contains(node) && !node.contains(layer)).length)).toBe(0);
  await page.keyboard.press('Tab');
  expect(await filter.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(screen.getByTestId('calendar-filter-sheet')).toBeHidden();
});

describe('Viewer Calendar', () => {
  test('starts in Week, uses an inline Month grid and day sheet, and opens title detail', async ({ app, browser, screen }) => {
    await browser.setViewport({ width: 1920, height: 1080 });
    await signInMockViewer(app, screen);
    await screen.getByRole('link', 'Calendar').tap();
    await expect(screen.getByTestId('calendar')).toBeVisible();
    const eventId = 'calendar-event-release:episode-1-3';
    const event = screen.getByTestId(eventId);
    const week = screen.getByTestId('calendar-week');
    const month = screen.getByTestId('calendar-month');
    const period = screen.getByTestId('calendar-period');
    const origin = await browser.evaluate(() => location.origin);
    const page = runningBrowserPage(origin);
    const toolbar = page.getByTestId('calendar-toolbar');
    const expectClearOfTopBar = async () => {
      const toolbarBounds = (await toolbar.boundingBox())!;
      const profileBounds = (await page.getByTestId('profile-menu').boundingBox())!;
      expect(toolbarBounds.y).toBeGreaterThanOrEqual(profileBounds.y + profileBounds.height + 4);
    };
    const capture = async (name: string) => {
      const directory = process.env.VELA_CALENDAR_SCREENSHOTS;
      if (!directory) return;
      if (name === 'title') await page.waitForTimeout(800);
      await page.screenshot({ animations: 'disabled', path: `${directory}/${page.context().browser()?.browserType().name()}-${name}.png` });
    };
    const flags = `${origin}/__admin/calendar`;
    const previous = await (await fetch(flags)).json();
    const set = (change: unknown) => fetch(flags, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
    });
    try {
      await expect(week).toBeVisible();
      await expect(month).not.toBeVisible();
      await expect(event).toBeVisible();
      await browser.setViewport({ width: 2560, height: 1080 });
      const poster = page.getByTestId(eventId).locator('img');
      await expect.poll(() => poster.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(480);
      await browser.setViewport({ width: 1920, height: 1080 });
      await expect(screen.getByTestId('calendar-day-sheet')).not.toBeVisible();
      await expectClearOfTopBar();
      const periodText = await page.getByTestId('calendar-period').textContent();
      expect(periodText).toContain(' – ');
      const weekDays = page.getByTestId('calendar-week').locator('[data-testid^="calendar-day-"]');
      expect(await weekDays.count()).toBe(7);
      expect(await weekDays.evaluateAll(days => days.every(day =>
        !!day.querySelector('[data-testid^="calendar-event-"]') === !!day.querySelector('[data-testid="calendar-events"]')))).toBe(true);
      const dayId = await page.getByTestId(eventId).evaluate(element => element.closest('[data-testid^="calendar-day-"]')!.getAttribute('data-testid'));
      await capture('week');

      await screen.getByRole('button', 'Next period').tap();
      await expect(event).not.toBeVisible();
      await screen.getByRole('button', 'Today').tap();
      await expect(period).toHaveText(periodText!);
      await expect(event).toBeVisible();
      await set({ calendarEmptyPicks: true });
      await screen.getByRole('button', 'Picks').tap();
      await expect(screen.getByText('No picks for these dates yet. Check All for releases from your list.')).toBeVisible();
      await screen.getByRole('button', 'My shows').tap();
      await expect(event).toBeVisible();

      await screen.getByRole('button', 'Month').tap();
      await expect(month).toBeVisible();
      await expect(week).not.toBeVisible();
      await expect(event).not.toBeVisible();
      await expect(screen.getByTestId('calendar-chip-release:episode-1-3')).toBeVisible();
      await expectClearOfTopBar();
      await capture('month');
      await set({ calendarEmptyPicks: false });
      await screen.getByRole('button', 'All').tap();
      await expect(screen.getByTestId('calendar-chip-release:title-1-4')).toBeVisible();
      const grid = page.getByTestId('calendar-month');
      const gridTop = (await grid.boundingBox())!.y;
      const weekCount = await grid.locator(':scope > div').count();
      await browser.setViewport({ width: 1440, height: Math.round(gridTop + weekCount * 96 + 8) });
      const overflowId = dayId!.replace('calendar-day-', 'calendar-more-');
      const dayCell = page.getByTestId(overflowId).locator('../..');
      await expect.poll(async () => (await page.getByTestId(overflowId).textContent())?.trim()).toBe('+1');
      expect(await dayCell.locator('[data-testid^="calendar-chip-"]').count()).toBe(1);
      await screen.getByTestId(overflowId).tap();
      await expect(screen.getByTestId('calendar-day-sheet')).toBeVisible();
      await expect(screen.getByTestId('calendar-event-release:title-1-4')).toBeVisible();
      await screen.getByRole('button', 'Close day').tap();
      await expect(screen.getByTestId('calendar-day-sheet')).not.toBeVisible();
      await browser.setViewport({ width: 1440, height: 900 });
      await screen.getByTestId(dayId!).tap();
      await expect(screen.getByTestId('calendar-day-sheet')).toBeVisible();
      await expect(event).toBeVisible();
      await capture('day-sheet');
      await event.tap();
      await expect.poll(() => browser.evaluate(() => new URL(location.href).pathname)).toBe('/vela/title/show-meridian');
      await expect(screen.getByTestId('calendar-day-sheet')).not.toBeVisible();
      await expect(screen.getByTestId('detail-frame')).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.title)).toBe('Meridian Station – Demo Server');
      await capture('title');

      await browser.setViewport({ width: 390, height: 844 });
      await app.open('/vela/calendar');
      await expect(month).toBeVisible();
      await expect(screen.getByTestId('calendar-chip-release:episode-1-3')).toBeVisible();
      const monthTitle = page.getByTestId('calendar-chip-release:episode-1-3').getByTestId('calendar-title-lines');
      expect(await monthTitle.locator(':scope > div').allTextContents()).toEqual(['Meridian', 'Station']);
      await capture('phone-month');
      await screen.getByRole('button', 'Week').tap();
      await expect(week).toBeVisible();
      await expect(event).toBeVisible();
      await expectClearOfTopBar();
      const menu = page.getByTestId('calendar-filter-menu');
      expect(await menu.getAttribute('aria-label')).toBe('Filter, All');
      const toolbarBounds = (await toolbar.boundingBox())!;
      for (const control of await toolbar.getByRole('button').all()) {
        const bounds = (await control.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(toolbarBounds.x);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(toolbarBounds.x + toolbarBounds.width + 1);
      }
      const title = page.getByTestId(eventId).getByTestId('calendar-title-lines');
      expect(await title.locator(':scope > div').allTextContents()).toEqual(['Meridian', 'Station']);
      const observatoryEvent = page.getByTestId('calendar-week').getByRole('button', { name: /^The Last Observatory/ });
      // The fixture dates this release tomorrow, which on the week's last day is next week.
      const nextWeek = await observatoryEvent.count() === 0;
      if (nextWeek) {
        await screen.getByRole('button', 'Next period').tap();
        await expect.poll(() => observatoryEvent.count()).toBe(1);
      }
      const observatory = observatoryEvent.getByTestId('calendar-title-lines').locator(':scope > div');
      expect(await observatory.allTextContents()).toEqual(['The', 'Last…']);
      expect(await observatory.evaluateAll(lines => lines.every(line => line.scrollWidth <= line.clientWidth + 1))).toBe(true);
      if (nextWeek) {
        await screen.getByRole('button', 'Today').tap();
        await expect(event).toBeVisible();
      }
      await capture('phone-week');
      await menu.click();
      await expect(screen.getByTestId('calendar-filter-sheet')).toBeVisible();
      await screen.getByRole('button', 'Picks').tap();
      await expect(screen.getByTestId('calendar-filter-sheet')).not.toBeVisible();
      expect(await menu.getAttribute('aria-label')).toBe('Filter, Picks');
      await menu.click();
      await screen.getByRole('button', 'All').tap();
      await expect(event).toBeVisible();
      await browser.setViewport({ width: 1440, height: 900 });
      await app.open('/vela/calendar');
      await expect(period).toHaveText(periodText!);

      await set({ calendarDisabled: true });
      await expect.poll(() => browser.evaluate(() => location.pathname), { timeout: 35_000 }).toBe('/vela/');
      await expect(screen.getByRole('link', 'Calendar')).not.toBeVisible();
      await set({ calendarDisabled: false });
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(screen.getByRole('link', 'Calendar')).toBeVisible({ timeout: 35_000 });
    } finally {
      await set(previous);
      await app.clearState();
    }
  });
});
