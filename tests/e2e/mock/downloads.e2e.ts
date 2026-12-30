import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type App, type Screen } from 'e2e';
import { test } from '@e2e-dev/web';
import { webkit, type BrowserContext, type Locator, type Page } from 'playwright-core';
import type { DownloadRead } from '../../../mock-server/downloads';
import { mutePageMedia, runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';

const titleId = 'title-1-1';
const titleName = 'The Last Observatory';
const titleRoute = `/vela/title/${titleId}`;
const watchPath = `/__admin/download-watch/${titleId}`;
const downloadReadsPath = '/__admin/download-reads';
type Watch = { positionSeconds: number; played: boolean; lastViewedAt?: string };

async function admin(page: Page, path: string, method = 'GET', body?: Record<string, unknown> | null) {
  return page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`Mock admin HTTP ${response.status}`);
    return response.json();
  }, { path, method, body });
}

async function signIn(app: App, screen: Screen) {
  await app.clearState();
  await screen.getByRole('button', { name: 'Sign in with a username instead', exact: true }).tap();
  await screen.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
  await screen.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
  await screen.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(screen.getByRole('link', { name: 'Home', exact: true })).toBeVisible({ timeout: 45_000 });
}

function stubStorage(allow: boolean | 'already-persistent') {
  let persisted = allow === 'already-persistent';
  Object.defineProperties(Object.getPrototypeOf(navigator.storage), {
    // Exercise real OPFS with a fixed space budget. WebKitGTK can report an
    // origin quota below Vela's storage reserve after the first write.
    estimate: { configurable: true, value: async () => ({ quota: 4_000_000_000, usage: 0 }) },
    persisted: { configurable: true, value: async () => persisted },
    persist: { configurable: true, value: async () => (persisted = allow !== false) },
  });
  return null;
}

async function opfsPage(fixture: Page): Promise<{ page: Page; close(): Promise<void> }> {
  const engine = fixture.context().browser()!;
  const options = {
    serviceWorkers: 'allow',
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    locale: 'en-US',
  } as const;
  const url = new URL('/vela/', fixture.url()).href;
  const open = async (context: BrowserContext, close = () => context.close()) => {
    try {
      await context.addInitScript(mutePageMedia);
      const page = context.pages()[0] ?? await context.newPage();
      page.setDefaultTimeout(15_000);
      await page.goto(url);
      return { page, close };
    } catch (error) {
      await close();
      throw error;
    }
  };
  let download = await open(await engine.newContext(options));
  if (engine.browserType().name() === 'webkit'
    && !await download.page.evaluate(() => navigator.storage.getDirectory().then(() => true, () => false))) {
    await download.close();
    // macOS WebKit rejects OPFS in ephemeral contexts. Use a disposable normal profile.
    const scratch = join(tmpdir(), 'vela-downloads-e2e');
    await mkdir(scratch, { recursive: true });
    const profile = await mkdtemp(join(scratch, 'webkit-downloads-'));
    const removeProfile = () => rm(profile, { recursive: true, force: true });
    const context = await webkit.launchPersistentContext(profile, { ...options, headless: true }).catch(async error => {
      await removeProfile();
      throw error;
    });
    download = await open(context, async () => {
      try { await context.close(); } finally { await removeProfile(); }
    });
  }
  return download;
}

async function visible(locator: Locator, timeout = 15_000) {
  await expect.poll(() => locator.isVisible(), { timeout }).toBe(true);
}

async function evidence(page: Page, label: string, release: boolean) {
  const root = process.env.VELA_E2E_DOWNLOADS_EVIDENCE;
  if (!root) return;
  const engine = await page.evaluate(() => /HeadlessChrome/.test(navigator.userAgent) ? 'chromium' : 'webkit');
  await page.screenshot({ path: join(root, `${release ? 'release' : 'mock'}-${engine}-${label}.png`) });
}

for (const transcoded of [false, true]) {
test(`persists an ${transcoded ? 'encoded' : 'original'} movie, resumes a partial, plays offline, replays progress and deletes it`, async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const fixturePage = runningBrowserPage(origin);
  const download = await opfsPage(fixturePage);
  const page = download.page;
  const context = page.context();
  try {
    await page.getByRole('button', { name: 'Sign in with a username instead', exact: true }).click();
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
    await page.getByRole('link', { name: 'Home', exact: true }).waitFor({ timeout: 45_000 });
    // WebKit can share OPFS backing storage for this mock origin across
    // disposable profiles. Each case owns this origin's test downloads.
    await page.evaluate(async () => {
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        if (registration.active?.scriptURL.endsWith('/vela/__e2e/offline-shell.js')) await registration.unregister();
      }
      const root = await navigator.storage.getDirectory();
      try {
        await root.removeEntry('vela-downloads', { recursive: true });
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
      }
    });
    const baseline = await admin(page, watchPath) as Watch | null;
    await admin(page, watchPath, 'PUT', { positionSeconds: 0, played: false, favorite: false, watchlisted: false });
    try {
      await admin(page, '/__admin/faults', 'POST', { transcodedDownloads: transcoded });
      await page.addInitScript(stubStorage, true);
      await page.goto(origin + titleRoute);
      const release = await page.evaluate(() =>
        typeof (window as Window & { velaPwa?: { prepareOffline?: () => boolean } }).velaPwa?.prepareOffline === 'function');
      if (release) await expect.poll(() => page.evaluate(() =>
        navigator.serviceWorker.controller?.scriptURL.endsWith('/vela/sw.js') === true)).toBe(true);
      const action = page.getByTestId('detail-download');
      const row = page.getByTestId(`download-${titleId}`);
      await expect.poll(() => action.getAttribute('aria-label'), { timeout: 45_000 }).toBe('Download');
      // The action is drawn while the launch cover still holds input: an Enter before it lifts is lost.
      await expect.poll(() => page.getByTestId('vela-launch').count(), { timeout: 45_000 }).toBe(0);
      await visible(action);
      await expect.poll(async () => await action.isEnabled() && await action.evaluate(node => !node.closest('[inert]'))).toBe(true);
      await admin(page, downloadReadsPath, 'DELETE');
      await admin(page, '/__admin/faults', 'POST', { downloadTruncate: 1, bandwidthBps: 4_000_000 });
      await page.evaluate(stubStorage, true);
      await action.press('Enter');
      if (transcoded) {
        const sheet = page.getByTestId('download-quality-sheet');
        await visible(sheet.getByRole('button', { name: 'Original', exact: true }));
        const quality = sheet.getByRole('button', { name: '360p · 1.5 Mbps', exact: true });
        await visible(quality);
        await evidence(page, 'quality', release);
        await quality.press('Enter');
        await visible(sheet.getByText('Preparing · 40%', { exact: true }));
        await evidence(page, 'preparing', release);
      } else {
        expect(await page.getByTestId('download-quality-sheet').isVisible()).toBe(false);
      }
      await expect.poll(() => action.getAttribute('aria-label'), { timeout: 45_000 }).toBe('Downloading');
      await action.press('Enter');
      await visible(page.getByTestId('downloads-screen'));
      await visible(row.getByRole('progressbar'));
      await visible(row.getByText(/ · [1-9]\d*%$/));
      await evidence(page, transcoded ? 'prepared-transfer' : 'progress', release);
      await visible(row.getByText(/^Paused · /), 45_000);
      // Observe requests at the server so an automatic resume also counts.
      await admin(page, '/__admin/faults', 'POST', { bandwidthBps: 0 });
      const resume = row.getByRole('button', { name: 'Resume', exact: true });
      if (await resume.isVisible()) await resume.press('Enter').catch(() => undefined);
      const reads = async () => await admin(page, downloadReadsPath) as DownloadRead[];
      await expect.poll(async () => (await reads()).length, { timeout: 45_000 }).toBeGreaterThan(1);
      const [initial, resumed] = await reads();
      expect(initial.status).toBe(200);
      expect(initial.etag).toMatch(/^"[a-f0-9]+"$/);
      expect(resumed.status).toBe(206);
      expect(resumed.range).toMatch(/^bytes=[1-9]\d*-$/);
      expect(resumed.ifRange).toBe(initial.etag);
      expect(resumed.etag).toBe(initial.etag);
      expect(resumed.contentRange).toMatch(new RegExp(`^bytes ${resumed.range!.slice(6, -1)}-\\d+/\\d+$`));
      const play = row.getByRole('button', { name: 'Play', exact: true });
      await visible(play, 60_000);
      expect(await page.getByTestId('downloads-storage-notice').innerText()).toBe(
        "Downloads are kept in this browser's storage for this site. Clearing site data or uninstalling the app removes them.",
      );

      if (release) {
        await expect.poll(() => page.evaluate(async () => !!await caches.match('/vela/.offline-complete')),
          { timeout: 45_000 }).toBe(true);
      } else {
        await page.evaluate(async () => {
          await navigator.serviceWorker.register('/vela/__e2e/offline-shell.js', { scope: '/vela/' });
        });
        await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      }

      await context.setOffline(true);
      expect(await page.evaluate(() => navigator.onLine)).toBe(false);
      await page.goto(origin + '/vela/downloads', { waitUntil: 'domcontentloaded' });
      await visible(page.getByTestId('downloads-screen'), 45_000);
      await visible(play);
      await expect.poll(() => page.getByTestId('vela-launch').isVisible()).toBe(false);
      await evidence(page, 'cold-offline', release);
      await play.press('Enter');
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/vela/watch/${titleId}`);
      if (release) await page.reload({ waitUntil: 'domcontentloaded' });
      await visible(page.getByTestId('watch-stage'), 45_000);
      const scrubber = page.getByTestId('player-scrub');
      await expect.poll(() => scrubber.isEnabled(), { timeout: 45_000 }).toBe(true);
      const video = page.getByTestId('watch-stage').locator('video');
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => ({
        hasMetadata: element.readyState >= HTMLMediaElement.HAVE_METADATA,
        error: element.error?.message ?? null,
      })), { timeout: 45_000 }).toEqual({ hasMetadata: true, error: null });
      if (transcoded) {
        expect(await video.evaluate((element: HTMLVideoElement) => [element.videoWidth, element.videoHeight])).toEqual([640, 360]);
      }
      const videoStart = await video.evaluate((element: HTMLVideoElement) => element.currentTime);
      const start = Number(await scrubber.getAttribute('aria-valuenow'));
      // WebKit may preload only metadata until a play gesture. Wait for the
      // blob to attach, then send the gesture only if the element is paused.
      const playButton = page.getByRole('button', { name: 'Play', exact: true }).and(page.getByTestId('player-toggle'));
      if (await video.evaluate((element: HTMLVideoElement) => element.paused) && await playButton.isVisible()) {
        await playButton.press('Enter');
      }
      await expect.poll(() => video.evaluate((element: HTMLVideoElement, from) => ({
        advanced: element.currentTime > from + 5 && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        error: element.error?.message ?? null,
      }), videoStart), { timeout: 45_000 }).toEqual({ advanced: true, error: null });
      await expect.poll(async () => Number(await scrubber.getAttribute('aria-valuenow')))
        .toBeGreaterThan(start + 5);
      await evidence(page, transcoded ? 'prepared-offline' : 'offline-playback', release);
      // Playback has been running long enough for the chrome to hide. Wake it before using Close.
      await page.keyboard.press('Tab');
      const closePlayer = page.getByRole('button', { name: 'Close player', exact: true });
      await visible(closePlayer);
      await closePlayer.press('Enter');
      await visible(page.getByTestId('downloads-screen'));
      await expect.poll(() => page.evaluate(async id => {
        const opfs = await navigator.storage.getDirectory();
        const downloads = await opfs.getDirectoryHandle('vela-downloads');
        const file = await (await downloads.getFileHandle('outbox.json')).getFile();
        const entries = JSON.parse(await file.text()) as { titleId: string; positionSeconds: number }[];
        return entries.find(entry => entry.titleId === id)?.positionSeconds ?? 0;
      }, titleId)).toBeGreaterThan(5);
      await context.setOffline(false);
      await expect.poll(async () => (await admin(page, watchPath) as Watch).positionSeconds).toBeGreaterThan(5);

      let confirmation: string[] | undefined;
      page.once('dialog', async dialog => {
        confirmation = [dialog.type(), dialog.message()];
        await dialog.accept();
      });
      await page.getByTestId(`download-delete-${titleId}`).press('Enter');
      expect(confirmation).toEqual(['confirm', `Delete download?\n\n${titleName}`]);
      await expect.poll(() => row.count()).toBe(0);
    } finally {
      await context.setOffline(false);
      try {
        const close = page.getByRole('button', { name: 'Close player', exact: true }).first();
        if (await close.isVisible()) await close.press('Enter');
      } finally {
        await admin(page, '/__admin/faults', 'POST', { downloadTruncate: 0, bandwidthBps: 0, transcodedDownloads: false });
        await admin(page, watchPath, 'PUT', baseline);
      }
    }
  } finally {
    await download.close();
  }
});
}

test('reports failed preparation and cancels a retry without fetching media', async ({ app, browser, screen }) => {
  await signIn(app, screen);
  const origin = new URL(await browser.url()).origin;
  // This case never needs the offline service worker. Use the runner's normal
  // context so its action trace includes the preparation and cancellation.
  const page = runningBrowserPage(origin);
  try {
    await admin(page, '/__admin/faults', 'POST', {
      transcodedDownloads: true, downloadPrepareFailure: true, downloadPrepareHold: true,
    });
    await admin(page, downloadReadsPath, 'DELETE');
    const persistence = 'already-persistent' as const;
    await page.addInitScript(stubStorage, persistence);
    await app.open(titleRoute);
    await browser.evaluate(stubStorage, persistence);
    await waitForLaunchDismissal(screen);
    await expect.poll(() => browser.evaluate(() => navigator.storage.persisted())).toBe(true);
    const action = page.getByTestId('detail-download');
    const choose = async () => {
      await action.click();
      await screen.getByRole('button', { name: '360p · 1.5 Mbps', exact: true }).tap();
      await expect(screen.getByTestId('download-preparation-progress')).toHaveText('Preparing · 40%');
    };
    await choose();
    await admin(page, '/__admin/faults', 'POST', { downloadPrepareHold: false });
    await expect(screen.getByText('The server could not prepare this download.', { exact: true })).toBeVisible();
    await expect.poll(() => action.getAttribute('aria-label')).toBe('Retry download');
    await admin(page, '/__admin/faults', 'POST', { downloadPrepareFailure: false, downloadPrepareHold: true });
    await choose();
    await page.getByRole('button', { name: 'Cancel preparation', exact: true }).press('Enter');
    await expect.poll(async () => (await admin(page, '/__admin/prepared-downloads')).slice(-2))
      .toEqual(['failed', 'cancelled']);
    expect(await admin(page, downloadReadsPath)).toEqual([]);
    await app.open('/vela/downloads');
    await expect(screen.getByTestId('downloads-screen')).toBeVisible();
    expect(await page.getByTestId(`download-${titleId}`).count()).toBe(0);
  } finally {
    await admin(page, '/__admin/faults', 'POST', { transcodedDownloads: false, downloadPrepareFailure: false, downloadPrepareHold: false });
  }
});

test('denied persistence offers Save file and saves an Ether grant through the browser', async ({ app, browser, screen }) => {
  await signIn(app, screen);
  await app.open(titleRoute);
  await browser.evaluate(stubStorage, false);
  const action = screen.getByTestId('detail-download');
  await expect(action).toHaveAttribute('aria-label', 'Download', { timeout: 45_000 });
  await waitForLaunchDismissal(screen);
  await action.press('Enter');
  await expect(screen.getByText('This browser may clear stored videos, so Vela saves the file to your downloads instead.')).toBeVisible();
  await expect(action).toHaveAttribute('aria-label', 'Save file');
  await app.screenshot('save-file');
  const saved = await browser.waitForDownload(() => action.press('Enter'), { timeout: 60_000 });
  // Linux WebKitGTK replaces spaces in a suggested download name with underscores; the name is otherwise exact.
  expect(saved.suggestedFilename.replace(/_/g, ' ')).toBe('The Last Observatory (2012).mp4');
  await app.open('/vela/downloads');
  await expect(screen.getByTestId(`download-${titleId}`)).toHaveCount(0);
});

test('Download and Save file take the version picked on the page', async ({ app, browser, screen }) => {
  await signIn(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const versionId = (slot: number) => `${titleId}-0000-4000-8000-${String(slot).padStart(12, '0')}`;
  // The requests are refused here: only what the page asks for matters, and a grant uses up the daily limit.
  const asked: (string | undefined)[] = [];
  const grants = `**/vela/v0/titles/${titleId}/download`;
  await page.route(grants, async route => {
    asked.push((route.request().postDataJSON() as { versionId?: string }).versionId);
    await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({
      error: { class: 'policy', code: 'download_not_allowed', message: 'Refused by the test', retry: { allowed: false } } }) });
  });
  const pick = async (name: RegExp) => {
    await screen.getByRole('button', 'Versions').tap();
    await screen.getByRole('radio', name).tap();
    await expect(screen.getByTestId('versions-sheet')).toBeHidden();
  };
  try {
    await page.addInitScript(stubStorage, 'already-persistent' as const);
    await app.open(titleRoute);
    await browser.evaluate(stubStorage, 'already-persistent' as const);
    const action = screen.getByTestId('detail-download');
    await expect(action).toHaveAttribute('aria-label', 'Download', { timeout: 45_000 });
    await waitForLaunchDismissal(screen);
    // Without a pick the server's remembered version applies.
    await action.tap();
    await expect.poll(() => asked).toEqual([versionId(1)]);
    await pick(/^1080p.*WEB-DL/);
    await action.tap();
    await expect.poll(() => asked).toEqual([versionId(1), versionId(2)]);
    await pick(/^Auto\./);
    await action.tap();
    await expect.poll(() => asked).toEqual([versionId(1), versionId(2), versionId(0)]);

    // A browser without lasting storage saves the file: the same pick applies.
    await page.addInitScript(stubStorage, false);
    await app.open(titleRoute);
    await browser.evaluate(stubStorage, false);
    await waitForLaunchDismissal(screen);
    await pick(/^1080p.*WEB-DL/);
    await action.tap();
    await expect(action).toHaveAttribute('aria-label', 'Save file');
    await action.tap();
    await expect.poll(() => asked).toEqual([versionId(1), versionId(2), versionId(0), versionId(2)]);
  } finally {
    await page.unroute(grants);
  }
});
