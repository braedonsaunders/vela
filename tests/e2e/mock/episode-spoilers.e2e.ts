import { test } from '@e2e-dev/web';
import { expect, type Screen } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';
import { choiceIn, leaveSettings, openSettings } from './settings-controls';

async function hideSpoilers(screen: Screen) {
  await openSettings(screen);
  for (const field of ['stills', 'summaries', 'names']) {
    const group = `Hide unwatched episode ${field}`;
    await expect(choiceIn(screen, group, 'Off')).toHaveAttribute('aria-checked', 'true');
    const on = choiceIn(screen, group, 'On');
    await on.press('Enter');
    await expect(on).toHaveAttribute('aria-checked', 'true');
  }
  await leaveSettings(screen);
}

test('Episode rows keep watched and resumed metadata and remember the three spoiler choices', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const path = '/vela/title/season-meridian-2';
  const summary = 'At a remote coastal weather station, a new team maps the strange rhythms of an isolated island.';
  await app.open(path);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const row = (episode: number) => page.getByTestId('episode-row-episode-2-' + episode);
  const opener = screen.getByTestId('episode-episode-2-3');
  await expect(opener).toHaveAttribute('aria-label', /^Open Pressure Drop/);
  await expect.poll(async () => (await row(3).locator('img').count()) > 0).toBe(true);
  await expect.poll(() => row(3).getByText(summary, { exact: true }).count()).toBe(1);

  await app.open('/vela/');
  await hideSpoilers(screen);
  await app.open(path);
  await browser.reload();
  await expect(opener).toHaveAttribute('aria-label', /^Open Episode 3/);
  await expect(screen.getByRole('heading', 'Episode 3', { exact: true })).toBeVisible();
  await expect(screen.getByTestId('play-episode-episode-2-3')).toHaveAttribute('aria-label', 'Play episode: Episode 3');
  expect(await row(3).locator('img').count()).toBe(0);
  expect(await row(3).getByText(summary, { exact: true }).count()).toBe(0);
  for (const [episode, name] of [[1, 'Arrival'], [2, 'The Night Watch']] as const) {
    await expect(screen.getByRole('heading', `${episode}. ${name}`, { exact: true })).toBeVisible();
    expect(await row(episode).locator('img').count()).toBeGreaterThan(0);
    expect(await row(episode).getByText(summary, { exact: true }).count()).toBe(1);
  }
  await app.open('/vela/title/episode-2-3');
  await expect(screen.getByRole('heading', 'Episode 3', { exact: true })).toBeVisible();
  await expect(screen.getByTestId('detail-summary-text')).toHaveCount(0);
  await expect.poll(() => browser.evaluate(() => document.title)).toBe('Episode 3 – Demo Server');

  await app.open('/vela/calendar');
  const event = screen.getByTestId('calendar-event-release:episode-1-3');
  await expect(event).toHaveAttribute('aria-label', /^Meridian Station, S1 · E3, Episode 3,/);
  await expect(event.getByTestId('calendar-hidden-art')).toBeVisible();
});

test('Up Next conceals the next unplayed episode through the credits and reveals it on play', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await hideSpoilers(screen);
  const ids = ['episode-1-3', 'episode-1-4'];
  const before = await browser.evaluate(async titles => Promise.all(titles.map(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  })), ids);
  try {
    await app.open('/vela/watch/episode-1-3?positionSeconds=162');
    await expect(screen.getByTestId('player-up-next-title')).toHaveText('Episode 4', { timeout: 45_000 });
    await expect(screen.getByTestId('player-up-next-summary')).toHaveCount(0);
    await expect(screen.getByTestId('player-up-next-art')).toHaveCount(0);
    await screen.getByTestId('player-up-next-play').tap();
    await expect(screen.getByText('S1 · E4 · A Distant Light', { exact: true })).toBeVisible({ timeout: 45_000 });
  } finally {
    const close = screen.getByRole('button', 'Close player');
    try {
      if (await close.isVisible()) await close.tap();
    } finally {
      await app.open('/vela/');
      expect(await browser.evaluate(async ({ before, ids }) => Promise.all(ids.map(async (id, index) =>
        (await fetch('/__admin/download-watch/' + id, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before[index]),
        })).status)), { before, ids })).toEqual([200, 200]);
    }
  }
});

test('Playlist Manager masks the visible name and entry actions for an unwatched episode', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await app.open('/vela/title/episode-2-3');
  await screen.getByTestId('detail-add-playlist').tap();
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const member = page.getByRole('checkbox', { name: /Weekend watch$/ });
  const check = member.getByText('✓', { exact: true });
  await member.waitFor();
  expect(await check.count()).toBe(0);
  await member.click();
  try {
    await check.waitFor();
    await app.open('/vela/');
    await hideSpoilers(screen);
    await app.open('/vela/playlists');
    await screen.getByRole('button', 'Open Weekend watch').tap();
    await screen.getByTestId('manage-playlist').tap();
    const dialog = page.getByRole('dialog');
    const remove = dialog.getByRole('button', { name: 'Remove Episode 3 from playlist', exact: true });
    await expect.poll(() => remove.count()).toBe(1);
    expect(await dialog.getByText('Episode 3', { exact: true }).count()).toBe(1);
    expect(await dialog.getByLabel('Reorder Episode 3').count()).toBe(1);
    expect(await dialog.getByRole('button', { name: 'Move Episode 3 up' }).count()).toBe(1);
    expect(await dialog.getByRole('button', { name: 'Remove Pressure Drop from playlist' }).count()).toBe(0);
  } finally {
    await app.open('/vela/title/episode-2-3');
    await screen.getByTestId('detail-add-playlist').tap();
    await member.waitFor();
    if (await check.isVisible()) {
      await member.click();
      await check.waitFor({ state: 'hidden' });
    }
  }
});
