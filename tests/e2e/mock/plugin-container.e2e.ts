import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const skins = ['cinematic-doc', 'mochi', 'marquee', 'hubline', 'jellytwin', 'index', 'lounge', 'latenight', 'kids', 'broadcast'];

test('a Games platform opens its game cards at phone and tablet sizes in every skin', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const fixture = new URL('/__admin/plugin-library-search', origin);
  expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
  try {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(origin);
    await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
    await app.open('/vela/title/show-meridian');
    await expect(screen.getByRole('heading', 'Seasons', { exact: true })).toBeVisible();
    await expect(screen.getByTestId('title-surfaces')).toHaveCount(1);
    await app.open('/vela/library/games-fixture');
    await screen.getByRole('tab', 'Platforms').first().tap();
    await screen.getByTestId('title-orbit-system').first().tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/orbit-system');
    const grid = screen.getByTestId('plugin-container-items');
    const game = grid.getByTestId('title-title-1-4');
    const secondGame = grid.getByTestId('title-title-1-2');
    for (const skin of skins) {
      await page.evaluate(id => localStorage.setItem('vela.pref.skin', id), skin);
      await page.reload();
      for (const [size, width, height] of [['phone', 390, 844], ['tablet', 834, 1194]] as const) {
        await browser.setViewport({ width, height });
        await expect(screen.getByRole('heading', 'Orbit System', { exact: true }).first()).toBeVisible();
        await expect(grid).toBeVisible();
        await expect(screen.getByTestId('title-surfaces')).toHaveCount(1);
        await expect(screen.getByTestId('detail-play')).toHaveCount(0);
        await expect(screen.getByTestId('detail-download')).toHaveCount(0);
        await expect(secondGame).toHaveAttribute('href', /^\/vela\/title\/title-1-2(?:\?|$)/);
        await expect(game).toHaveAttribute('href', /^\/vela\/title\/title-1-4(?:\?|$)/);
        await expect(screen.getByText('Episodes', { exact: true })).toHaveCount(0);
        await expect(screen.getByText('Seasons', { exact: true })).toHaveCount(0);
        await expect(screen.getByTestId('season-shelf')).toHaveCount(0);
        await expect(screen.getByTestId('episode-title-1-4')).toHaveCount(0);
        await game.scrollIntoView();
        await expect(game).toBeVisible();
        await expect(secondGame).toBeVisible();
        await app.screenshot(`${skin}-${size}`);
      }
    }
    await game.tap();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/title-1-4');
  } finally {
    expect((await fetch(fixture, { method: 'DELETE' })).status).toBe(204);
    await app.clearState();
  }
});
