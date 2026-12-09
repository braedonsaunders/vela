import { test, type Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback, videoState } from './player-ready';
import { choiceIn, leaveSettings, openSettings } from './settings-controls';
import { signInMockViewer } from './sign-in';

const film = 'title-1-1';
const setting = 'Show cast when paused';
type SidecarFixture = { enabled: boolean; selected: boolean; pathId: string; versionSwitch: boolean; windowed: boolean };

async function restoreWatchState(browser: Browser, ids: string[]) {
  const before = await browser.evaluate(async titles => Promise.all(titles.map(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  })), ids);
  return async () => {
    const statuses = await browser.evaluate(async ({ ids, before }) => Promise.all(ids.map(async (id, index) =>
      (await fetch('/__admin/download-watch/' + id, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before[index]),
      })).status)), { ids, before });
    expect(statuses).toEqual(ids.map(() => 200));
  };
}

test('paused film cast lays out above the scrubber, opens a person, and obeys the saved Playback choice', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await restoreWatchState(browser, [film]);
  const strip = screen.getByTestId('player-paused-cast');
  const toggle = screen.getByTestId('player-toggle');
  const watch = '/vela/watch/' + film + '?positionSeconds=20';
  const sidecar = (value: Partial<SidecarFixture> | null) => browser.evaluate(async settings => {
    const response = await fetch('/__admin/sidecar', settings ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
    } : undefined);
    if (!response.ok) throw new Error('Setting the mock caption fixture failed');
    return response.json() as Promise<SidecarFixture>;
  }, value);
  const previousSidecar = await sidecar(null);
  try {
    await sidecar({ enabled: true, selected: true });
    await app.open(watch);
    await waitForVideoPlayback(browser, screen);
    await expect(strip).toBeHidden();
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await toggle.press('Enter');
    await expect(strip.getByText('Commander', { exact: true })).toBeVisible();
    await expect(strip.getByTestId('player-cast-photo')).toBeVisible();
    await expect(strip.getByTestId('player-cast-initials')).toHaveText('IC');
    await expect(strip.getByText('Radio operator', { exact: true })).toBeVisible();

    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const viewports = [
      { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1024, height: 640 },
      { width: 810, height: 600 }, { width: 760, height: 360 }, { width: 640, height: 320 },
      { width: 390, height: 844 }, { width: 320, height: 568 },
    ];
    for (const viewport of viewports) {
      await browser.setViewport(viewport);
      await expect.poll(() => page.getByTestId('player-paused-cast').evaluate(element => {
        const strip = element.getBoundingClientRect();
        const scrub = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
        const close = document.querySelector('[data-testid="player-close"]')?.getBoundingClientRect();
        const hugsShortCast = Math.abs(strip.left - scrub!.left) <= 1 && (innerWidth < 640 || strip.width < scrub!.width * 0.65);
        return !!scrub && !!close && strip.height > 0 && strip.top >= close.bottom
          && strip.bottom <= scrub.top && strip.left >= 0 && strip.right <= innerWidth && hugsShortCast;
      }), { message: `Cast clearance at ${viewport.width}×${viewport.height}` }).toBe(true);
      await expect.poll(() => page.getByTestId('player-paused-cast').evaluate(element => {
        const stage = element.closest('[data-testid="watch-stage"]');
        const canvas = [...stage!.querySelectorAll('*')].map(node =>
          node.shadowRoot?.querySelector<HTMLCanvasElement>('[data-vela-subtitle]')).find(Boolean);
        const data = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
        if (!canvas || !data) return 'missing';
        for (let i = data.length - 1; i >= 0; i -= 4) {
          if (!data[i]) continue;
          const y = Math.floor(i / (4 * canvas.width)) / canvas.height;
          const bounds = canvas.getBoundingClientRect();
          return bounds.top + y * bounds.height < element.getBoundingClientRect().top ? 'above' : 'overlap';
        }
        return 'empty';
      }), { message: `Caption clearance at ${viewport.width}×${viewport.height}` }).toBe('above');
      if ([1920, 640, 390].includes(viewport.width)) {
        await app.screenshot(`paused-cast-${viewport.width}x${viewport.height}`);
      }
    }

    const credit = page.getByRole('button', { name: 'Mara Vale, Commander', exact: true });
    await page.getByTestId('player-toggle').focus();
    // The cast comes after the transport in tab order, and Shift+Tab returns to it.
    for (let i = 0; i < 20 && !await credit.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press('Tab');
    }
    await expect.poll(() => credit.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => credit.evaluate(el => el === document.activeElement)).toBe(false);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-close').tap();
    await expect(strip).toBeVisible();
    expect((await videoState(browser)).paused).toBe(true);
    if (page.context().browser()?.browserType().name() === 'chromium') {
      const input = await page.context().newCDPSession(page);
      try {
        await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        const box = (await credit.boundingBox())!;
        await input.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
        });
        await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } finally {
        await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await input.detach();
      }
    } else {
      await credit.click();
    }
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-close').tap();
    await expect(strip).toBeVisible();
    await toggle.press('Enter');
    await expect(strip).toBeHidden();

    await app.open('/vela/');
    await browser.setViewport({ width: 1200, height: 800 });
    await openSettings(screen);
    await expect(choiceIn(screen, setting, 'On')).toHaveAttribute('aria-checked', 'true');
    await choiceIn(screen, setting, 'Off').tap();
    await expect(choiceIn(screen, setting, 'Off')).toHaveAttribute('aria-checked', 'true');
    await leaveSettings(screen);
    await browser.reload();
    await app.open(watch);
    await waitForVideoPlayback(browser, screen);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect(strip).toBeHidden();
  } finally {
    await app.open('/vela/');
    await sidecar(previousSidecar);
    await restore();
  }
});

test('an episode uses its billing, falls back to the show, and an empty film has no strip', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const ids = ['episode-1-3', 'episode-1-4', 'title-1-2'];
  const restore = await restoreWatchState(browser, ids);
  const strip = screen.getByTestId('player-paused-cast');
  const toggle = screen.getByTestId('player-toggle');
  try {
    for (const [index, id] of ids.entries()) {
      await app.open(`/vela/watch/${id}?positionSeconds=20`);
      await waitForVideoPlayback(browser, screen);
      expect(await browser.evaluate(() => document.querySelector('[data-testid="player-toggle"]')?.closest('[inert]') === null)).toBe(true);
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      if (index === 0) {
        await expect(strip.getByText('Nora Pike', { exact: true })).toBeVisible();
        expect(await browser.evaluate(() => {
          const cast = document.querySelector('[data-testid="player-paused-cast"]')?.getBoundingClientRect();
          const scrub = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
          return !!cast && !!scrub && cast.width > 0 && cast.width < scrub.width * 0.3 && Math.abs(cast.left - scrub.left) <= 1;
        })).toBe(true);
        await app.screenshot('paused-episode-cast');
      }
      else if (index === 1) await expect(strip.getByText('Jules Fox', { exact: true })).toBeVisible();
      else await expect(strip).toBeHidden();
      await screen.getByTestId('player-close').tap();
    }
  } finally {
    await app.open('/vela/');
    await restore();
  }
});

test('Back from a server trailer opened through paused cast restores the film', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await restoreWatchState(browser, [film]);
  const toggle = screen.getByTestId('player-toggle');
  const strip = screen.getByTestId('player-paused-cast');
  const route = async () => new URL(await browser.url()).pathname;
  const closeDetails = screen.getByTestId('detail-close').last();
  try {
    await app.open('/vela/watch/' + film + '?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    await toggle.press('Enter');
    await expect(strip.getByText('Mara Vale', { exact: true })).toBeVisible();
    const pausedAt = (await videoState(browser)).position;

    await strip.getByRole('button', 'Mara Vale, Commander', { exact: true }).tap();
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('title-title-1-1').tap();
    await expect(screen.getByRole('heading', 'The Last Observatory', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-trailer').tap();
    await expect.poll(route).toBe('/vela/watch/extra-observatory-preview');
    await expect.poll(async () => (await videoState(browser)).hasFrame, { timeout: 30_000 }).toBe(true);
    const trailer = screen.getByTestId('watch-stage').last();
    await app.screenshot('paused-cast-server-trailer');

    await trailer.getByTestId('player-close').tap();
    await expect.poll(route).toBe('/vela/title/' + film);
    await expect(screen.getByRole('heading', 'The Last Observatory', { exact: true })).toBeVisible();
    await closeDetails.tap();
    await expect.poll(route).toBe('/vela/person');
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await closeDetails.tap();
    await expect.poll(route).toBe('/vela/watch/' + film);
    await expect(strip.getByText('Mara Vale', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect(toggle).toBeEnabled();
    expect(Math.abs((await videoState(browser)).position - pausedAt)).toBeLessThan(1);
    await app.screenshot('paused-cast-film-restored');

    await toggle.press('Enter');
    await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(pausedAt);
    await screen.getByTestId('player-close').tap();
  } finally {
    await app.open('/vela/');
    await restore();
  }
});
