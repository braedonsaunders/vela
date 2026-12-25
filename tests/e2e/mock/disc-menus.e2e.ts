import type { JsonValue } from '@e2e-dev/core/engine';
import { expect, type App, type Screen } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

type Page = ReturnType<typeof runningBrowserPage>;

async function focusDiscMenu(page: Page) {
  const menu = page.getByTestId('detail-disc-menu');
  // Opening picks Play. Returning from the disc restores its opener.
  await page.waitForFunction(() => ['detail-play', 'detail-disc-menu']
    .includes(document.activeElement?.getAttribute('data-testid') ?? ''));
  if (!await menu.evaluate(element => document.activeElement === element)) await page.keyboard.press('Tab');
  expect(await menu.evaluate(element => document.activeElement === element)).toBe(true);
}

async function openDisc(app: App, screen: Screen, page: Page, id: string) {
  await app.open(`/vela/title/${id}`);
  await expect(screen.getByTestId('detail-play')).toBeVisible({ timeout: 45_000 });
  await expect(screen.getByTestId('detail-play')).toHaveAttribute('href', `/vela/watch/${id}`);
  const menu = screen.getByTestId('detail-disc-menu');
  await expect(menu).toHaveAttribute('aria-label', 'Disc menu');
  await expect(menu).toHaveAttribute('href', `/vela/disc/${id}`);
  await focusDiscMenu(page);
  await page.keyboard.press('Enter');
  await expect(screen.getByTestId('disc-stage')).toBeVisible();
}

async function withWatchState(browser: Browser, id: string, run: () => Promise<void>) {
  const path = `/__admin/download-watch/${id}`;
  const previous = await browser.evaluate(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Mock watch state: ${response.status}`);
    return await response.json() as JsonValue;
  }, path);
  try {
    await run();
  } finally {
    const response = await browser.evaluate(async ({ path, previous }) => {
      const result = await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(previous) });
      return { status: result.status, watch: await result.json() as JsonValue };
    }, { path, previous });
    expect(response).toEqual({ status: 200, watch: previous });
  }
}

function discResponse(page: ReturnType<typeof runningBrowserPage>, method: string, suffix = '') {
  return page.waitForResponse(response => response.request().method() === method &&
    new URL(response.url()).pathname.includes('/vela/v0/disc-sessions/') &&
    (!suffix || new URL(response.url()).pathname.endsWith(suffix)));
}

async function captureChapterStart(page: Page) {
  await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('[data-testid="disc-stage"]');
    if (!stage) throw new Error('The disc stage is missing');
    const observer = new MutationObserver(() => {
      const feature = stage.querySelector('[data-testid="disc-play"]');
      const playing = feature?.querySelector('[data-testid="player-toggle"][aria-label="Pause"]');
      const position = feature?.querySelector('[data-testid="player-scrub"]')?.getAttribute('aria-valuenow');
      if (!playing || position == null) return;
      stage.dataset.chapterStart = position;
      observer.disconnect();
      clearTimeout(timeout);
    });
    const timeout = setTimeout(() => observer.disconnect(), 25_000);
    observer.observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'aria-valuenow'] });
  });
}

async function expectChapterStart(page: Page) {
  const captured = await page.waitForFunction(() =>
    document.querySelector<HTMLElement>('[data-testid="disc-stage"]')?.dataset.chapterStart,
  undefined, { polling: 100, timeout: 45_000 });
  // The scrubber rounds to seconds. Its first playing snapshot should still show the chapter start.
  expect(Number(await captured.jsonValue())).toBe(24);
}

describe('Disc menus deterministic release gate', () => {
  test('disc actions honor the server format list on title and version details', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const setFault = (discHDMVOnly: boolean) => fetch(new URL('/__admin/faults', origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discHDMVOnly }),
    });
    expect((await setFault(true)).status).toBe(200);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      const menu = screen.getByTestId('detail-disc-menu');
      for (const id of ['disc-dvd', 'disc-bdj']) {
        await app.open(`/vela/title/${id}`);
        await expect(screen.getByTestId('detail-play')).toHaveAttribute('href', `/vela/watch/${id}`);
        await expect(menu).toHaveCount(0);
      }
      await app.screenshot('hdmv-only-bdj-title');

      const created = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/vela/v0/disc-sessions');
      await openDisc(app, screen, page, 'disc-hdmv');
      const response = await created;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({ titleId: 'disc-hdmv' });
      expect(response.request().postDataJSON()).not.toHaveProperty('versionId');
      expect(await response.json()).toMatchObject({ format: 'hdmv', state: { mode: 'scene' } });
      await expect(screen.getByTestId('disc-scene')).toBeVisible();
      await app.screenshot('hdmv-title-menu');
      const deletion = discResponse(page, 'DELETE');
      await screen.getByTestId('disc-stage').press('Escape');
      expect((await deletion).status()).toBe(204);

      await app.open('/vela/title/disc-hdmv');
      await expect(menu).toHaveAttribute('href', '/vela/disc/disc-hdmv');
      await screen.getByTestId('detail-versions').tap();
      await screen.getByRole('radio', /^SD · 9\.4 GB · DVD9\./).tap();
      await expect(screen.getByTestId('detail-play')).toHaveAttribute('href', '/vela/watch/disc-hdmv?versionId=disc-hdmv-dvd');
      await expect(menu).toHaveAttribute('href', '/vela/disc/disc-hdmv');
    } finally {
      expect((await setFault(false)).status).toBe(200);
    }
  });

  test('capacity retry respects Retry-After and pagehide deletes the live disc session', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const faults = (data: { discViewerLimit?: boolean; discCapacityFailures?: number }) =>
      page.request.post(new URL('/__admin/faults', page.url()).href, { data });
    const creation = (status: number) => page.waitForResponse(response => response.status() === status &&
      response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/disc-sessions'));
    try {
      expect((await faults({ discViewerLimit: true })).status()).toBe(200);
      const blocked = creation(409);
      await openDisc(app, screen, page, 'disc-dvd');
      expect(await (await blocked).json()).toMatchObject({ error: { code: 'disc_session_viewer_limit' } });
      await expect(screen.getByText('You already have the maximum number of disc menus open on other devices. Close one to open this disc.', { exact: true })).toBeVisible();
      await expect(screen.getByRole('button', 'Try again')).toHaveCount(0);
      await screen.getByRole('button', 'Back').tap();

      expect((await faults({ discViewerLimit: false, discCapacityFailures: 1 })).status()).toBe(200);
      const full = creation(503);
      const admitted = creation(200);
      await openDisc(app, screen, page, 'disc-dvd');
      expect((await full).headers()['retry-after']).toBe('5');
      const session = await (await admitted).json();
      await expect(screen.getByTestId('disc-scene')).toBeVisible();
      const [deleted] = await Promise.all([
        discResponse(page, 'DELETE', '/' + session.id),
        page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide'))),
      ]);
      expect(deleted.status()).toBe(204);
    } finally {
      await faults({ discViewerLimit: false, discCapacityFailures: 0 });
    }
  });

  test('desktop disc exit accepts a mouse and a window close waits for session deletion', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/disc-dvd');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, '__VELA_DESKTOP__', { platform: 'windows', version: 1 });
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = query => query === '(any-pointer: none)'
        ? new Proxy(matchMedia(query), { get: (target, key) => key === 'matches' ? true : Reflect.get(target, key, target) })
        : matchMedia(query);
    });
    const menu = screen.getByTestId('detail-disc-menu');
    await menu.tap();
    const exit = screen.getByTestId('disc-exit');
    await expect(exit).toBeVisible();
    const deleted = discResponse(page, 'DELETE');
    await exit.tap();
    expect((await deleted).status()).toBe(204);

    await menu.tap();
    await expect(exit).toBeVisible();
    const [closed, sent] = await Promise.all([
      discResponse(page, 'DELETE'),
      page.evaluate(async () => {
        const requests: Promise<void>[] = [];
        window.dispatchEvent(new CustomEvent('vela-window-closing', {
          detail: { waitUntil: (request: Promise<void>) => requests.push(request) },
        }));
        await Promise.all(requests);
        return requests.length;
      }),
    ]);
    expect(sent).toBe(1);
    expect(closed.status()).toBe(204);
  });

  test('title actions put Versions after Disc menu and the sheet dismisses from backdrop or Escape', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/disc-dvd');
    const versions = screen.getByTestId('detail-versions');
    await expect(versions).toHaveAttribute('aria-label', 'Versions');
    const order = await browser.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid="detail-play"], [data-testid="detail-disc-menu"], [data-testid="detail-versions"]'),
      element => element.getAttribute('data-testid'),
    ));
    expect(order).toEqual(['detail-play', 'detail-disc-menu', 'detail-versions']);
    await expect.poll(() => browser.evaluate(() => {
      const pill = document.querySelector('[data-testid="detail-versions"]')?.parentElement;
      const disc = document.querySelector('[data-testid="detail-disc-menu"]')?.getBoundingClientRect();
      if (!pill || !disc) return false;
      const labels = [...pill.querySelectorAll('[aria-hidden="true"]')].filter(label => label.textContent?.trim());
      if (!labels.length) return false;
      const range = document.createRange();
      range.setStartBefore(labels[0]!);
      range.setEndAfter(labels[labels.length - 1]!);
      const text = range.getBoundingClientRect();
      const frame = pill.getBoundingClientRect();
      return Math.abs((text.top + text.bottom) - (frame.top + frame.bottom)) <= 8
        && Math.abs(frame.height - disc.height) <= 1;
    })).toBe(true);
    await expect(screen.getByTestId('title-ratings')).toBeVisible();
    await versions.tap();
    await expect(screen.getByTestId('versions-sheet')).toBeVisible();
    await expect(screen.getByRole('radio', 'Auto. Source available')).toBeVisible();
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    expect(await page.getByTestId('versions-sheet').getByRole('button', { name: 'Close', exact: true }).count()).toBe(1);
    await page.getByTestId('versions-sheet').getByText('Versions', { exact: true }).click();
    await expect(screen.getByTestId('versions-sheet')).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(screen.getByTestId('versions-sheet')).toBeHidden();
    await expect(versions).toBeVisible();
    await versions.tap();
    await expect(screen.getByTestId('versions-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('versions-sheet')).toBeHidden();
    await expect(versions).toBeVisible();
  });

  test('Versions opens the DVD after a cold start even though Blu-ray ranks first', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await app.open('/vela/title/disc-hdmv');
      await screen.getByTestId('detail-versions').tap();
      const bluRay = page.getByRole('radio', { name: /^1080p Blu-ray\./ });
      const dvd = page.getByRole('radio', { name: /^SD · 9\.4 GB · DVD9\./ });
      await expect(screen.getByRole('radio', /720p WEB-DL/)).toBeVisible();
      await bluRay.focus();
      const focusStyle = (row: typeof bluRay) => row.evaluate(element => {
        const { borderTopColor, backgroundColor } = getComputedStyle(element);
        return { borderTopColor, backgroundColor };
      });
      const focusedBluRay = await focusStyle(bluRay);
      const restingDvd = await focusStyle(dvd);
      expect(focusedBluRay.borderTopColor === restingDvd.borderTopColor).toBe(false);
      expect(focusedBluRay.backgroundColor === restingDvd.backgroundColor).toBe(false);
      await dvd.focus();
      await expect.poll(() => focusStyle(dvd)).toEqual(focusedBluRay);
      await expect.poll(() => focusStyle(bluRay)).toEqual(restingDvd);
      expect(await bluRay.getAttribute('aria-checked')).toBe('true');
      expect(await dvd.getAttribute('aria-checked')).toBe('false');
      await dvd.press('Enter');
      await expect(screen.getByTestId('versions-sheet')).toBeHidden();
      const play = page.getByTestId('detail-play');
      await expect.poll(() => play.evaluate(element => document.activeElement === element)).toBe(true);
      expect(new URL((await play.getAttribute('href'))!, page.url()).searchParams.get('versionId')).toBe('disc-hdmv-dvd');
      const menu = screen.getByTestId('detail-disc-menu');
      await expect(menu).toHaveAttribute('href', '/vela/disc/disc-hdmv?versionId=disc-hdmv-dvd');
      const setDelay = (discCreateDelayMs: number) => page.request.post(new URL('/__admin/faults', page.url()).href, { data: { discCreateDelayMs } });
      expect((await setDelay(16_000)).status()).toBe(200);
      try {
        const created = page.waitForResponse(response => response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/vela/v0/disc-sessions', { timeout: 45_000 });
        await menu.press('Enter');
        await expect(screen.getByTestId('versions-sheet')).toBeHidden();
        await expect(screen.getByText('Opening the disc…', { exact: true })).toBeVisible();
        await expect(screen.getByRole('button', 'Cancel')).toBeVisible();
        const response = await created;
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON()).toMatchObject({ titleId: 'disc-hdmv', versionId: 'disc-hdmv-dvd' });
        expect(await response.json()).toMatchObject({ format: 'dvd', state: { mode: 'scene', scene: { id: 'dvd-top' } } });
        await expect(screen.getByRole('button', 'Scene Selection')).toBeVisible();
        await app.screenshot('version-dvd-menu');
        const deletion = discResponse(page, 'DELETE');
        await screen.getByTestId('disc-stage').press('Escape');
        expect((await deletion).status()).toBe(204);
      } finally {
        expect((await setDelay(0)).status()).toBe(200);
      }
    });
  });

  test('a pending disc can be cancelled or backed out of, and an opening timeout offers recovery', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-dvd', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const setFaults = (discCreateDelayMs: number, discCreateTimeouts: number) =>
        page.request.post(new URL('/__admin/faults', page.url()).href, { data: { discCreateDelayMs, discCreateTimeouts } });
      const waitForCreate = () => page.waitForRequest(request => request.method() === 'POST' &&
        new URL(request.url()).pathname === '/vela/v0/disc-sessions');
      await app.open('/vela/title/disc-dvd');
      await focusDiscMenu(page);
      const menu = screen.getByTestId('detail-disc-menu');
      try {
        expect((await setFaults(20_000, 0)).status()).toBe(200);
        for (const exit of [
          () => screen.getByRole('button', 'Cancel').tap(),
          () => screen.getByTestId('disc-stage').press('Escape'),
        ]) {
          const requested = waitForCreate();
          await menu.press('Enter');
          await requested;
          await expect(screen.getByText('Opening the disc…', { exact: true })).toBeVisible();
          const deleted = discResponse(page, 'DELETE');
          await exit();
          // The server is still busy opening the disc: Cancel does not wait for it.
          await expect(menu).toBeVisible({ timeout: 15_000 });
          expect((await deleted).status()).toBe(204);
        }
        expect((await setFaults(0, 1)).status()).toBe(200);
        await menu.press('Enter');
        await expect(screen.getByText("This disc's menu can't be opened right now", { exact: true })).toBeVisible();
        await expect(screen.getByRole('button', 'Play the film')).toBeVisible();
        await expect(screen.getByRole('button', 'Back')).toBeVisible();
        await screen.getByRole('button', 'Try again').tap();
        await expect(screen.getByRole('button', 'Scene Selection')).toBeVisible();
        const deleted = discResponse(page, 'DELETE');
        await screen.getByTestId('disc-stage').press('Escape');
        expect((await deleted).status()).toBe(204);
      } finally {
        expect((await setFaults(0, 0)).status()).toBe(200);
      }
    });
  });

  test('a BD-J disc explains when the server cannot open its Java menus', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const setFault = (discJavaUnavailable: boolean) => page.request.post(
      new URL('/__admin/faults', page.url()).href, { data: { discJavaUnavailable } });
    expect((await setFault(true)).status()).toBe(200);
    try {
      await openDisc(app, screen, page, 'disc-bdj');
      await expect(screen.getByText('This disc needs Blu-ray Java menus, which this server can’t open.',
        { exact: true })).toBeVisible();
      await app.screenshot('disc-bdj-java-unavailable');
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
    } finally {
      expect((await setFault(false)).status()).toBe(200);
    }
  });

  test('the server preparing still uses native opening controls and a terminal error offers recovery', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-dvd', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const faults = (discPrepareDelayMs: number, discPrepareTimeouts: number) =>
        page.request.post(new URL('/__admin/faults', page.url()).href, { data: { discPrepareDelayMs, discPrepareTimeouts } });
      const creation = () => page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/vela/v0/disc-sessions');
      await app.open('/vela/title/disc-dvd');
      await focusDiscMenu(page);
      const menu = screen.getByTestId('detail-disc-menu');
      try {
        expect((await faults(2500, 1)).status()).toBe(200);
        const started = creation();
        await menu.press('Enter');
        expect(await (await started).json()).toMatchObject({
          revision: 1, state: { preparing: true, progressHint: 'opening_disc', scene: { background: { kind: 'still' } } },
        });
        await expect(screen.getByText('Opening the disc…', { exact: true })).toBeVisible();
        await expect(screen.getByRole('button', 'Cancel')).toBeVisible();
        await expect(screen.getByTestId('disc-scene')).toHaveCount(0);
        await expect(screen.getByText("This disc's menu can't be opened right now", { exact: true })).toBeVisible();
        await expect(screen.getByRole('button', 'Play the film')).toBeVisible();
        await screen.getByRole('button', 'Back').tap();
        await expect(menu).toBeVisible();
        const reopened = creation();
        await menu.press('Enter');
        expect(await (await reopened).json()).toMatchObject({ revision: 1, state: { preparing: true } });
        await expect(screen.getByRole('button', 'Scene Selection')).toBeVisible();
        const deletion = discResponse(page, 'DELETE');
        await screen.getByTestId('disc-stage').press('Escape');
        expect((await deletion).status()).toBe(204);

        expect((await faults(20_000, 0)).status()).toBe(200);
        const again = creation();
        await menu.press('Enter');
        const session = await (await again).json();
        expect(session).toMatchObject({ revision: 1, state: { preparing: true } });
        const cancelled = page.waitForResponse(response => response.request().method() === 'DELETE' &&
          new URL(response.url()).pathname.endsWith(`/disc-sessions/${session.id}`));
        await screen.getByRole('button', 'Cancel').tap();
        await expect(menu).toBeVisible({ timeout: 15_000 });
        expect((await cancelled).status()).toBe(204);
      } finally {
        expect((await faults(0, 0)).status()).toBe(200);
      }
    });
  });

  test('disc indexing animates determinate progress before revealing the Blu-ray menu', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const faults = (discIndexStepMs: number) =>
        page.request.post(new URL('/__admin/faults', page.url()).href, { data: { discIndexStepMs } });
      // The shared test browser defaults to reduced motion. This case measures the animation.
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      try {
        await app.open('/vela/title/disc-hdmv');
        expect((await faults(2000)).status()).toBe(200);
        await focusDiscMenu(page);
        const label = 'Preparing this disc for the first time…';
        const progress = screen.getByTestId('disc-preparation-progress');
        // Sample browser frames while the first increment is animating. The UI
        // reads below can take long enough to miss that increment on CI.
        await Promise.all([
          page.waitForFunction(() => {
            const track = document.querySelector('[data-testid="disc-preparation-progress"][aria-valuenow="25"]');
            const fill = track?.querySelector('[data-testid="disc-preparation-fill"]');
            if (!track || !fill) return false;
            const fraction = fill.getBoundingClientRect().width / track.getBoundingClientRect().width;
            return fraction > 0.02 && fraction < 0.23;
          }, undefined, { timeout: 45_000 }).then(handle => handle.dispose()),
          (async () => {
            await page.keyboard.press('Enter');
            await expect(screen.getByText(label, { exact: true })).toBeVisible();
            await expect(screen.getByRole('heading', 'Blue Meridian')).toBeVisible();
            await expect(screen.getByText('Blu-ray', { exact: true })).toBeVisible();
            await expect(screen.getByText('Next time this disc opens in seconds.', { exact: true })).toBeVisible();
            await expect(progress).toHaveAttribute('role', 'progressbar');
            await expect(progress).toHaveAttribute('aria-valuenow', '0');
            await expect(screen.getByRole('button', 'Cancel')).toBeVisible();
          })(),
        ]);
        const fill = () => page.getByTestId('disc-preparation-fill').evaluate(element =>
          element.getBoundingClientRect().width / element.parentElement!.getBoundingClientRect().width);
        await expect(progress).toHaveAttribute('aria-valuenow', '50');
        await expect.poll(fill, { timeout: 45_000 }).toBeCloseTo(0.5, 2);
        await app.screenshot('disc-indexing-progress');
        await expect(progress).toHaveAttribute('aria-valuenow', '100');
        await expect(screen.getByRole('menu', 'Disc menu')).toBeVisible();
        await expect(screen.getByRole('button', 'Scene Selection')).toBeVisible();
        await expect(progress).toHaveCount(0);
      } finally {
        if (await screen.getByTestId('disc-stage').isVisible()) {
          const deletion = discResponse(page, 'DELETE');
          await screen.getByTestId('disc-stage').press('Escape');
          expect((await deletion).status()).toBe(204);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect((await faults(0)).status()).toBe(200);
      }
    });
  });

  test('DVD chapter selection plays to its end and Back deletes the disc session', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-dvd', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await openDisc(app, screen, page, 'disc-dvd');
      const scene = screen.getByRole('menu', 'Disc menu');
      const scenes = screen.getByRole('button', 'Scene Selection');
      await expect(scenes).toBeVisible();
      const background = page.getByTestId('disc-scene-video').locator('video');
      await expect.poll(() => background.evaluate(video => (video as HTMLVideoElement).videoHeight)).toBeGreaterThan(0);
      const firstCycle = await background.elementHandle();
      try {
        // DiscBackdrop remounts its player at EOF. The replacement can be sampled
        // anywhere in its cycle once it has decoded a frame and started advancing.
        await expect.poll(() => background.evaluate((element, first) => {
          const video = element as HTMLVideoElement;
          return video !== first && video.videoHeight > 0 && video.currentTime > 0;
        }, firstCycle)).toBe(true);
        await app.screenshot('disc-dvd-top-menu');
      } finally {
        await firstCycle.dispose();
      }
      await scene.press('ArrowDown');
      await expect(scenes).toHaveAttribute('data-disc-state', 'selected');
      await scene.press('Enter');
      await expect(screen.getByRole('button', 'Chapter 1')).toBeVisible();

      const [returned] = await Promise.all([
        page.waitForResponse(response => {
          if (response.request().method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/input')) return false;
          const sent = response.request().postDataJSON();
          return sent.action === 'playback' && sent.event === 'ended';
        }),
        (async () => {
          const [playback] = await Promise.all([
            discResponse(page, 'POST', '/input'),
            scene.press('Enter'),
          ]);
          expect(playback.request().postDataJSON()).toMatchObject({ action: 'activate', button: 'chapter-1' });
          expect(await playback.json()).toMatchObject({ state: {
            mode: 'play', plan: { positionSeconds: 0, durationSeconds: 8 },
          } });
          // Observe the short clip as soon as its picture advances. Waiting for
          // the player chrome to settle can take us past the playback window.
          await expect.poll(async () => {
            const video = await videoState(browser);
            return video.hasFrame && !video.paused && !video.seeking && video.position > 0;
          }).toBe(true);
          await expect(screen.getByTestId('player-up-next')).toHaveCount(0);
          await app.screenshot('disc-dvd-chapter-playing');
        })(),
      ]);
      expect(returned.status()).toBe(200);
      expect(returned.request().postDataJSON().positionSeconds).toBeGreaterThanOrEqual(7.9);
      await expect(scenes).toBeVisible();
      await expect(screen.getByTestId('player-up-next')).toHaveCount(0);
      const [deletion] = await Promise.all([
        discResponse(page, 'DELETE'),
        scene.press('Escape'),
      ]);
      expect(deletion.status()).toBe(204);
      await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
    });
  });

  test('Blu-ray chapter starts on its title clock and one Back restores Scenes with the chosen chapter focused', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await openDisc(app, screen, page, 'disc-hdmv');
      const scene = screen.getByRole('menu', 'Disc menu');
      await scene.press('ArrowDown');
      await expect(screen.getByRole('button', 'Chapter 2')).toBeVisible();
      await captureChapterStart(page);
      const firstPlaying = page.waitForRequest(request => request.method() === 'POST'
        && new URL(request.url()).pathname.endsWith('/observations')
        && request.postDataJSON().state === 'playing');
      const activation = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname.endsWith('/input')
        && response.request().postDataJSON().action === 'activate');
      await scene.press('ArrowDown');
      await scene.press('Enter');
      const response = await activation;
      expect(response.request().postDataJSON()).toMatchObject({ action: 'activate', button: 'chapter-2' });
      expect((await response.json()).state).toMatchObject({
        mode: 'play', menus: { top: false, popup: false }, plan: { positionSeconds: 24, durationSeconds: 32, playingVersionId: 'disc-hdmv-bluray',
          paths: [{ transport: 'hls', timelineOriginSeconds: 24 }] },
      });
      const reported = (await firstPlaying).postDataJSON().positionSeconds;
      expect(reported).toBeGreaterThanOrEqual(24);
      await expectChapterStart(page);
      await expect(screen.getByTestId('disc-play')).toBeVisible();
      await app.screenshot('disc-chapter-playing');
      const retired = discResponse(page, 'DELETE');
      const reopened = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/vela/v0/disc-sessions');
      await screen.getByTestId('disc-stage').press('Escape');
      expect((await retired).status()).toBe(204);
      expect((await (await reopened).json()).id).not.toBe((await response.json()).id);
      await expect(screen.getByTestId('disc-play')).toHaveCount(0);
      await expect(screen.getByRole('button', 'Chapter 2')).toHaveAttribute('data-disc-state', 'selected');
      await expect(screen.getByRole('button', 'Play Movie')).toHaveCount(0);
      await app.screenshot('disc-chapter-back-focus');
      const deletion = discResponse(page, 'DELETE');
      await scene.press('Escape');
      expect((await deletion).status()).toBe(204);
      await expect(screen.getByTestId('disc-stage')).toBeHidden();
    });
  });

  test('a failed chapter shows a disc error without advancing the program', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const segment = '**/disc/chapter.m3u8';
      const terminal: string[] = [];
      const input = '**/disc-sessions/*/input';
      await page.route(input, async route => {
        const sent = route.request().postDataJSON();
        if (sent.action === 'playback') terminal.push(sent.event);
        await route.continue();
      });
      await page.route(segment, route => route.fulfill({ status: 404 }));
      try {
        await openDisc(app, screen, page, 'disc-hdmv');
        const scene = screen.getByRole('menu', 'Disc menu');
        await scene.press('ArrowDown');
        await expect(screen.getByRole('button', 'Chapter 2')).toBeVisible();
        await scene.press('ArrowDown');
        await scene.press('Enter');
        await expect(screen.getByText("Playback couldn't be started.", { exact: true })).toBeVisible({ timeout: 45_000 });
        await expect(screen.getByRole('button', 'Play the film')).toBeVisible();
        expect(terminal).toEqual([]);
        await app.screenshot('disc-chapter-error');
        await screen.getByRole('button', 'Back').press('Enter');
        await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
      } finally {
        await page.unroute(segment);
        await page.unroute(input);
      }
    });
  });

  for (const permanent of [false, true]) {
    test(`BD-J playlist warm-up ${permanent ? 'times out with recovery actions' : 'keeps opening visible until the menu plays'}`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await withWatchState(browser, 'disc-bdj', async () => {
        const page = runningBrowserPage(new URL(await browser.url()).origin);
        const setFault = (discStreamPlaylist503s: number) => page.request.post(new URL('/__admin/faults', page.url()).href, {
          data: { discStreamPlaylist503s },
        });
        expect((await setFault(permanent ? 1000 : 3)).status()).toBe(200);
        if (permanent) await page.clock.install();
        try {
          const retry = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/bdj.m3u8') && response.status() === 503);
          await openDisc(app, screen, page, 'disc-bdj');
          expect((await retry).headers()['retry-after']).toBe('1');
          await expect(screen.getByText('Opening the disc…', { exact: true })).toBeVisible();
          await expect(screen.getByRole('button', 'Cancel')).toBeVisible();
          await expect(screen.getByTestId('disc-stream')).toHaveCount(0);
          await app.screenshot('disc-bdj-opening-retry');

          if (permanent) {
            await page.clock.fastForward(181_000);
            await expect(screen.getByText("This disc's menu can't be opened right now", { exact: true })).toBeVisible();
            await expect(screen.getByRole('button', 'Play the film')).toBeVisible();
            await expect(screen.getByTestId('disc-stream')).toHaveCount(0);
            await app.screenshot('disc-bdj-playlist-timeout');
            await screen.getByRole('button', 'Back').press('Enter');
          } else {
            await expect(screen.getByTestId('disc-stream')).toBeVisible();
            await expect.poll(() => page.getByTestId('disc-stream').evaluate(node => {
              for (const element of node.querySelectorAll('*')) {
                const video = element.shadowRoot?.querySelector('video');
                if (video) return video.currentTime > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
              }
              return false;
            }), { timeout: 45_000 }).toBe(true);
            await app.screenshot('disc-bdj-playlist-recovered');
            const right = discResponse(page, 'POST', '/input');
            await screen.getByTestId('disc-stage').press('ArrowRight');
            const input = await right;
            expect(input.status()).toBe(200);
            expect(input.request().postDataJSON()).toMatchObject({ action: 'key', key: 'right' });

            const discSession = /\/vela\/v0\/disc-sessions\/[^/]+$/;
            let releaseDeletion!: () => void;
            const deleteAllowed = new Promise<void>(resolve => { releaseDeletion = resolve; });
            await page.route(discSession, async route => {
              if (route.request().method() === 'DELETE') await deleteAllowed;
              await route.continue();
            });
            const deletion = discResponse(page, 'DELETE');
            try {
              await screen.getByTestId('disc-stage').press('Backspace');
              await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
            } finally {
              releaseDeletion();
              try { expect((await deletion).status()).toBe(204); }
              finally { await page.unroute(discSession); }
            }
          }
          await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
        } finally {
          expect((await setFault(0)).status()).toBe(200);
        }
      });
    });
  }

  test('a BD-J menu that rejects pointer input explains how to navigate', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-bdj', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const fault = (discPointerUnsupported: boolean) => page.request.post(
        new URL('/__admin/faults', page.url()).href, { data: { discPointerUnsupported } });
      expect((await fault(true)).status()).toBe(200);
      try {
        await openDisc(app, screen, page, 'disc-bdj');
        await expect(screen.getByText('Use the remote for this menu.', { exact: true })).toBeVisible();
        await app.screenshot('disc-use-remote');
        const [answered] = await Promise.all([
          discResponse(page, 'POST', '/input'),
          screen.getByTestId('disc-stage').press('ArrowRight'),
        ]);
        expect(answered.request().postDataJSON()).toMatchObject({ action: 'key', key: 'right' });
        expect(answered.status()).toBe(200);
        const deleted = discResponse(page, 'DELETE');
        await screen.getByTestId('disc-stage').press('Escape');
        expect((await deleted).status()).toBe(204);
      } finally {
        expect((await fault(false)).status()).toBe(200);
      }
    });
  });

  test('BD-J renders a stream without chrome and forwards a normalized pointer press', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-bdj', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await openDisc(app, screen, page, 'disc-bdj');
      const stream = screen.getByTestId('disc-stream');
      await expect(stream).toBeVisible();
      await expect(screen.getByTestId('player-toggle')).toHaveCount(0);
      await expect.poll(() => page.getByTestId('disc-stream').evaluate(node => {
        for (const element of node.querySelectorAll('*')) {
          const video = element.shadowRoot?.querySelector('video');
          if (video) return video.currentTime > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
        }
        return false;
      }), { timeout: 45_000 }).toBe(true);
      await app.screenshot('disc-bdj-live-menu');
      const box = await stream.boundingBox();
      expect(box).not.toBeNull();
      const input = page.waitForResponse(response =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/input') &&
        response.request().postDataJSON().kind === 'press');
      await page.mouse.click(box!.x + box!.width * 0.25, box!.y + box!.height * 0.5);
      const response = await input;
      expect(response.status()).toBe(200);
      const pressed = response.request().postDataJSON();
      expect(pressed.action).toBe('pointer');
      expect(pressed.x).toBeCloseTo(0.25, 2);
      expect(pressed.y).toBeCloseTo(0.5, 2);
      await expect(screen.getByTestId('disc-play')).toBeVisible();
      const warm = discResponse(page, 'POST', '/input');
      await screen.getByTestId('disc-stage').press('Escape');
      const resumed = await warm;
      expect(resumed.status()).toBe(200);
      expect(resumed.request().postDataJSON()).toMatchObject({ action: 'key', key: 'topMenu' });
      expect((await resumed.json()).id).toBe((await response.json()).id);
      await expect(stream).toBeVisible();
      await app.screenshot('disc-bdj-top-menu-after-feature');
      const deletion = discResponse(page, 'DELETE');
      await screen.getByTestId('disc-stage').press('Escape');
      expect((await deletion).status()).toBe(204);
    });
  });

  for (const method of ['d-pad', 'touch'] as const) {
    test(`BD-J ${method} chapter plays and one Back resumes the authored menu state`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      await withWatchState(browser, 'disc-bdj', async () => {
        const page = runningBrowserPage(new URL(await browser.url()).origin);
        const stream = page.getByTestId('disc-stream');
        await openDisc(app, screen, page, 'disc-bdj');
        await expect(screen.getByTestId('disc-stream')).toBeVisible({ timeout: 45_000 });
        const stage = screen.getByTestId('disc-stage');
        const press = async () => {
          const frame = await stream.boundingBox();
          expect(frame).not.toBeNull();
          await page.mouse.click(frame!.x + frame!.width * 0.25, frame!.y + frame!.height * 0.72);
        };
        const send = async (action: () => Promise<void>) => {
          const reply = page.waitForResponse(response => response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/input') && response.request().postDataJSON().kind !== 'move');
          await action();
          const response = await reply;
          expect(response.status()).toBe(200);
          return response.json();
        };
        if (method === 'd-pad') {
          for (const key of ['ArrowRight', 'Enter', 'ArrowRight']) await send(() => stage.press(key));
        } else await send(press);
        await captureChapterStart(page);
        const firstPlaying = page.waitForRequest(request => request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/observations') && request.postDataJSON().state === 'playing');
        const chapter = await send(method === 'd-pad' ? () => stage.press('Enter') : press);
        expect(chapter).toMatchObject({ state: { mode: 'play', plan: {
          positionSeconds: 24, paths: [{ transport: 'hls', timelineOriginSeconds: 24 }],
        } } });
        await expect(screen.getByTestId('disc-play')).toBeVisible();
        const position = (await firstPlaying).postDataJSON().positionSeconds;
        expect(position).toBeGreaterThanOrEqual(24);
        await expectChapterStart(page);
        const resumed = await send(() => stage.press('Escape'));
        expect(resumed).toMatchObject({ id: chapter.id, state: { mode: 'stream' } });
        await expect(screen.getByTestId('disc-stream')).toBeVisible({ timeout: 45_000 });
        await expect(screen.getByTestId('disc-play')).toHaveCount(0);
        await app.screenshot(`disc-bdj-${method}-chapter-return`);
        // Activation without further navigation proves restoration highlighted the chapter.
        const replay = await send(() => stage.press('Enter'));
        expect(replay).toMatchObject({ state: { mode: 'play', plan: { positionSeconds: 24 } } });
        await stage.press('Escape');
        await expect(screen.getByTestId('disc-stream')).toBeVisible({ timeout: 45_000 });
        const deleted = discResponse(page, 'DELETE');
        await stage.press('Escape');
        expect((await deleted).status()).toBe(204);
      });
    });
  }

  test('Stop pressed again after a failed Stop reaches the disc and returns to the menu', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const input = '**/disc-sessions/*/input';
      const reached: { event: string; status: number }[] = [];
      let stops = 0;
      await page.route(input, async route => {
        const sent = route.request().postDataJSON();
        if (sent.action !== 'playback') return route.continue();
        if (stops++ === 0) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
        const response = await route.fetch();
        reached.push({ event: sent.event, status: response.status() });
        await route.fulfill({ response });
      });
      try {
        await openDisc(app, screen, page, 'disc-hdmv');
        await screen.getByRole('button', 'Play Movie').tap();
        await waitForVideoPlayback(browser, screen);
        const failed = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/input')
          && response.request().postDataJSON().action === 'playback');
        // The failed Stop shows nothing while the feature plays. Wait until the page has read the whole 503.
        await page.evaluate(() => {
          (window as Window & { stopRead?: Promise<void> }).stopRead = new Promise<void>(resolve => {
            new PerformanceObserver((list, observer) => {
              if (list.getEntries().some(entry => new URL(entry.name).pathname.endsWith('/input'))) {
                observer.disconnect();
                resolve();
              }
            }).observe({ type: 'resource' });
          });
        });
        await screen.getByRole('button', 'Stop').tap();
        const response = await failed;
        expect(response.status()).toBe(503);
        await response.finished();
        await page.evaluate(async () => {
          await (window as Window & { stopRead?: Promise<void> }).stopRead;
          await new Promise(resolve => setTimeout(resolve));
        });
        await expect(screen.getByTestId('disc-play')).toBeVisible();
        await screen.getByRole('button', 'Stop').tap();
        await expect.poll(() => reached, { timeout: 45_000 }).toEqual([{ event: 'stopped', status: 200 }]);
        await expect(screen.getByRole('button', 'Play Movie')).toBeVisible();
        expect(stops).toBe(2);
      } finally {
        await page.unroute(input);
        if (await screen.getByTestId('disc-play').isVisible()) {
          await screen.getByTestId('disc-stage').press('Escape');
          await expect(screen.getByRole('button', 'Play Movie')).toBeVisible();
        }
        if (await screen.getByTestId('disc-stage').isVisible()) {
          const deletion = discResponse(page, 'DELETE');
          await screen.getByTestId('disc-stage').press('Escape');
          expect((await deletion).status()).toBe(204);
        }
      }
    });
  });

  test('opening focus never takes Disc menu back from the keyboard viewer', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-dvd', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await page.clock.install();
      await app.open('/vela/title/disc-dvd');
      const play = page.getByTestId('detail-play');
      await expect.poll(() => play.evaluate(element => document.activeElement === element)).toBe(true);
      await focusDiscMenu(page);
      const menu = page.getByTestId('detail-disc-menu');
      // Run past the opening-focus retry before activating the selected link.
      await page.clock.runFor(750);
      expect(await menu.evaluate(element => document.activeElement === element)).toBe(true);
      const creation = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/vela/v0/disc-sessions');
      await page.keyboard.press('Enter');
      const response = await creation;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({ titleId: 'disc-dvd' });
      await expect(screen.getByTestId('disc-stage')).toBeVisible();
      const deletion = discResponse(page, 'DELETE');
      await screen.getByTestId('disc-stage').press('Escape');
      expect((await deletion).status()).toBe(204);
    });
  });

  test('Blu-ray popup draws over the same playing player and resumes it', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await withWatchState(browser, 'disc-hdmv', async () => {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await openDisc(app, screen, page, 'disc-hdmv');
      await screen.getByRole('button', 'Play Movie').tap();
      const play = page.getByTestId('disc-play');
      await waitForVideoPlayback(browser, screen);
      const original = await play.elementHandle();
      const beforePopup = (await videoState(browser)).position;
      try {
        const popupButton = screen.getByRole('button', 'Popup menu');
        await expect(popupButton).toBeVisible();
        await popupButton.tap();
        await expect(screen.getByTestId('disc-popup')).toBeVisible();
        await expect(screen.getByRole('button', 'Resume')).toBeVisible();
        expect(await play.evaluate((node, original) => node === original, original)).toBe(true);
        await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(beforePopup + 0.15);
        await app.screenshot('disc-bluray-popup');
        await screen.getByRole('button', 'Resume').tap();
        await expect(screen.getByTestId('disc-popup')).toBeHidden();
        await expect(screen.getByTestId('disc-play')).toBeVisible();
        expect(await play.evaluate((node, original) => node === original, original)).toBe(true);
        await screen.getByRole('button', 'Top menu').tap();
        await expect(screen.getByRole('button', 'Play Movie')).toBeVisible();
        await expect(screen.getByTestId('disc-play')).toBeHidden();
      } finally {
        await original?.dispose();
        if (await screen.getByTestId('disc-stage').isVisible()) {
          const deletion = discResponse(page, 'DELETE');
          await screen.getByTestId('disc-stage').press('Escape');
          expect((await deletion).status()).toBe(204);
        }
      }
    });
  });
});
