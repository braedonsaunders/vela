import { test, type Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const FILM = 'title-1-1';
const VIEWPORTS = [
  { name: '844x390', width: 844, height: 390 },
  { name: '667x375', width: 667, height: 375 },
  { name: '390x844', width: 390, height: 844 },
  { name: '1920x1080', width: 1920, height: 1080 },
] as const;

async function admin(browser: Browser, path: string, body: Record<string, string | number | boolean>) {
  return browser.evaluate(async ({ path, body }) => (await fetch(`/__admin/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status, { path, body });
}

async function preserveWatchState(browser: Browser, ids: string[]) {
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

async function assertStatusFitsViewport(
  page: ReturnType<typeof runningBrowserPage>,
  viewport: { name: string; width: number; height: number },
  expectedButtons: readonly string[],
  singleRowButtons = false,
) {
  await expect.poll(() => page.getByTestId('player-status').evaluate((card, { expectedButtons, singleRowButtons }) => {
    const cardRect = card.getBoundingClientRect();
    const closeBtn = document.querySelector('[data-testid="player-close"]');
    if (!closeBtn) return { ok: false, reason: 'missing player-close' };
    const topBarRow = closeBtn.parentElement;
    if (!topBarRow) return { ok: false, reason: 'missing top bar row' };
    // Measure the close button and the title stack beside it (excluding TopBar's gradient fade padding).
    let headerBottom = closeBtn.getBoundingClientRect().bottom;
    for (const child of Array.from(topBarRow.children)) {
      headerBottom = Math.max(headerBottom, child.getBoundingClientRect().bottom);
    }
    const buttonRects = expectedButtons.map(id => {
      const el = card.querySelector(`[data-testid="${id}"]`);
      return el ? el.getBoundingClientRect() : null;
    });
    if (buttonRects.some(r => !r || r.height <= 0)) {
      return { ok: false, reason: 'missing button' };
    }
    const rects = buttonRects as DOMRect[];
    const buttonsInside = rects.every(r =>
      r.top >= cardRect.top - 1 && r.bottom <= cardRect.bottom + 1
      && r.left >= cardRect.left - 1 && r.right <= cardRect.right + 1
      && r.bottom <= innerHeight + 1);
    const minTop = Math.min(...rects.map(r => r.top));
    const maxTop = Math.max(...rects.map(r => r.top));
    const singleRowOk = !singleRowButtons || maxTop - minTop <= 2;
    const ok = cardRect.height > 0
      && cardRect.top >= headerBottom
      && cardRect.bottom <= innerHeight
      && cardRect.left >= 0
      && cardRect.right <= innerWidth
      && buttonsInside
      && singleRowOk;
    return {
      ok,
      card: { top: Math.round(cardRect.top), bottom: Math.round(cardRect.bottom), left: Math.round(cardRect.left), right: Math.round(cardRect.right) },
      headerBottom: Math.round(headerBottom),
      innerWidth,
      innerHeight,
      buttonsInside,
      singleRowOk,
    };
  }, { expectedButtons: [...expectedButtons], singleRowButtons }), {
    message: `Player status card must clear top bar and fit inside ${viewport.name}`,
  }).toMatchObject({ ok: true });
}

test('exhausted preparation_pending start shows Vela copy and clears the top bar across viewports', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await preserveWatchState(browser, [FILM]);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  try {
    expect(await admin(browser, 'faults', { videoStartPending: 3 })).toBe(200);
    await browser.setViewport({ width: 844, height: 390 });
    await app.open(`/vela/watch/${FILM}?positionSeconds=0`);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await expect(screen.getByTestId('player-preparing')).toHaveText(/Preparing… retrying in \d+s/);

    await expect(screen.getByRole('heading', "Playback couldn't be started.")).toBeVisible({ timeout: 20_000 });
    await expect(screen.getByText('Your server is still preparing playback. Try again in a moment.', { exact: true })).toBeVisible();
    await expect(screen.getByText('Playback is being prepared', { exact: true })).toBeHidden();
    await expect(screen.getByTestId('player-retry')).toBeVisible();
    await expect(screen.getByTestId('player-start-choose-version')).toBeVisible();
    await expect(screen.getByTestId('player-failure-close')).toBeVisible();

    for (const viewport of VIEWPORTS) {
      await browser.setViewport({ width: viewport.width, height: viewport.height });
      await assertStatusFitsViewport(page, viewport, ['player-retry', 'player-start-choose-version', 'player-failure-close'], viewport.name === '844x390');
      await app.screenshot(`player-status-pending-${viewport.name}`);
    }

    await screen.getByTestId('player-failure-close').tap();
  } finally {
    await browser.setViewport({ width: 1280, height: 800 });
    await app.open('/vela/');
    await admin(browser, 'faults', { videoStartPending: 0 });
    await restore();
  }
});

test('mid-title server close card fits between top bar and bottom edge across viewports', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await preserveWatchState(browser, [FILM]);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  try {
    await browser.setViewport({ width: 844, height: 390 });
    const started = page.waitForResponse(response => response.ok() && response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/vela/v0/playback');
    await app.open(`/vela/watch/${FILM}?positionSeconds=20`);
    const { sessionId } = await (await started).json() as { sessionId: string };
    expect(typeof sessionId).toBe('string');
    await waitForVideoPlayback(browser, screen);

    expect(await admin(browser, 'end-playback', { sessionId })).toBe(200);
    await expect(screen.getByRole('heading', 'Playback interrupted')).toBeVisible({ timeout: 15_000 });
    await expect(screen.getByTestId('player-retry')).toBeVisible();
    await expect(screen.getByTestId('player-start-choose-version')).toBeVisible();
    await expect(screen.getByTestId('player-failure-close')).toBeVisible();

    for (const viewport of VIEWPORTS) {
      await browser.setViewport({ width: viewport.width, height: viewport.height });
      await assertStatusFitsViewport(
        page,
        viewport,
        ['player-retry', 'player-start-choose-version', 'player-failure-close'],
        viewport.name === '844x390',
      );
      await app.screenshot(`player-status-interrupted-${viewport.name}`);
    }

    await screen.getByTestId('player-failure-close').tap();
  } finally {
    await browser.setViewport({ width: 1280, height: 800 });
    await app.open('/vela/');
    await restore();
  }
});
