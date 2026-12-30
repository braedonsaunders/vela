import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('keeps Live TV selected and shows only channels and programmes', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const setGuideOnly = (noLiveLibrary: boolean) => fetch(new URL('/__admin/faults', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ noLiveLibrary }),
  });
  expect((await setGuideOnly(true)).status).toBe(200);
  try {
    await signInMockViewer(app, screen);
    await screen.getByRole('link', 'Search', { exact: true }).tap();

    const page = runningBrowserPage(origin);
    const library = (name: string) => page.getByRole('radio', { name, exact: true }).and(page.getByTestId('search-library'));
    const filters = screen.getByTestId('search-filters');
    const done = screen.getByRole('button', 'Done', { exact: true });
    const title = screen.getByText('A Room with Music', { exact: true });
    const field = screen.getByRole('textbox', 'Search your library', { exact: true });
    const channel = screen.getByTestId('hit-channel-channel-11');
    const hasProgrammes = async () => (await page.locator('[data-testid^="hit-programme-"]').count()) > 0;

    await field.fill('music');
    await expect(title).toBeVisible();
    await expect(channel).toBeVisible();
    await filters.tap();
    await library('Live TV').click();
    await expect.poll(() => library('Live TV').getAttribute('aria-checked')).toBe('true');
    await done.tap();
    await expect(channel).toBeVisible();
    await expect(title).not.toBeVisible();
    await expect.poll(hasProgrammes).toBe(true);
    await app.screenshot('live-tv-search');

    await field.fill('A Room with Music');
    await expect(screen.getByText('0 results for A Room with Music', { exact: true })).toBeVisible();
    await expect(title).not.toBeVisible();
    await filters.tap();
    await expect.poll(() => library('Live TV').getAttribute('aria-checked')).toBe('true');
    await library('All libraries').click();
    await done.tap();
    await expect(title).toBeVisible();
  } finally {
    expect((await setGuideOnly(false)).status).toBe(200);
  }
});

test('opens the selected channel in live playback from Search', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await screen.getByRole('link', 'Search', { exact: true }).tap();
  await screen.getByRole('textbox', 'Search your library', { exact: true }).fill('music');
  const channel = screen.getByTestId('hit-channel-channel-11');
  const playback = /\/vela\/v0\/playback$/;
  const requested: string[] = [];
  await browser.route(playback, route => {
    const { channelId } = JSON.parse(route.request.postData ?? '{}');
    if (channelId) requested.push(channelId);
    return route.continue();
  });
  try {
    await expect(channel).toBeVisible();
    await channel.press('Enter');
    await expect.poll(() => {
      return browser.url().then(url => {
        const target = new URL(url);
        return [target.pathname, target.searchParams.get('kind')];
      });
    }).toEqual(['/vela/watch/channel-11', 'channel']);
    await expect.poll(() => requested[0]).toBe('channel-11');
    await waitForVideoPlayback(browser, screen);
    await app.screenshot('search-channel-11-playing');
  } finally {
    await browser.unroute(playback);
    await app.open('/vela/');
  }
});
