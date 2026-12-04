import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('Games', () => {
  test('Escape after GBA gameplay keeps the menu and the paused frame visible', async ({ app, browser, screen }) => {
    test.skip(!process.env.VELA_MOCK_GAMES_PLUGIN, 'Requires the verified Ether Games plugin package');
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const admin = new URL('/__admin/games', origin);
    await fetch(admin, { method: 'DELETE' });
    expect((await fetch(admin, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/title/mock-gba-signal');
      const play = screen.getByTestId('detail-play');
      await play.tap();
      const frame = page.getByTestId('interactive-display-frame').contentFrame();
      const start = frame.getByRole('button', { name: 'Start Game', exact: true });
      await start.waitFor({ timeout: 90_000 });
      await page.getByTestId('interactive-status').waitFor({ state: 'hidden' });
      await start.click();
      await expect(screen.getByRole('button', 'App menu')).toBeVisible({ timeout: 30_000 });
      const canvas = frame.locator('.ejs_canvas');
      const colour = async () => {
        const png = (await canvas.screenshot()).toString('base64');
        return page.evaluate(async base64 => {
          const bytes = Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const sample = document.createElement('canvas');
          sample.width = sample.height = 1;
          const ctx = sample.getContext('2d')!;
          ctx.drawImage(bitmap, Math.round(bitmap.width / 4), Math.round(bitmap.height / 4), 1, 1, 0, 0, 1, 1);
          bitmap.close();
          const [red, green] = ctx.getImageData(0, 0, 1, 1).data;
          return red! > green! + 60 ? 'pink' : green! > red! + 60 ? 'teal' : 'other';
        }, png);
      };
      await expect.poll(colour).toBe('pink');
      await page.keyboard.press('Enter', { delay: 300 });
      await expect.poll(colour).toBe('teal');
      await page.keyboard.press('Escape');
      await expect(screen.getByTestId('interactive-menu')).toBeVisible();
      await screen.getByRole('button', 'Pause').tap();
      await expect(screen.getByRole('button', 'Resume')).toBeVisible();
      expect(await colour()).toBe('teal');
      await screen.getByRole('button', 'Quit app').tap();
      await expect(play).toBeVisible();
    } finally {
      await fetch(admin, { method: 'DELETE' });
    }
  });

  test('launches a homebrew cartridge and restores the viewer’s saved state', async ({ app, browser, screen }) => {
    test.skip(!process.env.VELA_MOCK_GAMES_PLUGIN, 'Requires the verified Ether Games plugin package');
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const admin = new URL('/__admin/games', origin);
    const reset = () => fetch(admin, { method: 'DELETE' });
    await reset();
    expect((await fetch(admin, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/search?q=Blue%20Screen');
      await expect(screen.getByTestId('title-mock-blue-screen').first()).toBeVisible({ timeout: 30_000 });
      await app.open('/vela/library/mock-games?view=library');
      const system = screen.getByTestId('title-mock-nes').first();
      await expect(system).toBeVisible({ timeout: 30_000 });
      await system.tap();
      await expect(screen.getByRole('heading', 'Cartridges')).toBeVisible();
      await expect(screen.getByTestId('detail-watch-played')).toHaveCount(0);
      const cartridge = screen.getByTestId('title-mock-blue-screen').first();
      await expect(cartridge).toBeVisible({ timeout: 30_000 });
      await cartridge.tap();
      await expect(screen.getByText('Players: 2')).toBeVisible();
      const play = screen.getByTestId('detail-play');
      await expect(play).toHaveAttribute('href', '/vela/play/app/mock-blue-screen');
      await play.tap();
      const menu = screen.getByRole('button', 'App menu');
      const frame = page.getByTestId('interactive-display-frame');
      const start = frame.contentFrame().getByRole('button', { name: 'Start Game', exact: true });
      await start.waitFor({ timeout: 90_000 });
      await page.getByTestId('interactive-status').waitFor({ state: 'hidden' });
      await start.click({ timeout: 90_000 });
      await expect(menu).toBeVisible({ timeout: 30_000 });
      expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');
      const canvas = frame.contentFrame().locator('.ejs_canvas');
      const actual = await canvas.evaluate(element => ({ width: (element as HTMLCanvasElement).width,
        height: (element as HTMLCanvasElement).height,
      }));
      expect(actual.width).toBeGreaterThan(0);
      expect(actual.height).toBeGreaterThan(0);
      await page.keyboard.press('Escape');
      await expect(screen.getByTestId('interactive-menu')).toBeVisible();
      await screen.getByRole('button', 'Save state').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('State saved.');
      const firstPlayer = new URL((await frame.getAttribute('src'))!);
      const stateUrl = new URL('../states/1', firstPlayer).href;
      const state = await page.request.get(stateUrl);
      expect(state.status()).toBe(200);
      const bytes = await state.body();
      expect(bytes.length).toBeGreaterThan(1024);
      await screen.getByRole('button', 'Quit app').tap();
      await expect(play).toBeVisible();
      await play.tap();
      await start.waitFor({ timeout: 30_000 });
      await page.getByTestId('interactive-status').waitFor({ state: 'hidden' });
      await start.click({ timeout: 30_000 });
      await expect(menu).toBeVisible({ timeout: 30_000 });
      const nextPlayer = new URL((await frame.getAttribute('src'))!);
      expect(nextPlayer.pathname).not.toBe(firstPlayer.pathname);
      const nextState = await page.request.get(new URL('../states/1', nextPlayer).href);
      expect(Buffer.compare(await nextState.body(), bytes)).toBe(0);
      await menu.tap();
      await screen.getByRole('button', 'Load state').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('State loaded.');
      await screen.getByRole('button', 'Quit app').tap();
      await expect(play).toBeVisible();
    } finally {
      await reset();
    }
  });
});
