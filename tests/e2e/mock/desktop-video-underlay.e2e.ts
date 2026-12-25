import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

async function installNativePlayerStub(page: ReturnType<typeof runningBrowserPage>) {
  await page.addInitScript(() => {
    const listeners = new Set<(event: { data: object }) => void>();
    Object.defineProperty(window, '__VELA_NATIVE_PLAYER__', { value: {
      version: 1,
      addEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.delete(listener),
      postMessage(message: { kind: string; requestId?: string }) {
        if (message.kind === 'mount') document.documentElement.dataset.nativePlayerMount = 'true';
        if (message.kind === 'capabilities') queueMicrotask(() => {
          for (const listener of listeners) listener({ data: { kind: 'capabilities', requestId: message.requestId, error: true } });
        });
      },
    } });
  });
}

test('native video underlay hides Home through a title modal and restores it on exit', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1280, height: 800 });
  await app.open('/vela/?skin=cinematic-doc');
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  await installNativePlayerStub(page);
  await page.reload();

  const hero = screen.getByTestId('hero-more').first();
  const watch = screen.getByTestId('watch-stage');
  const close = screen.getByTestId('player-close');
  const title = page.locator('a[href="/vela/title/title-1-1"]').first();
  const watchPath = '/__admin/download-watch/title-1-1';
  const before = await browser.evaluate(async path => (await (await fetch(path)).json()), watchPath);
  try {
    await expect(hero).toBeVisible();
    await title.click();
    await expect(hero).toBeVisible();
    await screen.getByTestId('detail-play').tap();
    await expect(watch).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.documentElement.dataset.nativePlayerMount ?? null)).toBe('true');
    await expect.poll(() => page.getByTestId('watch-stage').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await expect(hero).toBeHidden();
    await expect(screen.getByTestId('nav-Home').first()).toBeHidden();
    await browser.mouse.move(120, 120);
    await close.tap();
    await expect(watch).toBeHidden();
    await expect(hero).toBeVisible();
  } finally {
    if (await watch.isVisible()) {
      await browser.mouse.move(120, 120);
      await close.tap();
    }
    expect(await browser.evaluate(async ({ path, state }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state),
    })).status, { path: watchPath, state: before })).toBe(200);
  }
});

test('desktop disc menus keep their video in the disc surface', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  await installNativePlayerStub(page);
  for (const [title, picture] of [['disc-dvd', 'disc-scene-video'], ['disc-bdj', 'disc-stream']] as const) {
    await app.open('/vela/title/' + title);
    await expect(screen.getByTestId('detail-disc-menu')).toBeVisible();
    await waitForLaunchDismissal(screen);
    await screen.getByTestId('detail-disc-menu').press('Enter');
    await expect(screen.getByTestId(picture)).toBeVisible({ timeout: 45_000 });
    await expect.poll(() => page.getByTestId(picture).evaluate(element => {
      return [...element.querySelectorAll('*')].some(node => {
        const video = node.shadowRoot?.querySelector('video');
        return !!video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      });
    }), { timeout: 45_000 }).toBe(true);
    expect(await browser.evaluate(() => document.documentElement.dataset.nativePlayerMount ?? null)).toBeNull();
    expect(await page.getByTestId('disc-stage').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(0, 0, 0)');
    await app.screenshot(title + '-desktop-inline');
    await screen.getByTestId('disc-stage').press('Escape');
    await expect(screen.getByTestId('disc-stage')).toBeHidden();
  }
});
