import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

test('owner switches remove and restore Favorite and playlist controls in the same session', async ({ app, browser, screen }) => {
  await app.clearState();
  await screen.getByRole('button', { name: 'Sign in with a username instead', exact: true }).tap();
  await screen.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
  await screen.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
  await screen.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(screen.getByRole('heading', { name: 'Continue Watching', exact: true })).toBeVisible();
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const switches = new URL('/__admin/owner-switches', origin).href;
  const original = await (await page.request.get(switches)).json();
  const flip = async (favorites: boolean, playlists: boolean) => {
    const response = await page.request.post(switches, { data: { favorites, playlists } });
    expect(response.status()).toBe(200);
    return (await response.json()).revision as number;
  };
  // React Native Web turns visibility changes into AppState foreground events.
  const foreground = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const count = (id: string) => page.getByTestId(id).count();
  const absent = (id: string) => expect.poll(() => count(id), { timeout: 45_000 }).toBe(0);
  const shown = (id: string) => expect(screen.getByTestId(id)).toBeVisible({ timeout: 45_000 });
  const movie = '/vela/title/title-1-1';
  const track = 'track-paper-boats-1-01';
  const watch = await Promise.all(['title-1-1', track].map(async id => {
    const url = new URL('/__admin/download-watch/' + id, origin).href;
    const response = await page.request.get(url);
    expect(response.status()).toBe(200);
    return { url, original: await response.json() };
  }));
  try {
    const off = await flip(false, false);
    await app.open(movie);
    await expect(screen.getByRole('heading', { name: 'The Last Observatory', exact: true })).toBeVisible();
    await shown('detail-play');
    await absent('detail-watch-favourite');
    await absent('detail-add-playlist');
    await page.evaluate(() => document.documentElement.dataset.ownerSwitchTest = 'same-document');
    await app.screenshot('owner-switches-detail-off');

    expect(await flip(true, true)).toBe(off + 1);
    await foreground();
    await shown('detail-watch-favourite');
    await shown('detail-add-playlist');
    expect(await page.evaluate(() => document.documentElement.dataset.ownerSwitchTest)).toBe('same-document');
    await app.screenshot('owner-switches-detail-on');

    await flip(true, false);
    await screen.getByTestId('detail-add-playlist').tap();
    await absent('detail-add-playlist');
    await absent('new-playlist-name');
    await flip(true, true);
    await app.open('/vela/');
    await shown('profile-menu');
    await screen.getByTestId('profile-menu').tap();
    await shown('profile-playlists');
    const card = page.getByTestId('title-title-1-1');
    await page.keyboard.press('Escape');
    await card.click({ button: 'right' });
    await shown('card-context-favorite');
    await shown('card-context-playlist');
    await page.keyboard.press('Escape');
    await absent('card-context-menu');
    await flip(false, false);
    await card.click({ button: 'right' });
    await shown('card-context-menu');
    await absent('card-context-favorite');
    await absent('card-context-playlist');
    await page.keyboard.press('Escape');
    await screen.getByTestId('profile-menu').tap();
    await absent('profile-playlists');

    await app.open('/vela/library/music?m=title:album-paper-boats');
    await shown('music-library');
    await absent('music-new-playlist');
    await absent('music-library-liked');
    await shown('music-play');
    await absent('like-album-paper-boats');
    await flip(true, true);
    await foreground();
    await shown('music-new-playlist');
    await shown('music-library-liked');
    await shown('like-album-paper-boats');
    await shown('music-library-playlist-weekend');
    // The library's filters stand behind one button; each choice comes and goes with its switch.
    const playlistFilter = async () => {
      await screen.getByTestId('music-library-filters').tap();
      await expect(screen.getByRole('radio', { name: 'All', exact: true })).toBeVisible();
      const offered = await page.getByRole('radio', { name: 'Playlists', exact: true }).count();
      await page.keyboard.press('Escape');
      await expect(screen.getByRole('radio', { name: 'All', exact: true })).toHaveCount(0);
      return offered;
    };
    expect(await playlistFilter()).toBe(1);

    await screen.getByTestId('music-play').tap();
    await shown('now-playing-bar');
    const playerHeart = page.getByTestId('now-playing-bar').getByTestId('like-' + track);
    await expect.poll(() => playerHeart.count()).toBe(1);
    await app.screenshot('owner-switches-music-on');

    await flip(false, true);
    await foreground();
    await expect.poll(() => playerHeart.count(), { timeout: 45_000 }).toBe(0);
    await absent('like-album-paper-boats');
    await shown('music-new-playlist');
    expect(await playlistFilter()).toBe(1);
    await screen.getByTestId('music-new-playlist').tap();
    await shown('playlist-drawer');

    await flip(true, false);
    await foreground();
    await expect.poll(() => playerHeart.count(), { timeout: 45_000 }).toBe(1);
    await absent('music-new-playlist');
    await absent('playlist-drawer');
    await absent('music-library-playlist-weekend');
    // Without playlists or likes this server has nothing to filter.
    await shown('music-library');
    await absent('music-library-filters');
    await app.screenshot('owner-switches-music-playlists-off');
  } finally {
    await app.open('/vela/');
    for (const { url, original } of watch) {
      expect((await page.request.put(url, {
        headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(original),
      })).status()).toBe(200);
    }
    await flip(original.favorites, original.playlists);
  }
});
