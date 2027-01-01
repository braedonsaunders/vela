import { expect, type Screen } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';
import { runningBrowserPage } from '../muted-browser';
import { choiceIn as chosen, leaveSettings, openSettings, openPlayerPreferences } from './settings-controls';
import { videoState, waitForVideoReady } from './player-ready';

type Capture = { titleId?: string; client?: { maxWidth?: number; maxHeight?: number; maxBitrate?: number } };

// The browser's network as the app reads it (navigator.connection): mobile data while the page's
// session says so, else unmetered. A change event tells the app it moved.
function simulatedNetwork() {
  const connection = new EventTarget();
  Object.defineProperty(connection, 'type', { get: () => sessionStorage.getItem('vela-e2e-network') ?? undefined });
  Object.defineProperty(navigator, 'connection', { configurable: true, get: () => connection });
}
const setNetwork = (browser: Browser, type: string) => browser.evaluate(value => {
  sessionStorage.setItem('vela-e2e-network', value);
  (navigator as unknown as { connection: EventTarget }).connection.dispatchEvent(new Event('change'));
  return null;
}, type);
const stored = (browser: Browser, viewer: string) => browser.evaluate(id => {
  const saved = JSON.parse(localStorage.getItem('vela.pref.player-settings.' + JSON.stringify(['ether', id])) ?? 'null');
  return saved?.streaming ?? null;
}, viewer);
// Reload through the browser's navigation; done once the page on show is a new document.
const reload = async (browser: Browser) => {
  await browser.evaluate(() => { (window as unknown as { beforeReload?: boolean }).beforeReload = true; return null; });
  await browser.reload();
  await expect.poll(() => browser.evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload ?? false), { timeout: 45_000 }).toBe(false);
};
const expectChosen = async (screen: Screen, wifi: string, mobile: string) => {
  await expect(chosen(screen, 'On Wi-Fi', wifi)).toHaveAttribute('aria-checked', 'true');
  await expect(chosen(screen, 'On mobile data', mobile)).toHaveAttribute('aria-checked', 'true');
};
const switchViewer = async (screen: Screen) => {
  await screen.getByTestId('profile-menu').tap();
  await screen.getByTestId('switch-profile').first().click();
  await expect(screen.getByRole('dialog', "Who's watching?")).toBeVisible();
};
// The next title's playback request, as the mock receives it.
const clearPlayback = async (browser: Browser) =>
  expect(await browser.evaluate(async () => (await fetch('/__e2e/last-playback', { method: 'DELETE' })).status)).toBe(204);
const lastPlayback = (browser: Browser) => browser.evaluate(async () => {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const response = await fetch('/__e2e/last-playback');
    if (response.ok) return response.json();
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('playback request was not captured within 45 seconds');
}) as Promise<Capture>;

const stallMedia = (browser: Browser, stallMs: number) => browser.evaluate(async value =>
  (await fetch('/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stallMs: value }),
  })).status, stallMs);

// The title played here, and its watch state on the mock: playing it writes a position there.
const TITLE = 'title-4-2';
const watchPath = `/__admin/download-watch/${TITLE}`;

describe('Settings deterministic release gate', () => {
  test('Quality stays in place as PiP becomes usable on the first frame', async ({ app, browser, screen }) => {
    // Give both browser engines the standard PiP API, independent of system PiP policy.
    await browser.addInitScript(() => {
      Object.defineProperty(document, 'pictureInPictureEnabled', { value: true });
      Object.defineProperty(HTMLVideoElement.prototype, 'requestPictureInPicture', { value: async () => {} });
    });
    await signInMockViewer(app, screen);
    const savedWatch = await browser.evaluate(async path => (await fetch(path)).json(), watchPath);
    try {
      expect(await stallMedia(browser, 5000)).toBe(200);
      await app.open(`/vela/watch/${TITLE}?positionSeconds=0`);
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      const quality = screen.getByTestId('player-quality-button');
      const pip = screen.getByRole('button', 'Picture in picture');
      await expect(quality).toBeVisible();
      expect((await videoState(browser)).hasFrame).toBe(false);
      const before = await quality.boundingBox();
      const disabledBeforeFrame = await browser.evaluate(() =>
        document.querySelector('[aria-label="Picture in picture"]')?.getAttribute('aria-disabled') ?? null);
      await app.screenshot('startup-before-frame');
      expect(await stallMedia(browser, 0)).toBe(200);
      await waitForVideoReady(browser, screen);
      await browser.mouse.move(720, 440);
      await app.screenshot('startup-after-frame');
      await expect(pip).toBeEnabled();
      expect((await quality.boundingBox())?.x).toBe(before?.x);
      expect(disabledBeforeFrame).toBe('true');
    } finally {
      await stallMedia(browser, 0);
      await app.open('/vela/');
      expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
      })).status, { path: watchPath, saved: savedWatch })).toBe(200);
    }
  });

  test('arrows move between Settings choices and Escape returns to the originating section', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/live');
    await openSettings(screen);
    const back = screen.getByTestId('settings-back');
    await expect(back).toBeFocused();
    await expect(chosen(screen, 'Remind me before the start', '1 min')).toBeEnabled();
    await expect(chosen(screen, 'Remind me before the start', '5 min')).toHaveAttribute('aria-checked', 'true');
    for (const [group, choice] of [
      ['On launch', 'Home'],
      ['When you open Live TV', 'Guide'],
      ["Ask who's watching when Vela opens", 'Off'],
      ['Ask after time away', 'Off'],
      ['Remind me before the start', '1 min'],
      ['When the programme starts', 'Ask me'],
      ['Guide scale', 'Automatic'],
    ] as const) {
      await browser.keyboard.press('ArrowDown');
      await expect(chosen(screen, group, choice)).toBeFocused();
    }
    await browser.keyboard.press('ArrowDown');
    const original = chosen(screen, 'On Wi-Fi', 'Original');
    await expect(original).toBeFocused();
    await original.press('ArrowRight');
    const next = chosen(screen, 'On Wi-Fi', '4K');
    await expect(next).toBeFocused();
    await expect(original).toHaveAttribute('aria-checked', 'true');
    await next.press('ArrowDown');
    const mobile = chosen(screen, 'On mobile data', '4K');
    await expect(mobile).toBeFocused();
    await mobile.press('Escape');
    await expect(screen.getByTestId('settings-screen')).toBeHidden();
    await expect.poll(async () => new URL(await browser.url()).pathname).toBe('/vela/live');
  });

  test('Playback and Spoilers options fit at phone and TV widths', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await screen.getByTestId('profile-menu').tap();
    await expect(screen.getByRole('switch', 'Hide unwatched episode stills')).toHaveCount(0);
    await screen.getByTestId('profile-settings').tap();
    await expect(screen.getByTestId('settings-screen')).toBeVisible();
    await expect(screen.getByRole('radiogroup', 'AI video upscaling')).toHaveCount(0);
    await expect(screen.getByText('May use more battery.')).toHaveCount(0);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    for (const [name, width, height] of [['phone', 390, 844], ['tv', 1920, 1080]] as const) {
      await browser.setViewport({ width, height });
      await expect(chosen(screen, 'Back step', '10 s')).toHaveAttribute('aria-checked', 'true');
      await expect(chosen(screen, 'Hide unwatched episode names', 'Off')).toHaveAttribute('aria-checked', 'true');
      for (const group of ['playback', 'spoilers']) {
        const section = page.getByTestId(`settings-${group}`);
        await section.scrollIntoViewIfNeeded();
        const clipped = await section.getByRole('radio').evaluateAll(options => options.some(option => {
          const rect = option.getBoundingClientRect();
          return rect.left < 0 || rect.right > innerWidth || option.scrollWidth > option.clientWidth + 1;
        }));
        expect(clipped).toBe(false);
        await app.screenshot(`settings-${name}-${group}`);
      }
    }
  });

  test('streaming quality chosen in Settings stays with the viewer and caps the next playback', async ({ app, browser, screen }) => {
    await browser.addInitScript(simulatedNetwork);
    await signInMockViewer(app, screen);
    const savedWatch = await browser.evaluate(async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error('Reading mock watch state failed');
      return response.json();
    }, watchPath);
    try {
      // Chosen before anything plays.
      await openSettings(screen);
      await expectChosen(screen, 'Original', '720p');
      await chosen(screen, 'On Wi-Fi', '720p').tap();
      await chosen(screen, 'On mobile data', '480p').press('Enter');
      await expectChosen(screen, '720p', '480p');
      await expect.poll(() => stored(browser, 'viewer-demo')).toEqual({ wifi: '720p', mobile: '480p' });
      // The still-watching prompt follows autoplay.
      await chosen(screen, 'Autoplay next episode', 'Off').tap();
      await expect(chosen(screen, 'Are you still watching?', 'After 3 episodes')).toBeDisabled();
      await chosen(screen, 'Autoplay next episode', 'On').tap();
      await expect(chosen(screen, 'Are you still watching?', 'After 3 episodes')).toBeEnabled();

      await reload(browser);
      await expect(screen.getByRole('heading', 'Settings')).toBeVisible({ timeout: 45_000 });
      await expectChosen(screen, '720p', '480p');
      await leaveSettings(screen);

      // Another viewer has their own choices, and coming back restores the first viewer's.
      await switchViewer(screen);
      await screen.getByTestId('viewer-manage').click();
      await screen.getByTestId('viewer-add-ether').click();
      await screen.getByRole('button', 'Sign in with a username instead').tap();
      await screen.getByRole('textbox', 'Username').fill('second-viewer');
      await screen.getByRole('textbox', 'Password').fill('vela');
      await screen.getByRole('button', 'Sign in').press('Enter');
      await expect(screen.getByRole('navigation')).toBeVisible({ timeout: 45_000 });
      await openSettings(screen);
      await expectChosen(screen, 'Original', '720p');
      await leaveSettings(screen);
      await switchViewer(screen);
      await screen.getByRole('button', 'Demo Viewer').click();
      await expect(screen.getByRole('dialog', "Who's watching?")).not.toBeVisible();
      await openSettings(screen);
      await expectChosen(screen, '720p', '480p');
      await leaveSettings(screen);
      await switchViewer(screen);
      await screen.getByTestId('viewer-manage').click();
      await screen.getByRole('button', 'Remove Second Viewer').click();
      await screen.getByTestId('viewer-remove-confirm').click();
      await screen.getByTestId('viewer-picker-close').click();
      await expect(screen.getByRole('button', 'Second Viewer')).not.toBeVisible();
      await screen.getByRole('button', 'Demo Viewer, Current').click();
      await expect(screen.getByRole('dialog', "Who's watching?")).not.toBeVisible();

      // On Wi-Fi the next playback asks for 720p at most, and the player's menu shows the same choice.
      await clearPlayback(browser);
      expect(await stallMedia(browser, 5000)).toBe(200);
      await app.open(`/vela/watch/${TITLE}?positionSeconds=0`);
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      expect(await lastPlayback(browser)).toMatchObject({ titleId: TITLE, client: { maxWidth: 1280, maxHeight: 720, maxBitrate: 4_000_000 } });
      await openPlayerPreferences(screen);
      await expect(chosen(screen, 'On Wi-Fi', '720p')).toHaveAttribute('aria-checked', 'true');
      expect((await videoState(browser)).hasFrame).toBe(false);
      expect(await stallMedia(browser, 0)).toBe(200);
      // A choice made in the player shows in Settings.
      await chosen(screen, 'On Wi-Fi', '1080p').press('Enter');
      await expect.poll(() => stored(browser, 'viewer-demo')).toEqual({ wifi: '1080p', mobile: '480p' });
      await screen.getByTestId('player-more-button').tap();
      await screen.getByTestId('player-close').tap();
      await openSettings(screen);
      await expectChosen(screen, '1080p', '480p');

      // On mobile data the next playback asks for 480p at most.
      await setNetwork(browser, 'cellular');
      await expect(screen.getByText('On mobile data now · from the next title')).toBeVisible();
      await leaveSettings(screen);
      await clearPlayback(browser);
      await app.open(`/vela/watch/${TITLE}?positionSeconds=0`);
      await expect(screen.getByTestId('player-close')).toBeVisible({ timeout: 45_000 });
      expect(await lastPlayback(browser)).toMatchObject({ titleId: TITLE, client: { maxWidth: 854, maxHeight: 480, maxBitrate: 1_500_000 } });
      await screen.getByTestId('player-close').tap();
    } finally {
      await stallMedia(browser, 0);
      // Leaves any player open, then puts the title's watch state back.
      await app.open('/vela/');
      expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
      })).status, { path: watchPath, saved: savedWatch })).toBe(200);
      await browser.evaluate(() => {
        try {
          sessionStorage.removeItem('vela-e2e-network');
          for (const key of Object.keys(localStorage)) if (key.startsWith('vela.pref.player-settings')) localStorage.removeItem(key);
        } catch { /* No page to clear. */ }
        return null;
      }).catch(() => {});
    }
  });
});

test('display matching preferences follow the host capability and persist through a reload', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await openSettings(screen);
  const rangeOff = chosen(screen, 'Match dynamic range', 'Off');
  const rangeOn = chosen(screen, 'Match dynamic range', 'On');
  const rateOff = chosen(screen, 'Match frame rate', 'Off');
  const rateOn = chosen(screen, 'Match frame rate', 'On');
  await expect(rangeOff).toBeHidden();
  await expect(rateOff).toBeHidden();
  await leaveSettings(screen);

  await browser.addInitScript(() => {
    const webview = new EventTarget();
    Object.assign(webview, {
      postMessage(message: { kind: string; requestId: string; key?: string; enabled?: boolean }) {
        if (message.kind !== 'display-matching-preferences') return;
        const preferences = JSON.parse(sessionStorage.getItem('mock-display-matching') ?? '{}');
        if (message.key) {
          preferences[message.key] = message.enabled;
          sessionStorage.setItem('mock-display-matching', JSON.stringify(preferences));
        }
        queueMicrotask(() => webview.dispatchEvent(new MessageEvent('message', { data: {
          kind: 'display-matching-reply', requestId: message.requestId,
          value: { matchFrameRate: false, matchDynamicRange: false, ...preferences },
        } })));
      },
    });
    Object.defineProperty(window, '__VELA_DISPLAY_MATCHING__', { value: { version: 1 } });
    const host = window as unknown as { chrome?: object };
    Object.defineProperty(host, 'chrome', { value: { ...host.chrome, webview } });
  });
  await reload(browser);
  await openSettings(screen);
  await expect(rangeOff).toHaveAttribute('aria-checked', 'true');
  await expect(rateOff).toHaveAttribute('aria-checked', 'true');
  await rangeOn.tap();
  await expect(rangeOn).toHaveAttribute('aria-checked', 'true');
  await expect(rateOff).toHaveAttribute('aria-checked', 'true');
  await rateOn.tap();
  await expect(rateOn).toHaveAttribute('aria-checked', 'true');
  await reload(browser);
  await expect(rangeOn).toHaveAttribute('aria-checked', 'true');
  await expect(rateOn).toHaveAttribute('aria-checked', 'true');
  await rangeOff.tap();
  await expect(rangeOff).toHaveAttribute('aria-checked', 'true');
  await expect(rateOn).toHaveAttribute('aria-checked', 'true');
});
