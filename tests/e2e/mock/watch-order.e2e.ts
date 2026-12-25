import { test, type Browser } from '@e2e-dev/web';
import type { JsonValue } from '@e2e-dev/core/engine';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const filmId = 'title-1-1';
const filmName = 'The Last Observatory';
const watchPath = (id: string) => '/__admin/download-watch/' + id;
const faultsPath = '/__admin/faults';

async function admin(browser: Browser, path: string, method = 'GET', body: JsonValue = null) {
  const result = await browser.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, {
      method,
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as JsonValue };
  }, { path, method, body });
  expect(result.status).toBe(200);
  return result.data;
}

for (const advance of ['Play now', 'countdown'] as const) {
  test(`Up Next starts the curated film by ${advance} at the film’s resume position`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const episode = 'episode-1-3';
    const episodeWatch = await admin(browser, watchPath(episode));
    const filmWatch = await admin(browser, watchPath(filmId));
    try {
      await admin(browser, faultsPath, 'POST', { watchOrderFixture: true });
      await admin(browser, watchPath(filmId), 'PUT', { positionSeconds: 23, played: false, favorite: false, watchlisted: false });
      const page = runningBrowserPage(await browser.evaluate(() => location.origin));
      const filmStart = page.waitForResponse(response => {
        const request = response.request();
        return new URL(response.url()).pathname.endsWith('/playback') && request.method() === 'POST' &&
          request.postDataJSON()?.titleId === filmId && response.ok();
      }, { timeout: 60_000 });
      void filmStart.catch(() => {});
      await app.open('/vela/watch/' + episode + '?positionSeconds=162');
      await expect(screen.getByTestId('player-up-next-title')).toHaveText(filmName, { timeout: 45_000 });
      await expect.poll(() => page.evaluate(() => {
        const stage = document.querySelector('[data-testid="watch-stage"]')!.getBoundingClientRect();
        const picture = document.querySelector('[data-testid="watch-picture"]')!.getBoundingClientRect();
        const panel = document.querySelector('[data-testid="player-up-next-panel"]')!.getBoundingClientRect();
        return {
          fullPicture: [picture.x, picture.y, picture.width, picture.height].every((value, index) =>
            value === [stage.x, stage.y, stage.width, stage.height][index]),
          panelFits: panel.width > 0 && panel.width <= stage.width / 2 && panel.height > 0 && panel.height <= stage.height / 2
            && panel.left >= stage.left && panel.right <= stage.right && panel.top >= stage.top && panel.bottom <= stage.bottom,
        };
      })).toEqual({ fullPicture: true, panelFits: true });
      await expect(screen.getByTestId('player-up-next-summary')).toHaveText(
        'A remote research crew follows a faint transmission that challenges everything they know about the journey home.',
      );
      await expect(screen.getByTestId('player-up-next-art')).toBeVisible();
      await expect.poll(() => page.getByTestId('player-up-next-art').locator('img').evaluateAll(images =>
        images.map(image => new URL((image as HTMLImageElement).src).pathname),
      )).toEqual(['/vela/v0/artwork/' + filmId]);
      await expect(screen.getByTestId('player-up-next-seconds')).toBeVisible();
      if (advance === 'Play now') {
        await app.screenshot('watch-order-up-next-film');
        await screen.getByTestId('player-up-next-play').tap();
      }
      expect(await (await filmStart).json()).toMatchObject({ titleId: filmId, positionSeconds: 23 });
      await expect(screen.getByText(filmName, { exact: true })).toBeVisible({ timeout: 45_000 });
      await waitForVideoPlayback(browser, screen);
    } finally {
      try {
        const close = screen.getByRole('button', 'Close player');
        if (await close.isVisible()) await close.tap();
        await app.open('/vela/');
      } finally {
        await admin(browser, faultsPath, 'POST', { watchOrderFixture: false });
        await admin(browser, watchPath(episode), 'PUT', episodeWatch);
        await admin(browser, watchPath(filmId), 'PUT', filmWatch);
      }
    }
  });
}

test('an explicit null ends the watch order with autoplay enabled', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const episode = 'episode-1-2';
  const before = await admin(browser, watchPath(episode));
  try {
    await app.open('/vela/settings');
    await expect(screen.getByRole('radiogroup', 'Autoplay next episode').getByRole('radio', 'On'))
      .toHaveAttribute('aria-checked', 'true');
    await admin(browser, faultsPath, 'POST', { watchOrderFixture: true, endVideoOnTerminalSeek: true });
    await app.open('/vela/watch/' + episode + '?positionSeconds=162');
    await waitForVideoPlayback(browser, screen);
    await expect(screen.getByTestId('player-up-next')).toHaveCount(0);
    await expect(screen.getByTestId('player-next-episode')).toHaveCount(0);
    await screen.getByTestId('player-scrub').press('End');
    await expect(screen.getByRole('heading', 'Meridian Station', { exact: true })).toBeVisible({ timeout: 45_000 });
    await expect.poll(() => browser.evaluate(() => location.pathname)).toBe('/vela/title/show-meridian');
    await expect(screen.getByTestId('watch-stage')).toHaveCount(0);
    expect(await browser.evaluate(async () => {
      const result = await fetch('/__e2e/last-playback').then(response => response.json());
      return result.titleId;
    })).toBe(episode);
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      await admin(browser, faultsPath, 'POST', { watchOrderFixture: false, endVideoOnTerminalSeek: false });
      await admin(browser, watchPath(episode), 'PUT', before);
    }
  }
});
