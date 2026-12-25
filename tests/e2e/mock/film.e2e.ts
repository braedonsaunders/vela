import { expect, type App, type Locator, type Screen } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import type { PlaybackPlan, PlayerObservation } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback, waitForVideoReady } from './player-ready';
import { signInMockViewer } from './sign-in';

async function seekFraction(scrubber: Locator, fraction: number) {
  const box = await scrubber.boundingBox();
  expect(box).not.toBeNull();
  await scrubber.tap({ position: { x: Math.max(1, box!.width * fraction), y: Math.max(1, box!.height / 2) } });
}

async function admin(browser: Browser, path: string, body: Record<string, string | number | boolean>) {
  return browser.evaluate(async ({ path, body }) => (await fetch('/__admin/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status, { path, body });
}

async function position(scrubber: Locator) {
  return Number(await scrubber.getAttribute('aria-valuenow'));
}

async function signInForNativeOriginal(app: App, browser: Browser, screen: Screen) {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  // These cases exercise native file reads. An exposed WebGPU API without an
  // adapter can otherwise start the packet engine and fall back before the seek.
  await page.addInitScript(() => {
    if (Reflect.get(navigator, 'gpu')) Object.defineProperty(navigator, 'gpu', { value: undefined });
  });
}

async function originalLostRemaining(browser: Browser) {
  return browser.evaluate(async () => ((await (await fetch('/__admin/faults')).json()) as { originalLost409: number }).originalLost409);
}

const PRESSURE_DROP = 'episode-1-3';
const A_DISTANT_LIGHT = 'episode-1-4';
const EPISODES = [PRESSURE_DROP, A_DISTANT_LIGHT];

type RunningPage = ReturnType<typeof runningBrowserPage>;
interface UpNextSample { t: number; pos: number; card: boolean; secs: string | null; skip: boolean }
const UP_NEXT_RECORD = 'vela.e2e.upNextRecord';

/** Every playback the app starts from now on, by title, with the time it was asked for. */
function recordPlaybackStarts(page: RunningPage) {
  const seen: { titleId: string; t: number }[] = [];
  const record = (request: { method(): string; url(): string; postDataJSON(): unknown }) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/vela/v0/playback') return;
    seen.push({ titleId: String((request.postDataJSON() as { titleId?: unknown } | null)?.titleId), t: Date.now() });
  };
  page.on('request', record);
  return {
    titles: () => seen.map(entry => entry.titleId),
    includes: (titleId: string) => seen.some(entry => entry.titleId === titleId),
    at: (titleId: string) => seen.find(entry => entry.titleId === titleId)?.t ?? Number.NaN,
    stop: () => { page.off('request', record); },
  };
}

/**
 * From the next page load, the page records each video's ended event (listening on every shadow root as it is
 * created, before playback starts) and samples the Up Next card, its count and Skip credits every 100 ms.
 */
async function recordUpNext(page: RunningPage, browser: Browser) {
  await page.addInitScript(key => {
    if (localStorage.getItem(key) !== '1' || Reflect.get(window, '__upNextRecord')) return;
    const record = { ended: [] as { t: number; pos: number }[], samples: [] as UpNextSample[] };
    Reflect.set(window, '__upNextRecord', record);
    const onEnded = (event: Event) => {
      if (event.target instanceof HTMLMediaElement) record.ended.push({ t: Date.now(), pos: event.target.currentTime });
    };
    document.addEventListener('ended', onEnded, true);
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      root.addEventListener('ended', onEnded, true);
      return root;
    };
    setInterval(() => {
      let pos = -1;
      for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
        const video = element.shadowRoot?.querySelector('video');
        if (video) { pos = video.currentTime; break; }
      }
      record.samples.push({ t: Date.now(), pos, card: !!document.querySelector('[data-testid="player-up-next"]'),
        secs: document.querySelector('[data-testid="player-up-next-seconds"]')?.textContent ?? null,
        skip: !!document.querySelector('[data-testid="player-skip-credits"]') });
    }, 100);
  }, UP_NEXT_RECORD);
  await browser.evaluate(key => { localStorage.setItem(key, '1'); return true; }, UP_NEXT_RECORD);
}

async function upNextRecord(browser: Browser) {
  const record = await browser.evaluate(() => Reflect.get(window, '__upNextRecord') ?? null) as unknown as
    { ended: { t: number; pos: number }[]; samples: UpNextSample[] } | null;
  if (!record) throw new Error('The Up Next record was not installed on this page');
  return record;
}

async function stopRecordingUpNext(browser: Browser) {
  await browser.evaluate(key => { localStorage.removeItem(key); return true; }, UP_NEXT_RECORD);
}

/** Runs every cleanup step even when an earlier one fails, then throws the first failure. */
async function cleanUp(...steps: (() => Promise<unknown>)[]) {
  let failure: { error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

async function preserveWatchState(browser: Browser, titles: string[]) {
  const before = await browser.evaluate(async ids => Promise.all(ids.map(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  })), titles);

  return async () => {
    expect(await browser.evaluate(async ({ before, ids }) => Promise.all(ids.map(async (id, index) =>
      (await fetch('/__admin/download-watch/' + id, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before[index]),
      })).status)), { before, ids: titles })).toEqual(titles.map(() => 200));
  };
}

describe('Film deterministic release gate', () => {
  // Every case signs in afresh: an earlier case can rotate the server-side grant.
  test('the title keeps the played runtime and remaining time after Back and updates cached Search and Continue Watching', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      await app.open('/vela/search?q=The%20Last%20Observatory');
      const searchCard = screen.getByTestId(`title-${title}`).first();
      await searchCard.tap();
      await expect(screen.getByText(/90\s+min/).first()).toBeVisible();
      await screen.getByRole('button', 'Versions').tap();
      await screen.getByRole('radio', /^Auto\./).tap();
      await expect(screen.getByTestId('versions-sheet')).toBeHidden();
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const started = page.waitForResponse(response => response.ok() && response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/vela/v0/playback');
      await screen.getByTestId('detail-play').tap();
      const start = await started;
      const autoId = title + '-0000-4000-8000-000000000000';
      expect(start.request().postDataJSON().versionId).toBe(autoId);
      expect((await start.json() as PlaybackPlan).selectedVersionId).toBe(autoId);
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      const observed = page.waitForResponse(response => {
        const request = response.request();
        if (request.method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/observations')) return false;
        const sample = request.postDataJSON();
        return response.ok() && sample.state === 'playing' && sample.positionSeconds >= 65;
      });
      await browser.mouse.move(720, 440);
      await seekFraction(scrubber, 0.4);
      await expect.poll(() => position(scrubber)).toBeGreaterThan(65);
      await observed;
      await screen.getByRole('button', 'Close player').tap();
      await expect(screen.getByTestId('detail-play')).toHaveAttribute('aria-label', 'Resume · 2 min left');
      await expect(screen.getByText(/\b3\s+min\b/).first()).toBeVisible();
      await app.screenshot('film-title-played-runtime');
      const saved = await browser.evaluate(async id => {
        const response = await fetch('/__admin/download-watch/' + id);
        if (!response.ok) throw new Error('Reading the saved watch position failed');
        return response.json() as Promise<{ positionSeconds: number }>;
      }, title);
      expect(saved.positionSeconds).toBeGreaterThan(65);
      const percent = Math.round(saved.positionSeconds / 180 * 100);
      const progress = (label: string | null) => label?.match(/\b\d+% complete\b/)?.[0];
      await screen.getByTestId('detail-close').tap();
      await expect.poll(async () => progress(await page.getByTestId(`title-${title}`).first().getAttribute('aria-label')))
        .toBe(`${percent}% complete`);
      await app.screenshot('film-search-saved-progress');

      await screen.getByRole('link', 'Home', { exact: true }).tap();
      const continueCard = page.getByRole('heading', { name: 'Continue Watching', exact: true })
        .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]').getByTestId(`title-${title}`);
      await expect.poll(async () => progress(await continueCard.getAttribute('aria-label'))).toBe(`${percent}% complete`);
      await expect(screen.getByText('2 min left', { exact: true })).toBeVisible();
      await app.screenshot('film-continue-saved-progress');
    } catch (error) {
      await app.screenshot('film-title-runtime-failure');
      throw error;
    } finally {
      await app.open('/vela/');
      await restore();
    }
  });

  test('a slow first picture offers Retry and a different version', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    expect(await admin(browser, 'faults', { stallMs: 24_000, bootstrapDelayMs: 24_000 })).toBe(200);
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=0`);
      await expect(screen.getByTestId('watch-stage')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('vela-launch')).toBeHidden({ timeout: 45_000 });
      await expect(screen.getByRole('heading', 'Playback is taking longer than expected')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByText('Waiting for the first picture from this stream.')).toBeVisible();
      await expect(screen.getByRole('button', 'Try again')).toBeEnabled();
      await app.screenshot('film-slow-first-picture');
      await screen.getByRole('button', 'Play another version').tap();
      await expect(screen.getByRole('radio', /4K HDR10 Blu-ray/)).toBeEnabled();
      expect(await admin(browser, 'faults', { stallMs: 0, bootstrapDelayMs: 0 })).toBe(200);
      await waitForVideoReady(browser, screen);
      await expect(screen.getByRole('heading', 'Playback is taking longer than expected')).toBeHidden();
    } finally {
      expect(await admin(browser, 'faults', { stallMs: 0, bootstrapDelayMs: 0 })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('a slow playback request can start a different version before a session exists', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const firstVersion = `${title}-0000-4000-8000-000000000001`;
    const secondVersion = `${title}-0000-4000-8000-000000000002`;
    const requestFor = (versionId: string) => page.waitForRequest(request => request.method() === 'POST'
      && new URL(request.url()).pathname.endsWith('/playback') && request.postDataJSON().versionId === versionId);
    expect(await admin(browser, 'faults', { videoStartDelayOnceMs: 24_000 })).toBe(200);
    try {
      const first = requestFor(firstVersion);
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${firstVersion}`);
      await first;
      await expect(screen.getByText('Waiting for the server to start playback.')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByRole('button', 'Try again')).toBeEnabled();
      await app.screenshot('film-waiting-for-server');
      await screen.getByRole('button', 'Play another version').tap();
      const replacement = requestFor(secondVersion);
      await screen.getByRole('radio', /1080p WEB-DL/).tap();
      await replacement;
      await waitForVideoReady(browser, screen);
    } finally {
      expect(await admin(browser, 'faults', { videoStartDelayOnceMs: 0 })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('the failure screen can start another version after a terminal playback failure', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const version = `${title}-0000-4000-8000-000000000001`;
    const restore = await preserveWatchState(browser, [title]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const playback = /\/vela\/v0\/playback$/;
    try {
      await page.route(playback, route => route.request().method() === 'POST'
        ? route.fulfill({ status: 422, json: { error: { class: 'source', code: 'version_unavailable', message: 'This version could not open', retry: { allowed: false } } } })
        : route.continue(), { times: 1 });
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${version}`);
      await expect(screen.getByRole('heading', "Playback couldn't be started.")).toBeVisible({ timeout: 45_000 });
      await screen.getByRole('button', 'Try another version').tap();
      await expect(screen.getByRole('radio', /1080p WEB-DL/)).toBeEnabled();
      const replacement = page.waitForResponse(response => {
        const request = response.request();
        return request.method() === 'POST' && playback.test(new URL(request.url()).pathname)
          && request.postDataJSON().versionId === `${title}-0000-4000-8000-000000000002`;
      });
      await screen.getByRole('radio', /1080p WEB-DL/).tap();
      expect((await replacement).ok()).toBe(true);
    } finally {
      await page.unroute(playback);
      await app.open('/vela/');
      await restore();
    }
  });

  test('Playback info updates the source origin and release name after failover', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const firstReleaseName = 'The.Last.Observatory.2026.Extended.Theatrical.Edition.2160p.Dolby.Vision.HDR.TrueHD.Atmos.7.1.BluRay.Remux.mkv';
    const longOriginName = 'North Atlantic Independent Film, Television, and Documentary Archive Collection Connector';
    const firstOrigin = screen.getByText(longOriginName, { exact: true });
    const firstRelease = screen.getByText(firstReleaseName, { exact: true });
    try {
      await browser.setViewport({ width: 844, height: 390 });
      const started = page.waitForResponse(response => response.ok() && response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/vela/v0/playback');
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${title}-0000-4000-8000-000000000000`);
      const plan = await (await started).json() as PlaybackPlan;
      expect(plan.paths.find(path => path.id === plan.selectedPathId)?.releaseName).toBe(firstReleaseName);
      expect(plan.versions?.find(version => version.id === plan.playingVersionId)?.releaseName).toBeUndefined();
      await waitForVideoPlayback(browser, screen);
      await page.keyboard.press('i');
      const openedAt = (await videoState(browser)).position;
      await expect(screen.getByTestId('player-info-source')).toBeVisible();
      await expect(firstOrigin).toBeVisible();
      await expect(firstRelease).toBeVisible();
      expect(await page.getByText(longOriginName, { exact: true }).evaluate(text => ({
        overflows: text.scrollWidth > text.clientWidth,
        textOverflow: getComputedStyle(text).textOverflow,
        whiteSpace: getComputedStyle(text).whiteSpace,
      }))).toEqual({ overflows: true, textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
      await expect(screen.getByText('4K Dolby Vision Remux · TrueHD Atmos 7.1', { exact: true })).toBeVisible();
      await expect(screen.getByText('HEVC · Theatrical · 63.1 GB', { exact: true })).toBeVisible();
      await expect(screen.getByText('Original file', { exact: true })).toBeVisible();
      for (const viewport of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
        await browser.setViewport(viewport);
        await expect.poll(() => page.getByText(firstReleaseName, { exact: true }).evaluate(text => {
          const range = document.createRange();
          range.selectNodeContents(text);
          const bottom = text.getBoundingClientRect().bottom;
          return new Set(Array.from(range.getClientRects()).filter(rect => rect.top < bottom).map(rect => rect.top)).size;
        })).toBe(2);
        await expect.poll(() => page.getByTestId('player-info').evaluate(card => {
          const source = card.querySelector('[data-testid="player-info-source"]');
          const lastRow = source?.lastElementChild?.getBoundingClientRect();
          const bounds = card.getBoundingClientRect();
          const scrubber = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
          return !!lastRow && lastRow.height > 0 && lastRow.top >= bounds.top && lastRow.bottom <= bounds.bottom
            && !!scrubber && scrubber.height > 0 && bounds.bottom <= scrubber.top;
        })).toBe(true);
        await app.screenshot(`playback-info-long-plugin-${viewport.width}x${viewport.height}`);
      }

      // Exercise the card after the normal 3.5 s controls idle deadline.
      await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(openedAt + 4);
      await browser.setViewport({ width: 667, height: 201 });
      await expect.poll(() => page.getByTestId('player-info').evaluate(card => {
        const scrubber = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
        const bounds = card.getBoundingClientRect();
        return !!scrubber && scrubber.height > 0 && bounds.height > 2 && bounds.bottom <= scrubber.top;
      })).toBe(true);

      await app.screenshot('playback-info-667x201');
      await browser.setViewport({ width: 667, height: 90 });
      await expect(screen.getByTestId('player-info')).toBeHidden();

      await browser.setViewport({ width: 844, height: 390 });
      await expect(firstOrigin).toBeVisible();
      expect(await admin(browser, 'failover', {})).toBe(200);
      const rtlOriginName = 'أرشيف الأفلام المستقلة';
      const rtlReleaseName = 'The.Last.Observatory.1080p.WEB-DL.mkv';
      await expect(screen.getByText(rtlOriginName, { exact: true })).toBeVisible();
      await expect(screen.getByText(rtlReleaseName, { exact: true })).toBeVisible();
      expect(await page.getByText(rtlOriginName, { exact: true }).evaluate(text => getComputedStyle(text).direction)).toBe('rtl');
      expect(await page.getByText(rtlReleaseName, { exact: true }).evaluate(text => ({
        direction: getComputedStyle(text).direction,
        fits: text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight,
      }))).toEqual({ direction: 'ltr', fits: true });
      await expect(firstOrigin).toBeHidden();
      await expect(firstRelease).toBeHidden();
      await app.screenshot('playback-info-rtl-origin');
    } finally {
      await browser.setViewport({ width: 1280, height: 800 });
      await app.open('/vela/');
      await restore();
    }
  });

  test('versions report the release actually playing after failover', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/title-1-1');
    await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible({ timeout: 45_000 });
    await screen.getByRole('button', 'Versions').tap();
    await expect(screen.getByTestId('versions-sheet')).toBeVisible();
    await expect(screen.getByText('Remembered')).toBeVisible();
    await expect(screen.getByRole('radio', /4K HDR10 Blu-ray/)).toBeEnabled();
    await expect(screen.getByRole('radio', /Director’s Cut/)).toBeDisabled();
    await screen.getByRole('radio', /4K Dolby Vision Remux/).tap();
    await expect(screen.getByTestId('versions-sheet')).toBeHidden();
    await screen.getByTestId('detail-play').tap();

    await waitForVideoReady(browser, screen);
    expect(await browser.evaluate(async () => (await fetch('/__admin/failover', { method: 'POST' })).status)).toBe(200);
    await screen.getByTestId('player-quality-button').tap();
    await expect(screen.getByRole('radio', /1080p WEB-DL · DD\+ 5\.1.*Playing now/)).toBeVisible({ timeout: 45_000 });
    await screen.getByTestId('player-quality-button').tap();
    await screen.getByRole('button', 'Close player').tap();
  });

  test('a failed version switch restarts the previous release and continues from its position', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const title = 'title-1-1';
    const versionId = `${title}-0000-4000-8000-000000000001`;
    const autoVersionId = `${title}-0000-4000-8000-000000000000`;
    const requestedVersionId = `${title}-0000-4000-8000-000000000002`;
    const restore = await preserveWatchState(browser, [title]);
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=65&versionId=${autoVersionId}`);
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      await expect.poll(() => position(scrubber)).toBeGreaterThanOrEqual(65);
      expect(await admin(browser, 'faults', { failVersionSwitchOnce: true })).toBe(200);
      await browser.evaluate(async () => {
        await fetch('/__e2e/last-playback', { method: 'DELETE' });
        return null;
      });
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      const replacement = screen.getByRole('radio', /^1080p WEB-DL/);
      await expect(replacement).toBeEnabled();
      await expect(replacement).toHaveAttribute('aria-checked', 'false');
      const cursor = await position(scrubber);
      const [refusal] = await Promise.all([
        page.waitForResponse(response => {
          const request = response.request();
          if (request.method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/commands')) return false;
          const command = request.postDataJSON();
          return command.kind === 'version' && command.versionId === requestedVersionId;
        }),
        replacement.press('Enter'),
      ]);
      expect(refusal.status()).toBe(409);
      expect(await refusal.json()).toMatchObject({ error: { code: 'version_switch_failed' } });
      await expect(screen.getByTestId('player-version-notice')).toHaveText(/^Could not switch version\./);
      await app.screenshot('film-version-switch-rollback');
      await expect.poll(() => browser.evaluate(async () => {
        const response = await fetch('/__e2e/last-playback');
        return response.ok ? await response.json() : null;
      })).toMatchObject({ titleId: title, versionId });
      await expect.poll(() => position(scrubber), { timeout: 45_000 }).toBeGreaterThan(cursor + 1);
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Pause');
    } finally {
      expect(await admin(browser, 'faults', { failVersionSwitchOnce: false })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('a stale seek never moves the replacement release', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const seekRequests: number[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/commands')) return;
      const command = request.postDataJSON();
      if (command.kind === 'seek') seekRequests.push(command.sourceGeneration);
    });
    try {
      const started = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/playback') && response.ok());
      await app.open(`/vela/watch/${title}?positionSeconds=65&versionId=${title}-0000-4000-8000-000000000000`);
      const first: PlaybackPlan = await (await started).json();
      await waitForVideoPlayback(browser, screen);
      // This fault refuses a server seek. A fast native file reader can buffer the
      // target before input, so expose only the nearby buffer until the command is sent.
      await page.evaluate(async () => {
        const video = Array.from(document.querySelectorAll('[data-testid="watch-stage"] *'))
          .map(element => element.shadowRoot?.querySelector('video')).find(Boolean);
        if (!video) throw new Error('Missing native playback video');
        const buffered = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'buffered')!.get!;
        Object.defineProperty(video, 'buffered', { configurable: true, get() {
          const ranges: TimeRanges = buffered.call(video);
          return { length: ranges.length, start: (i: number) => ranges.start(i),
            end: (i: number) => Math.max(ranges.start(i), Math.min(ranges.end(i), video.currentTime + 2)) };
        } });
        await new Promise(resolve => setTimeout(resolve, 300));
        video.dispatchEvent(new Event('progress'));
        await new Promise(resolve => requestAnimationFrame(resolve));
        window.addEventListener('vela-test-seek-refused', () => Reflect.deleteProperty(video, 'buffered'), { once: true });
      });
      const fault = new URL(`/__admin/sessions/${first.sessionId}/switch-before-seek`, page.url());
      expect((await page.request.post(fault.href)).status()).toBe(204);
      const refused = page.waitForResponse(response => response.status() === 409 &&
        new URL(response.url()).pathname.endsWith(`/sessions/${first.sessionId}/commands`) &&
        response.request().postDataJSON().kind === 'seek');
      await seekFraction(screen.getByTestId('player-scrub'), 0.8);
      const rejection = await (await refused).json();
      await page.evaluate(() => window.dispatchEvent(new Event('vela-test-seek-refused')));
      expect(rejection).toMatchObject({ error: { code: 'stale_generation',
        currentGenerations: { sourceGeneration: first.sourceGeneration + 1, seekGeneration: first.seekGeneration + 1 } } });

      await screen.getByTestId('player-quality-button').tap();
      await expect(screen.getByRole('radio', /1080p WEB-DL · DD\+ 5\.1.*Playing now/)).toBeVisible();
      await screen.getByTestId('player-quality-button').tap();
      await waitForVideoPlayback(browser, screen);
      expect(seekRequests).toEqual([first.sourceGeneration]);
      expect((await videoState(browser)).position).toBeLessThan(110);
      expect(await position(screen.getByTestId('player-scrub'))).toBeLessThan(110);
      await app.screenshot('stale-seek-keeps-replacement-position');
    } finally {
      await app.open('/vela/');
      await restore();
    }
  });

  test('alternating releases under Auto stop with a version error after a slow start', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const auto = `${title}-0000-4000-8000-000000000000`;
    const traceUrl = new URL('/__admin/video-playback-trace', page.url());
    type Start = { sessionId: string; sourceGeneration: number; selectedVersionId: string };
    type Trace = {
      starts: Partial<Start>[];
      observations: Record<string, number[]>;
      slowStartup: { dropEvents: boolean };
      stops: Pick<Start, 'sessionId' | 'sourceGeneration'>[];
    };
    const trace = async (): Promise<Trace> => {
      const response = await fetch(traceUrl);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect((await page.request.post(traceUrl.href, { data: { titleId: title, slowStartup: true } })).status()).toBe(200);
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${auto}`);
      await waitForVideoPlayback(browser, screen);
      const { starts, slowStartup } = await trace();
      expect(slowStartup.dropEvents).toBe(false);
      expect(starts).toEqual([{ sessionId: expect.any(String), sourceGeneration: expect.any(Number), selectedVersionId: auto }]);
      const start = starts[0] as Start;
      for (let change = 1; change <= 3; change++) {
        const response = await fetch(new URL(`/__admin/sessions/${start.sessionId}/alternate-version`, page.url()), { method: 'POST' });
        expect(response.status).toBe(200);
        const generation = start.sourceGeneration + change;
        expect(await response.json()).toEqual({ sourceGeneration: generation });
        if (change < 3) {
          await expect.poll(async () => (await trace()).observations[start.sessionId] ?? []).toContain(generation);
        }
      }
      await expect(screen.getByText('The server repeatedly switched playback versions.')).toBeVisible();
      await expect(screen.getByRole('button', 'Use Auto')).toHaveCount(0);
      const stop = { sessionId: start.sessionId, sourceGeneration: start.sourceGeneration + 3 };
      await expect.poll(async () => (await trace()).stops).toEqual([stop]);
      expect((await trace()).starts).toEqual([start]);
      await app.screenshot('alternating-versions-stopped');
    } finally {
      expect((await fetch(traceUrl, { method: 'DELETE' })).status).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('an acknowledged version switch that keeps the old release explains why', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=65&versionId=${title}-0000-4000-8000-000000000001`);
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      const outgoing = screen.getByRole('radio', /4K Dolby Vision Remux/);
      const requested = screen.getByRole('radio', /1080p WEB-DL/);
      await expect(outgoing).toHaveAttribute('aria-checked', 'true');
      const cursor = await position(scrubber);
      expect(await admin(browser, 'faults', { keepVersionOnSwitchOnce: true })).toBe(200);
      await requested.tap();
      await expect(screen.getByTestId('player-version-notice')).toHaveText(
        'Could not switch version. The server returned a different release.');
      await expect(outgoing).toHaveAttribute('aria-checked', 'true');
      await expect(requested).toHaveAttribute('aria-checked', 'false');
      await expect.poll(() => position(scrubber)).toBeGreaterThan(cursor);
      await app.screenshot('film-version-switch-kept-release');
      await requested.tap();
      await expect(requested).toHaveAttribute('aria-checked', 'true');
      await expect(screen.getByTestId('player-version-notice')).toBeHidden();
    } finally {
      expect(await admin(browser, 'faults', { keepVersionOnSwitchOnce: false })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('an ineligible cached version shows its delivery reason and can play with Auto', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const reason = 'This server has no way to play this version on this device.';
    try {
      await app.open(`/vela/title/${title}`);
      await screen.getByRole('button', 'Versions').tap();
      await expect(screen.getByRole('radio', /Director’s Cut.*no way to play/)).toBeDisabled();
      await expect(screen.getByText(reason, { exact: true })).toBeVisible();
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${title}-0000-4000-8000-000000000004`);
      await expect(screen.getByText(reason, { exact: true })).toBeVisible();
      await expect(screen.getByTestId('player-retry')).toBeHidden();
      await app.screenshot('film-version-ineligible-reason');
      await screen.getByTestId('player-use-automatic').tap();
      await waitForVideoPlayback(browser, screen);
    } finally {
      await app.open('/vela/');
      await restore();
    }
  });

  test('an unresponsive version switch restores the previous release from the current position', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const versionId = `${title}-0000-4000-8000-000000000002`;
    const restore = await preserveWatchState(browser, [title]);
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=65&versionId=${versionId}`);
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      await expect.poll(() => position(scrubber)).toBeGreaterThanOrEqual(65);
      expect(await admin(browser, 'faults', { versionSwitchStallMs: 18_000, videoStartDelayOnceMs: 1_500 })).toBe(200);
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      const cursor = await position(scrubber);
      await screen.getByRole('radio', /4K Dolby Vision Remux/).tap();
      const started = performance.now();
      await expect(screen.getByTestId('player-version-notice')).toHaveText(
        /^Could not switch version\./, { timeout: 45_000 });
      expect(performance.now() - started).toBeGreaterThan(10_000);
      await expect(screen.getByTestId('player-use-automatic-version')).toHaveCount(0);
      await app.screenshot('film-version-switch-timeout');
      await expect.poll(() => browser.evaluate(async () => {
        const response = await fetch('/__e2e/last-playback');
        if (!response.ok) return null;
        const request = await response.json();
        return request;
      })).toMatchObject({ titleId: title, versionId });
      await expect.poll(() => position(scrubber)).toBeGreaterThanOrEqual(cursor);
    } finally {
      expect(await admin(browser, 'faults', { versionSwitchStallMs: 0, videoStartDelayOnceMs: 0 })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('Quality explains the lower output when the selected 4K source is limited', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    expect(await admin(browser, 'faults', { limit4kDelivery: true })).toBe(200);
    try {
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      // Both native and WebGPU playback report frames and progress to the server.
      const playing = page.waitForResponse(response => {
        const request = response.request();
        if (!response.ok() || request.method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/observations')) return false;
        const sample = request.postDataJSON() as PlayerObservation;
        return sample.state === 'playing' && sample.positionSeconds > 0 && (sample.totalFrames ?? 0) > 0;
      }, { timeout: 45_000 });
      await app.open(`/vela/watch/${title}?positionSeconds=0&versionId=${title}-0000-4000-8000-000000000001`);
      await playing;
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      await expect(screen.getByText(/Playing (?:720p|540p|360p): this device can’t play 4K from this version here\./)).toBeVisible();
      await app.screenshot('film-limited-4k-quality');
    } finally {
      await app.open('/vela/');
      await restore();
      expect(await admin(browser, 'faults', { limit4kDelivery: false })).toBe(200);
    }
  });

  test('intro, credits, and final credits expose the right actions', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    const restore = await preserveWatchState(browser, EPISODES);
    try {
      await app.open('/vela/watch/' + PRESSURE_DROP + '?positionSeconds=0');
      await expect(screen.getByText('S1 · E3 · Pressure Drop')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      const scrubber = screen.getByTestId('player-scrub');
      await waitForVideoPlayback(browser, screen);
      const seekToMarker = async (seconds: number) => {
        await browser.mouse.move(720, 350 + seconds);
        await seekFraction(scrubber, seconds / 180);
      };
      const waitForSkip = async (seconds: number) => {
        await expect.poll(async () => {
          const video = await videoState(browser);
          return video.hasFrame && !video.seeking && video.position >= seconds - 0.5;
        }, { timeout: 45_000 }).toBe(true);
      };

      await seekToMarker(10);
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const intro = page.getByTestId('player-skip-intro');
      // The control floats lower when the rest of the chrome goes idle.
      await expect.poll(() => page.getByTestId('player-toggle').evaluate(control => {
        for (let node: Element | null = control; node; node = node.parentElement) {
          if (getComputedStyle(node).opacity === '0') return true;
        }
        return false;
      })).toBe(true);
      const movement = await intro.evaluate(async button => {
        const before = button.getBoundingClientRect().y;
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', buttons: 1, bubbles: true }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const after = button.getBoundingClientRect().y;
        button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }));
        return Math.abs(after - before);
      });
      expect(movement).toBeLessThan(1);
      await app.screenshot('film-skip-intro');
      await intro.press('Enter');
      await waitForSkip(25);
      await expect(screen.getByTestId('player-skip-intro')).toBeHidden();

      await seekToMarker(145);
      await expect(screen.getByTestId('player-skip-credits')).toBeVisible({ timeout: 45_000 });
      await screen.getByTestId('player-skip-credits').tap();
      await waitForSkip(155);
      await expect(screen.getByTestId('player-skip-credits')).toBeHidden();

      await seekToMarker(170);
      await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light', { timeout: 45_000 });
      await screen.getByRole('button', 'Play now').tap();
      await expect(screen.getByText('S1 · E4 · A Distant Light')).toBeVisible({ timeout: 45_000 });
    } catch (error) {
      await app.screenshot('film-skip-before-cleanup');
      throw error;
    } finally {
      const close = screen.getByRole('button', 'Close player');
      try {
        if (await close.isVisible()) await close.press('Enter');
      } finally {
        await app.open('/vela/');
        await restore();
      }
    }
  });

  test('a film returns to its existing detail page after natural playback ends', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await app.open('/vela/');
      await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible();
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      await screen.getByTestId('hero-more').press('Enter');
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/vela/title/${title}`);
      const play = screen.getByTestId('detail-play');
      await play.press('Enter');
      await waitForVideoPlayback(browser, screen);
      await browser.mouse.move(720, 440);
      await seekFraction(screen.getByTestId('player-scrub'), 0.96);
      await expect(screen.getByTestId('watch-stage')).toBeHidden({ timeout: 45_000 });
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/vela/title/${title}`);
      await expect(play).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('detail-play');
      expect(await browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json())?.played, title)).toBe(true);
      await page.goBack();
      await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/');
    } finally {
      await app.open('/vela/');
      await admin(browser, 'sidecar', { enabled: false });
      await restore();
    }
  });

  test('the last episode returns to the show after natural playback ends', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const episode = 'episode-2-24';
    const restore = await preserveWatchState(browser, [episode]);
    try {
      expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await app.open(`/vela/watch/${episode}?positionSeconds=172`);
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByRole('heading', 'Meridian Station')).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/show-meridian');
      await expect(screen.getByTestId('watch-stage')).toBeHidden();
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('detail-play');
      expect(await browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json())?.played, episode)).toBe(true);
    } finally {
      await app.open('/vela/');
      await admin(browser, 'sidecar', { enabled: false });
      await restore();
    }
  });

  test('a server end before the first frame shows a start failure and Retry plays', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      expect(await admin(browser, 'faults', { endVideoAtStart: 1 })).toBe(200);
      await app.open(`/vela/watch/${title}?positionSeconds=0`);
      await expect(screen.getByRole('heading', "Playback couldn't be started.")).toBeVisible();
      await expect(screen.getByText('The encoder could not open the source.', { exact: true })).toBeVisible();
      await expect(screen.getByText('Playback interrupted', { exact: true })).toBeHidden();
      expect((await videoState(browser)).hasFrame).toBe(false);
      await app.screenshot('film-server-end-before-first-frame');
      await screen.getByRole('button', 'Try again').tap();
      await waitForVideoPlayback(browser, screen);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await admin(browser, 'faults', { endVideoAtStart: 0 });
      await app.open('/vela/');
      await restore();
    }
  });

  test('an unsupported Vela build names the server update required by negotiation', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    try {
      expect(await admin(browser, 'faults', { unsupportedClientBuild: true })).toBe(200);
      await app.open('/vela/watch/title-1-1?positionSeconds=0');
      await expect(screen.getByRole('heading', 'This server needs updating to work with this version of Vela.')).toBeVisible();
      await expect(screen.getByText('Playback interrupted', { exact: true })).toBeHidden();
      await expect(screen.getByRole('button', 'Try again')).toBeHidden();
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      await app.screenshot('film-server-needs-updating');
      await app.open('/vela/');
      await expect(screen.getByRole('alert').getByText('This server needs updating to work with this version of Vela.', { exact: true })).toBeVisible();
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
    } finally {
      await admin(browser, 'faults', { unsupportedClientBuild: false });
      await app.open('/vela/');
    }
  });

  test('a server stop mid-episode interrupts playback and Retry resumes the same episode', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const restore = await preserveWatchState(browser, EPISODES);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    try {
      expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
      await app.open(`/vela/watch/${PRESSURE_DROP}?positionSeconds=45`);
      await waitForVideoPlayback(browser, screen);
      const observed = await page.waitForResponse(response => {
        const request = response.request();
        if (request.method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/observations')) return false;
        const sample = request.postDataJSON();
        return response.ok() && sample.state === 'playing' && sample.positionSeconds >= 45;
      });
      const sessionId = new URL(observed.url()).pathname.split('/').at(-2)!;
      expect(await admin(browser, 'end-playback', { sessionId })).toBe(200);

      await expect(screen.getByText('Playback interrupted', { exact: true })).toBeVisible();
      await expect(screen.getByText("Playback couldn't be started.", { exact: true })).toBeHidden();
      await expect(screen.getByTestId('player-up-next')).toBeHidden();
      expect(new URL(await browser.url()).pathname).toBe(`/vela/watch/${PRESSURE_DROP}`);
      expect(await browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json()).played, PRESSURE_DROP)).toBe(false);
      await app.screenshot('film-server-interrupted');
      const restarted = page.waitForRequest(request => request.method() === 'POST' &&
        new URL(request.url()).pathname === '/vela/v0/playback');
      await screen.getByRole('button', 'Try again').tap();
      const resume = (await restarted).postDataJSON();
      expect(resume.titleId).toBe(PRESSURE_DROP);
      expect(resume.positionSeconds).toBeGreaterThanOrEqual(45);
      expect(resume.positionSeconds).toBeLessThan(90);
      await waitForVideoPlayback(browser, screen);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await app.open('/vela/');
      await admin(browser, 'sidecar', { enabled: false });
      await restore();
    }
  });

  test('a server stop while paused in final credits interrupts the episode', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const restore = await preserveWatchState(browser, EPISODES);
    try {
      expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
      await app.open(`/vela/watch/${PRESSURE_DROP}?positionSeconds=45`);
      await waitForVideoPlayback(browser, screen);
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-toggle').press('Enter');
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');
      await seekFraction(screen.getByTestId('player-scrub'), 166 / 180);
      await expect.poll(async () => {
        const video = await videoState(browser);
        return video.paused && !video.seeking && video.position >= 165 && video.position < 174.6;
      }).toBe(true);
      // The initial plan can be replaced as the player picks a playable route.
      // End the mock session actually supplying the paused credits frame.
      const sessionId = await browser.evaluate<string | null>(() => {
        for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
          const video = element.shadowRoot?.querySelector('video');
          if (video?.currentSrc) return new URL(video.currentSrc).pathname.match(/\/sessions\/media\/([^/]+)/)?.[1] ?? null;
        }
        return null;
      });
      if (!sessionId) throw new Error('Expected the paused video to have a mock playback session');
      expect(await admin(browser, 'end-playback', { sessionId })).toBe(200);
      await expect(screen.getByText('Playback interrupted', { exact: true })).toBeVisible();
      await expect(screen.getByTestId('player-up-next')).toBeHidden();
      expect(new URL(await browser.url()).pathname).toBe(`/vela/watch/${PRESSURE_DROP}`);
      expect(await browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json()).played, PRESSURE_DROP)).toBe(false);
      await app.screenshot('film-paused-final-credits-interrupted');
    } finally {
      await app.open('/vela/');
      await admin(browser, 'sidecar', { enabled: false });
      await restore();
    }
  });

  test('tail credits offer Up next and autoplay the following episode', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    const restore = await preserveWatchState(browser, EPISODES);
    try {
      await app.open('/vela/watch/' + PRESSURE_DROP + '?positionSeconds=162');
      await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light', { timeout: 45_000 });
      await expect(screen.getByRole('button', 'Play now')).toBeEnabled();
      await expect(screen.getByRole('button', 'Keep watching')).toBeEnabled();
      await expect(screen.getByTestId('player-up-next-seconds')).toHaveText(/^Starts in [1-9] s$/);
      await expect.poll(async () => browser.evaluate(async () => {
        const response = await fetch('/__e2e/last-playback');
        return response.ok ? (await response.json()).titleId : '';
      }), { timeout: 45_000 }).toBe(A_DISTANT_LIGHT);
      await expect(screen.getByTestId('player-up-next')).toBeHidden();
      await expect.poll(() => browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json())?.played, PRESSURE_DROP)).toBe(true);
      await expect(screen.getByText('S1 · E4 · A Distant Light', { exact: true })).toBeVisible({ timeout: 45_000 });
      await waitForVideoPlayback(browser, screen);
    } finally {
      const close = screen.getByRole('button', 'Close player');
      if (await close.isVisible()) await close.tap();
      await app.open('/vela/');
      await restore();
    }
  });

  test('credits followed by a scene offer Up next over the tail and advance only at the real end', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    const restore = await preserveWatchState(browser, EPISODES);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const starts = recordPlaybackStarts(page);
    try {
      expect(await admin(browser, 'faults', { creditsBeforeScene: true })).toBe(200);
      // Credits run from 130 to 165 s and a scene follows to the end at 180 s. The card starts the 10 s
      // countdown before the end, so it reaches zero as the scene ends. Opening at 150 s leaves 20 s of playback
      // before the card and 10 s more to the end; each wait allows several times that for a slow runner.
      await recordUpNext(page, browser);
      await app.open('/vela/watch/' + PRESSURE_DROP + '?positionSeconds=150');
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light', { timeout: 60_000 });
      await app.screenshot('up-next-after-credits-countdown');
      await expect.poll(() => starts.includes(A_DISTANT_LIGHT), { timeout: 60_000 }).toBe(true);
      await expect(screen.getByText('S1 · E4 · A Distant Light', { exact: true })).toBeVisible({ timeout: 45_000 });
      const { ended, samples } = await upNextRecord(browser);
      // The episode's own end of file, seen by the video element itself.
      expect(ended.length).toBeGreaterThan(0);
      const endedAt = ended[0]!.t;
      expect(ended[0]!.pos).toBeGreaterThan(179);
      // The next episode started only after that end.
      expect(starts.at(A_DISTANT_LIGHT)).toBeGreaterThanOrEqual(endedAt);
      const before = samples.filter(sample => sample.t < endedAt && sample.pos >= 0);
      // Skip credits through the credits, and no card until the countdown's start in the scene.
      expect(before.some(sample => sample.skip && sample.pos >= 150 && sample.pos < 165)).toBe(true);
      expect(before.filter(sample => sample.card).every(sample => sample.pos >= 169.5)).toBe(true);
      // The countdown shows the time left to the end of the scene.
      const counted = before.flatMap(sample => {
        const match = sample.card && /^Starts in ([1-9]\d*) s$/.exec(sample.secs ?? '');
        return match ? [{ t: sample.t, pos: sample.pos, secs: Number(match[1]) }] : [];
      });
      for (const entry of counted) expect(Math.abs(entry.secs - (180 - entry.pos))).toBeLessThanOrEqual(2.5);
      // See the count drop from at least eight seconds near the start to at most three near EOF.
      const early = counted.findIndex(entry => entry.pos <= 173 && entry.secs >= 8);
      expect(early).toBeGreaterThanOrEqual(0);
      expect(counted.slice(early + 1).some(entry => entry.pos >= 177 && entry.secs <= 3)).toBe(true);
      // Only when playback kept pace with the clock while the card counted (no stall) do its seconds only go down;
      // after a stall the count may go up to the real time left, which the model tests cover.
      const first = counted[0]!;
      const last = counted.at(-1)!;
      if ((last.t - first.t) / 1000 - (last.pos - first.pos) < 0.5) {
        for (let i = 1; i < counted.length; i++) expect(counted[i]!.secs).toBeLessThanOrEqual(counted[i - 1]!.secs);
      }
    } finally {
      starts.stop();
      // Leaving the page closes the player; each step runs even if an earlier one fails.
      await cleanUp(
        () => stopRecordingUpNext(browser),
        async () => expect(await admin(browser, 'faults', { creditsBeforeScene: false })).toBe(200),
        () => app.open('/vela/'),
        restore,
      );
    }
  });

  test('Keep watching after credits followed by a scene lets the episode play to its end', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    const restore = await preserveWatchState(browser, EPISODES);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const starts = recordPlaybackStarts(page);
    try {
      expect(await admin(browser, 'faults', { creditsBeforeScene: true })).toBe(200);
      await recordUpNext(page, browser);
      await app.open('/vela/watch/' + PRESSURE_DROP + '?positionSeconds=166');
      await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light', { timeout: 60_000 });
      await screen.getByRole('button', 'Keep watching').tap();
      await expect(screen.getByTestId('player-up-next')).toBeHidden();
      const keptAt = await browser.evaluate(() => Date.now());
      // The episode plays to its end and the player returns to the show, settled on its Play button.
      await expect.poll(() => new URL(page.url()).pathname, { timeout: 60_000 }).toBe('/vela/title/show-meridian');
      await expect(screen.getByTestId('watch-stage')).toBeHidden();
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('detail-play');
      await expect.poll(() => browser.evaluate(async id =>
        (await (await fetch('/__admin/download-watch/' + id)).json())?.played, PRESSURE_DROP)).toBe(true);
      const { ended, samples } = await upNextRecord(browser);
      // The video reached its own end of file; the card was not seen again in the sampled checks after Keep
      // watching, and the next episode never started.
      expect(ended.length).toBeGreaterThan(0);
      expect(ended[0]!.pos).toBeGreaterThan(179);
      expect(samples.some(sample => sample.t > keptAt && sample.card)).toBe(false);
      expect(starts.titles()).toContain(PRESSURE_DROP);
      expect(starts.titles()).not.toContain(A_DISTANT_LIGHT);
    } finally {
      starts.stop();
      await cleanUp(
        () => stopRecordingUpNext(browser),
        async () => expect(await admin(browser, 'faults', { creditsBeforeScene: false })).toBe(200),
        () => app.open('/vela/'),
        restore,
      );
    }
  });

  test('a slow original range seek keeps the same session', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const observations = /\/vela\/v0\/sessions\/[^/]+\/observations$/;
    const playing = new Map<string, number>();
    await browser.route(observations, route => {
      const observation = JSON.parse(route.request.postData ?? '{}');
      const id = new URL(route.request.url).pathname.split('/').at(-2)!;
      if (observation.state === 'playing') playing.set(id, observation.positionSeconds);
      return route.continue();
    });
    try {
      expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
      expect(await admin(browser, 'faults', { bandwidthBps: 3_000_000, originalRangeDelayMs: 1400 })).toBe(200);
      await app.open(`/vela/watch/${title}?positionSeconds=0`);
      await waitForVideoPlayback(browser, screen);
      await expect.poll(() => playing.size).toBe(1);
      const [sessionId] = playing.keys();
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const range = page.waitForResponse(response => response.status() === 206 &&
        new URL(response.url()).pathname.endsWith('/direct.mp4') &&
        /^bytes=[1-9]/.test(response.request().headers().range ?? ''));
      await browser.mouse.move(720, 440);
      await seekFraction(screen.getByTestId('player-scrub'), 0.65);
      expect(new URL((await range).url()).pathname.split('/').includes(sessionId!)).toBe(true);
      await expect.poll(() => playing.get(sessionId!) ?? 0, { timeout: 45_000 }).toBeGreaterThan(110);
      expect(playing.size).toBe(1);
    } finally {
      try {
        await browser.mouse.move(120, 120);
        const close = screen.getByRole('button', 'Close player');
        if (await close.isVisible()) {
          await close.press('Enter');
          await expect(screen.getByTestId('watch-stage')).toBeHidden();
        }
        await app.open('/vela/');
        await restore();
      } finally {
        await browser.unroute(observations);
        await admin(browser, 'faults', { bandwidthBps: 0, originalRangeDelayMs: 0 });
        await admin(browser, 'sidecar', { enabled: false });
      }
    }
  });

  test('a lost original reopens the replacement at the held position and names its release', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    await app.open('/vela/title/title-1-1');
    expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
    try {
      // Leave later parts of the original unbuffered so the seek requests a new byte range.
      expect(await admin(browser, 'faults', { bandwidthBps: 3_000_000 })).toBe(200);
      await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible({ timeout: 45_000 });
      await screen.getByRole('button', 'Versions').tap();
      await screen.getByRole('radio', /4K Dolby Vision Remux/).tap();
      await expect(screen.getByTestId('versions-sheet')).toBeHidden();
      await screen.getByTestId('detail-play').tap();
      await expect(screen.getByRole('button', 'Close player')).toBeVisible({ timeout: 45_000 });
      // Exercise recovery after playback started. The scrubber can be enabled
      // while the native video is still opening or settling its initial position.
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      await seekFraction(scrubber, 0.35);
      await expect.poll(async () => {
        const video = await videoState(browser);
        return video.hasFrame && !video.seeking ? video.position : 0;
      }, { timeout: 45_000 }).toBeGreaterThan(55);

      expect(await admin(browser, 'faults', { originalLost409: 1, originalLostAfterSeek: true, originalLostVersionUnavailable: false })).toBe(200);
      await browser.mouse.move(720, 700);
      await seekFraction(scrubber, 0.55);
      await expect.poll(() => originalLostRemaining(browser)).toBe(0);
      await browser.mouse.move(720, 700);
      await screen.getByTestId('player-quality-button').tap();
      await expect(screen.getByRole('radio', /1080p WEB-DL · DD\+ 5\.1.*Playing now/)).toBeVisible({ timeout: 45_000 });
      await expect.poll(async () => {
        const video = await videoState(browser);
        return video.hasFrame && !video.seeking ? video.position : 0;
      }, { timeout: 45_000 }).toBeGreaterThan(90);
      await expect.poll(() => position(scrubber), { timeout: 45_000 }).toBeGreaterThan(90);
      await screen.getByTestId('player-quality-button').tap();
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await admin(browser, 'faults', { bandwidthBps: 0, originalLost409: 0, originalLostAfterSeek: false, originalLostTruncate: 0, originalLostVersionUnavailable: false });
      await admin(browser, 'sidecar', { enabled: false });
    }
  });

  test('a pinned lost original opens the version picker without losing position', async ({ app, browser, screen }) => {
    await signInForNativeOriginal(app, browser, screen);
    const title = 'title-1-2';
    const restore = await preserveWatchState(browser, [title]);
    await app.open('/vela/title/' + title);
    expect(await admin(browser, 'sidecar', { enabled: true, pathId: 'direct' })).toBe(200);
    try {
      expect(await admin(browser, 'faults', { bandwidthBps: 3_000_000 })).toBe(200);
      await expect(screen.getByRole('button', 'Versions')).toBeVisible({ timeout: 45_000 });
      await screen.getByRole('button', 'Versions').tap();
      await screen.getByRole('radio', /4K Dolby Vision Remux/).tap();
      await expect(screen.getByTestId('versions-sheet')).toBeHidden();
      await screen.getByTestId('detail-play').tap();
      // Exercise recovery after playback started. The scrubber can be enabled
      // while the native video is still opening or settling its initial position.
      await waitForVideoPlayback(browser, screen);
      const scrubber = screen.getByTestId('player-scrub');
      await seekFraction(scrubber, 0.35);
      await expect.poll(async () => {
        const video = await videoState(browser);
        return video.hasFrame && !video.seeking ? video.position : 0;
      }, { timeout: 45_000 }).toBeGreaterThan(55);
      await browser.mouse.move(720, 700);
      await screen.getByTestId('player-toggle').tap();
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');

      expect(await admin(browser, 'faults', { originalLost409: 1, originalLostAfterSeek: true, originalLostVersionUnavailable: true })).toBe(200);
      await seekFraction(scrubber, 0.9);
      await expect.poll(() => originalLostRemaining(browser), { timeout: 60_000 }).toBe(0);
      await expect(screen.getByRole('heading', 'Playback interrupted')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('player-version-notice')).toBeHidden();
      await expect.poll(() => position(scrubber), { timeout: 45_000 }).toBeGreaterThan(155);
      await screen.getByRole('button', 'Try another version').tap();
      await expect(screen.getByRole('radio', /1080p WEB-DL/)).toBeEnabled();
    } finally {
      await app.open('/vela/');
      await restore();
      await admin(browser, 'faults', { bandwidthBps: 0, originalLost409: 0, originalLostAfterSeek: false, originalLostTruncate: 0, originalLostVersionUnavailable: false });
      await admin(browser, 'sidecar', { enabled: false });
    }
  });
  test('a retryable preparation_pending start shows a plain Preparing heading with no countdown', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      expect(await admin(browser, 'faults', { videoStartPending: 2 })).toBe(200);
      await app.open(`/vela/watch/${title}?positionSeconds=0`);
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      await expect(screen.getByTestId('player-status-heading')).toHaveText(/^Preparing…$/);
      await expect(screen.getByTestId('player-retrying')).toBeHidden();
      await app.screenshot('film-preparation-pending');
      await waitForVideoReady(browser, screen);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await app.open('/vela/');
      await admin(browser, 'faults', { videoStartPending: 0 });
      await restore();
    }
  });

  test('a title Ether is still preparing waits in the server\'s words past five attempts, then plays', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/title-1-1');
    await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible({ timeout: 45_000 });
    // Seven `preparing` answers a second apart: six download-queue positions, then finding a source.
    expect(await admin(browser, 'faults', { videoStartPreparing: 7 })).toBe(200);
    try {
      await app.open('/vela/watch/title-1-1?positionSeconds=0');
      await expect(screen.getByTestId('player-preparing')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('player-preparing')).toHaveText(/queued at the provider behind \d active downloads/);
      await expect(screen.getByText('Finding a source…')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('player-retrying')).toBeHidden();
      await waitForVideoReady(browser, screen);
      await expect(screen.getByTestId('player-preparing')).toBeHidden();
      expect(await browser.evaluate(async () => ((await (await fetch('/__admin/faults')).json()) as { videoStartPreparing: number }).videoStartPreparing)).toBe(0);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await admin(browser, 'faults', { videoStartPreparing: 0 });
    }
  });

  test('a retryable start that is not the server preparing still says Retrying, then plays', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    try {
      expect(await admin(browser, 'faults', { videoStartBusyOnce: true })).toBe(200);
      await app.open(`/vela/watch/${title}?positionSeconds=0`);
      await expect(screen.getByTestId('player-retrying')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('player-status-heading')).toHaveText(/^Retrying…$/);
      await expect(screen.getByText('The server is busy.', { exact: true })).toBeVisible();
      await expect(screen.getByTestId('player-preparing')).toBeHidden();
      await app.screenshot('film-start-retrying');
      await waitForVideoReady(browser, screen);
      expect(await browser.evaluate(async () => ((await (await fetch('/__admin/faults')).json()) as { videoStartBusyOnce: boolean }).videoStartBusyOnce)).toBe(false);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      expect(await admin(browser, 'faults', { videoStartBusyOnce: false })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('a version switch waiting on the server says Preparing while it prepares and Retrying when no stream is free', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const title = 'title-1-1';
    const restore = await preserveWatchState(browser, [title]);
    const refusal = (versionId: string) => page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/commands')) return false;
      const command = request.postDataJSON();
      return command.kind === 'version' && command.versionId === versionId && response.status() === 503;
    });
    try {
      await app.open(`/vela/watch/${title}?positionSeconds=65&versionId=${title}-0000-4000-8000-000000000001`);
      await waitForVideoPlayback(browser, screen);
      const notice = screen.getByTestId('player-version-notice');

      // The archived release is fetched on first request: the server answers 503 version_preparing once.
      await browser.mouse.move(720, 440);
      await screen.getByTestId('player-quality-button').tap();
      const archived = screen.getByRole('radio', /^4K HDR10 Blu-ray/);
      const preparing = refusal(`${title}-0000-4000-8000-000000000003`);
      await archived.tap();
      expect(await (await preparing).json()).toMatchObject({ error: { code: 'version_preparing', retry: { allowed: true } } });
      await expect(notice).toHaveText(/^Preparing…$/);
      await expect(archived).toHaveAttribute('aria-checked', 'true', { timeout: 45_000 });
      await expect(notice).toBeHidden();

      // No free stream: a capacity refusal the server allows to be retried after three seconds.
      expect(await admin(browser, 'faults', { versionSwitchCapacityOnce: true })).toBe(200);
      const web = screen.getByRole('radio', /^1080p WEB-DL/);
      const busy = refusal(`${title}-0000-4000-8000-000000000002`);
      await web.tap();
      expect(await (await busy).json()).toMatchObject({ error: { code: 'playback_capacity', retry: { allowed: true, afterSeconds: 3 } } });
      await expect(notice).toHaveText(/^Retrying…$/);
      await app.screenshot('film-version-switch-retrying');
      await expect(web).toHaveAttribute('aria-checked', 'true', { timeout: 45_000 });
      await expect(notice).toBeHidden();
      await waitForVideoPlayback(browser, screen);
    } finally {
      expect(await admin(browser, 'faults', { versionSwitchCapacityOnce: false })).toBe(200);
      await app.open('/vela/');
      await restore();
    }
  });

  test('with a coarse pointer, mouse clicks just inside the top and bottom edges of the taller timeline target seek the film', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/title/title-1-1');
    await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible({ timeout: 45_000 });
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    // The browser reports a coarse pointer (a phone or tablet) while the flag is set.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('vela-e2e-coarse') !== '1') return;
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const list = matchMedia(query);
        if (/\(pointer:\s*coarse\)/.test(query)) Object.defineProperty(list, 'matches', { value: true });
        return list;
      };
    });
    await page.evaluate(() => sessionStorage.setItem('vela-e2e-coarse', '1'));
    try {
      await app.open('/vela/watch/title-1-1?positionSeconds=0');
      expect(await browser.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true);
      await waitForVideoPlayback(browser, screen);
      // Paused, the controls stay up.
      await browser.mouse.move(720, 700);
      await screen.getByTestId('player-toggle').tap();
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');
      const scrubber = screen.getByTestId('player-scrub');
      const duration = Number(await scrubber.getAttribute('aria-valuemax'));
      expect(duration).toBeGreaterThan(60);
      // The drawn row is 22 points; the target reaches 10 above it and 12 below. Click 1 point inside each edge.
      const edges = [
        { fraction: 0.3, y: (box: { y: number; height: number }) => box.y - 10 + 1 },
        { fraction: 0.7, y: (box: { y: number; height: number }) => box.y + box.height + 12 - 1 },
      ];
      for (const edge of edges) {
        const box = await scrubber.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBe(22);
        await page.mouse.click(box!.x + box!.width * edge.fraction, edge.y(box!));
        // The slider shows the target at once; wait for the video itself to settle there.
        await expect.poll(async () => {
          const video = await videoState(browser);
          return !video.seeking && Math.abs(video.position - duration * edge.fraction) < 3;
        }, { timeout: 45_000 }).toBe(true);
      }
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await page.evaluate(() => sessionStorage.removeItem('vela-e2e-coarse'));
    }
  });
});
