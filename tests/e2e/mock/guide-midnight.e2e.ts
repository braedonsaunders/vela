import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { guideScaleMinutes } from '../../../packages/skin/src/widgets/guide/geometry';
import { signInMockViewer } from './sign-in';

/** The scrolled timeline around a drawn programme, at the automatic scale of its measured width. */
async function timeline(programme: ReturnType<ReturnType<typeof runningBrowserPage>['getByTestId']>) {
  const shown = await programme.evaluate(tile => {
    let scroller = tile.parentElement;
    while (scroller && (scroller.scrollWidth <= scroller.clientWidth || getComputedStyle(scroller).overflowX !== 'auto'))
      scroller = scroller.parentElement;
    if (!scroller) return null;
    const rail = scroller.querySelector('[data-testid^="guide-rail-"]');
    return { left: scroller.scrollLeft, contentWidth: scroller.scrollWidth,
      width: scroller.getBoundingClientRect().width - (rail?.getBoundingClientRect().width ?? 0) };
  });
  return shown && { ...shown, pixelsPerMinute: shown.width / guideScaleMinutes(shown.width, 'automatic') };
}

for (const minute of [30, 92]) {
  test(`the guide lands on airing programmes at ${minute} minutes after midnight`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: 1200, height: 800 });
    const midnight = await page.evaluate(() => new Date(2026, 11, 4).getTime());
    const setFixture = (epochMinute: number) => browser.evaluate(value => fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guideMidnightEpochMinute: value }),
    }).then(response => response.ok), epochMinute);
    expect(await setFixture(midnight / 60_000)).toBe(true);
    await page.clock.setFixedTime(midnight + minute * 60_000);

    const cell = (row: number, start = midnight) => {
      const channel = `channel-${row}`;
      return page.getByTestId(`guide-programme-${channel}|${encodeURIComponent(`${channel}:${start}`)}`);
    };
    const heading = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
    const nowButton = page.getByRole('button', { name: 'Jump to now', exact: true });
    const anchorError = async () => {
      const shown = await timeline(cell(1));
      // Check that yesterday has been prepended before checking the scroll offset.
      if (!shown || shown.contentWidth + 1 < 2880 * shown.pixelsPerMinute) return Infinity;
      // Live opens with the half hour before now at the left edge.
      return Math.abs(shown.left - (1440 + Math.floor((minute - 30) / 30) * 30) * shown.pixelsPerMinute);
    };
    const onScreen = (row: number, requireFocus = false) => cell(row).evaluate((tile, requireFocus) => {
      let scroller = tile.parentElement;
      while (scroller && (scroller.scrollWidth <= scroller.clientWidth || getComputedStyle(scroller).overflowX !== 'auto'))
        scroller = scroller.parentElement;
      if (!scroller || requireFocus && document.activeElement !== tile) return false;
      const bounds = tile.getBoundingClientRect();
      const clip = scroller.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && bounds.left >= clip.left - 1 &&
        bounds.right <= clip.right + 1 && bounds.top >= clip.top - 1 && bounds.bottom <= clip.bottom + 1;
    }, requireFocus);
    try {
      await app.open('/vela/live');
      await expect.poll(anchorError).toBeLessThanOrEqual(1);
      await expect.poll(() => onScreen(1, true)).toBe(true);
      await expect.poll(() => heading.innerText()).toBe('Midnight programme 1');

      await page.keyboard.press('ArrowDown');
      await expect.poll(() => onScreen(2, true)).toBe(true);
      await expect.poll(() => heading.innerText()).toBe('Midnight programme 2');

      await page.keyboard.press('ArrowLeft');
      await expect.poll(() => heading.innerText()).toBe('Late programme 2');
      await nowButton.click();
      await expect.poll(anchorError).toBeLessThanOrEqual(1);
      await expect.poll(() => heading.innerText()).toBe('Midnight programme 2');
      await nowButton.focus();
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => onScreen(2, true)).toBe(true);

      // The first Select tunes the preview, the second opens it full screen.
      await cell(2).press('Enter');
      await page.getByRole('button', { name: 'Watch Field & Forest', exact: true }).waitFor();
      await cell(2).press('Enter');
      const closePlayer = screen.getByTestId('player-close');
      await expect(closePlayer).toBeVisible({ timeout: 45_000 });
      await closePlayer.tap();
      await expect(closePlayer).not.toBeVisible();
      await expect.poll(anchorError).toBeLessThanOrEqual(1);
      await expect.poll(() => onScreen(2)).toBe(true);
      await expect.poll(() => heading.innerText()).toBe('Midnight programme 2');
    } finally {
      expect(await setFixture(0)).toBe(true);
    }
  });
}

for (const minute of [22 * 60 + 49, 23 * 60 + 55]) {
  test(`the guide opens around now ${1440 - minute} minutes before midnight and stays there`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: 1200, height: 800 });
    const midnight = await page.evaluate(() => new Date(2026, 11, 4).getTime());
    const setFixture = (epochMinute: number) => browser.evaluate(value => fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guideMidnightEpochMinute: value }),
    }).then(response => response.ok), epochMinute);
    expect(await setFixture(midnight / 60_000 + 1440)).toBe(true);
    await page.clock.setFixedTime(midnight + minute * 60_000);
    const tomorrow = page.getByTestId(`guide-programme-channel-1|${encodeURIComponent(`channel-1:${midnight + 1440 * 60_000}`)}`);
    // The clock time at the left edge, whichever days are already in the timeline.
    const leftEdge = async () => {
      const shown = await timeline(tomorrow);
      return shown ? Math.round(shown.left / shown.pixelsPerMinute) % 1440 : -1;
    };
    const expected = Math.floor((minute - 30) / 30) * 30;
    try {
      await app.open('/vela/live');
      await expect.poll(leftEdge).toBe(expected);
      // Yesterday and tomorrow arrive after the first page: neither may move it.
      for (let i = 0; i < 6; i += 1) {
        await page.waitForTimeout(500);
        expect(await leftEdge()).toBe(expected);
      }
    } finally {
      expect(await setFixture(0)).toBe(true);
    }
  });
}

test('the guide opens on what is on now after its programme ended on another page', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1200, height: 800 });
  const noon = await page.evaluate(() => new Date(2026, 11, 4, 12).getTime());
  const setFixture = (epochMinute: number) => browser.evaluate(value => fetch('/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guideMidnightEpochMinute: value }),
  }).then(response => response.ok), epochMinute);
  // The fixture's programmes change at the minute it is given: here at noon.
  expect(await setFixture(noon / 60_000)).toBe(true);
  const heading = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
  const navigation = page.getByRole('navigation').first();
  try {
    await page.clock.setFixedTime(noon - 5 * 60_000);
    await app.open('/vela/live');
    await expect.poll(() => heading.innerText()).toBe('Late programme 1');
    await navigation.getByRole('link', { name: 'Home', exact: true }).click();
    await expect.poll(() => heading.count()).toBe(0);
    await page.clock.setFixedTime(noon + 3 * 60_000);
    await navigation.getByRole('link', { name: 'Live TV', exact: true }).click();
    await expect.poll(() => heading.innerText()).toBe('Midnight programme 1');
    // It stays there: neither the clock's first tick nor new listings put the ended programme back.
    for (let i = 0; i < 4; i += 1) {
      await page.waitForTimeout(500);
      expect(await heading.innerText()).toBe('Midnight programme 1');
    }
  } finally {
    expect(await setFixture(0)).toBe(true);
  }
});
