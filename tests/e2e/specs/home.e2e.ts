import { expect, secrets } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

test.setup('Home release gate: a fresh sign-in opens Home', { sessions: ['lab-viewer'] }, async ({ app, browser, screen, session }) => {
  await app.clearState();
  // The lab offers Plex first; a username and password are the viewer's choice.
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill(secrets.get('viewerUsername'));
  await screen.getByRole('textbox', 'Password').fill(secrets.get('viewerPassword'));
  await screen.getByRole('button', 'Sign in').tap();

  await expect(screen.getByRole('navigation')).toBeVisible();
  await expect(screen.getByRole('link', 'Home')).toBeVisible();

  // Every run owns its watch-state baseline, including recovery after an interrupted prior run.
  const campus = '/vela/title/0000000000000001000e38bc2766e111';
  await app.open(campus);
  const watchAction = screen.getByTestId('detail-watch-played');
  await expect(watchAction).toBeVisible({ timeout: 30_000 });
  if (await watchAction.getAttribute('aria-label') === 'Mark unwatched') {
    await watchAction.tap();
    await expect(screen.getByRole('button', 'Mark watched')).toBeVisible();
  }

  const autoplay = screen.getByTestId('settings-screen').getByRole('radiogroup', 'Autoplay next episode');
  const autoplayOn = autoplay.getByRole('radio', 'On');
  const autoplayOff = autoplay.getByRole('radio', 'Off');
  // A fresh document can render controls before the launch cover releases keyboard input.
  const expectKeyboardReady = () => expect(screen.getByTestId('vela-launch')).toHaveCount(0, { timeout: 30_000 });
  const openPlayerSettings = async () => {
    await app.open('/vela/settings');
    await expect(autoplay).toBeVisible({ timeout: 30_000 });
    await expectKeyboardReady();
  };
  let restoreAutoplay = false;
  const restorePlayerSettings = async () => {
    if (!restoreAutoplay) return;
    await openPlayerSettings();
    await autoplayOn.press('Enter');
    await expect(autoplayOn).toHaveAttribute('aria-checked', 'true');
  };
  try {
    await openPlayerSettings();
    restoreAutoplay = await autoplayOn.getAttribute('aria-checked') === 'true';
    if (restoreAutoplay) await autoplayOff.press('Enter');
    await expect(autoplayOff).toHaveAttribute('aria-checked', 'true');

    await app.open('/vela/');
    const rowHeadings = screen.getByRole('heading', /^See all /);
    await expect(rowHeadings.first()).toBeVisible({ timeout: 30_000 });
    const rows = (await rowHeadings.allTextContents()).map(row => row.replace(/\s*›$/, ''));
    const bootstrapRows = await browser.evaluate(async () => {
      const response = await fetch('/__e2e/bootstrap-row-names');
      if (!response.ok) throw new Error(`bootstrap row capture HTTP ${response.status}`);
      return response.json() as Promise<string[]>;
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows).size).toBe(rows.length);
    const rendered = new Set(rows);
    expect(rows).toEqual(bootstrapRows.filter(row => rendered.has(row)));
    for (const row of rows) {
      await expect(screen.getByRole('link', `See all ${row}`)).toHaveCount(2);
    }

    await app.open('/vela/search?q=Campus%20Drivers');
    const result = screen.getByRole('link', 'Open Campus Drivers, 2026').first();
    await expect(result).toBeVisible({ timeout: 30_000 });
    await result.tap();
    await expect(screen.getByRole('heading', 'Campus Drivers')).toBeVisible();
    await expect(screen.getByRole('status', 'Episodes · Loading more…')).toBeHidden({ timeout: 30_000 });
    await expect(screen.getByTestId('detail-frame')).toBeVisible();
    await expect(screen.getByRole('link', 'Play S1 · E1')).toBeVisible();
    expect(await browser.evaluate(() => Math.max(
      window.scrollY,
      ...Array.from(document.querySelectorAll<HTMLElement>('[data-testid="detail-frame"] *'), element => element.scrollTop),
    ))).toBe(0);

    await app.open('/vela/watch/0000000000000001000e38bc2766e111');
    await expect(screen.getByText('S1 · E1 · Heartbreak')).toBeVisible({ timeout: 30_000 });
    const scrubber = screen.getByTestId('player-scrub');
    await expect(scrubber).toBeEnabled({ timeout: 30_000 });
    await expectKeyboardReady();
    await browser.mouse.move(720, 440);
    await scrubber.press('End');
    await expect(screen.getByText('46:02')).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByRole('heading', 'Campus Drivers')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByTestId('watch-stage')).toBeHidden();
    await app.open('/vela/');
    await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByRole('heading', 'Up Next')).toHaveCount(1, { timeout: 30_000 });
    const nextEpisode = 'Open New Girl, 2026';
    await expect(screen.getByRole('link', { name: nextEpisode, exact: true })).toHaveCount(1);
    const page = runningBrowserPage(await browser.evaluate(() => location.origin));
    const continueEpisode = page.getByRole('heading', { name: 'Continue Watching', exact: true })
      .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]')
      .getByRole('link', { name: nextEpisode, exact: true });
    await expect.poll(() => continueEpisode.isVisible()).toBe(true);

    await screen.getByRole('link', 'See all Trending Now').last().tap();
    await expect(screen.getByRole('heading', 'Trending Now')).toBeVisible({ timeout: 30_000 });
  } finally {
    try {
      await restorePlayerSettings();
    } finally {
      const close = screen.getByRole('button', 'Close player');
      if (await close.isVisible()) await close.tap();
      await app.open(campus);
      const cleanupWatchAction = screen.getByTestId('detail-watch-played');
      await expect(cleanupWatchAction).toBeVisible({ timeout: 30_000 });
      if (await cleanupWatchAction.getAttribute('aria-label') === 'Mark unwatched') await cleanupWatchAction.tap();
      await expect(cleanupWatchAction).toHaveAttribute('aria-label', 'Mark watched', { timeout: 30_000 });
    }
  }

  await session.save('lab-viewer');
});

describe('Sports release gate', { session: 'lab-viewer' }, () => {
  test('index and a live event page expose its match or leaderboard', async ({ app, screen }) => {
    await app.open('/vela/screen/sports');
    await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByRole('heading', 'Sports')).toBeVisible();
    await expect(screen.getByTestId('sports-hero')).toBeVisible();
    await screen.getByTestId('sports-hero-details').tap();

    const event = screen.getByTestId('sports-game');
    await expect(event).toBeVisible({ timeout: 30_000 });
    const match = event.getByTestId('sports-game-centre');
    const leaderboard = event.getByText(/^Leaderboard$/).first();
    await expect.poll(async () => await match.isVisible() || await leaderboard.isVisible()).toBe(true);
    if (await match.isVisible()) {
      await expect(match).toBeVisible();
    } else {
      await expect(leaderboard).toBeVisible();
    }
  });
});
