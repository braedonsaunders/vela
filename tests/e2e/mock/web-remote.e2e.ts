import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { openSettings } from './settings-controls';
import { signInMockViewer } from './sign-in';

type Page = ReturnType<typeof runningBrowserPage>;

async function waitForPaint(target: ReturnType<Page['locator']>) {
  await expect.poll(() => target.evaluate(element => {
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (Number(getComputedStyle(ancestor).opacity) < 0.99) return false;
    }
    return true;
  })).toBe(true);
}

async function installRemote(page: Page) {
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  await page.addInitScript({ content: host });
  await page.addInitScript(() => {
    const state = { fallbacks: 0, exits: 0 };
    Object.assign(window, { remoteBackState: state, PalmSystem: {
      platformBack() { state.exits++; },
    } });
    window.addEventListener('vela:host-back', () => { state.fallbacks++; });
  });
  await page.reload();
}

async function remoteBack(page: Page, keys: ('keydown' | 'keyup')[] = ['keydown', 'keyup'], onWindow = false) {
  return page.evaluate(({ keys, onWindow }) => {
    for (const type of keys) {
      const event = new KeyboardEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'keyCode', { value: 461 });
      (onWindow ? window : document.activeElement!).dispatchEvent(event);
    }
    return (window as typeof window & { remoteBackState: { fallbacks: number; exits: number } }).remoteBackState;
  }, { keys, onWindow });
}

async function connectRemote(page: Page) {
  await installRemote(page);
  await page.getByTestId('connect-address-open').click();
  await page.getByTestId('connect-address').fill(new URL(page.url()).origin);
  await page.getByTestId('connect-continue').click();
}

async function signInRemote(page: Page) {
  await connectRemote(page);
  await page.getByRole('button', { name: 'Sign in with a username instead' }).click();
  await page.getByRole('textbox', { name: 'Username' }).fill('demo');
  await page.getByRole('textbox', { name: 'Password' }).fill('vela');
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.getByRole('navigation').waitFor();
}

test('Escape closes Appearance and leaves the profile menu open', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.getByTestId('profile-menu').click();
  await page.getByTestId('skin-picker').click();
  const appearance = page.getByRole('heading', { name: 'Appearance' });
  await appearance.waitFor();
  await app.screenshot('appearance-over-profile-menu');
  await page.keyboard.press('Escape');
  await expect(screen.getByRole('heading', 'Appearance')).toBeHidden();
  await expect(screen.getByTestId('profile-menu-panel')).toBeVisible();
});

test('webOS Back closes one dialog and stays in the app', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await page.getByTestId('profile-menu').click();
  await page.getByRole('button', { name: "Who's watching?" }).click();
  await expect(screen.getByRole('dialog', "Who's watching?")).toBeVisible();
  await app.screenshot('webos-viewer-dialog');
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('dialog', "Who's watching?")).toBeHidden();
  await expect(screen.getByRole('link', 'Home')).toBeVisible();
});

for (const release of [true, false]) {
  test(`window-targeted webOS Back can dismiss consecutive dialogs (${release ? 'with' : 'without'} keyup)`, async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await signInRemote(page);
    const dialog = screen.getByRole('dialog', "Who's watching?");
    for (let press = 0; press < 2; press++) {
      const opener = page.getByRole('button', { name: "Who's watching?" });
      if (!(await opener.isVisible())) await page.getByTestId('profile-menu').click();
      await opener.click();
      await expect(dialog).toBeVisible();
      expect(await remoteBack(page, release ? ['keydown', 'keyup'] : ['keydown'], true)).toEqual({ fallbacks: 0, exits: 0 });
      await expect(dialog).toBeHidden();
      if (press === 1) {
        const allowed = await page.evaluate(() => window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', repeat: true, cancelable: true }),
        ));
        expect(allowed).toBe(release);
      }
    }
    await app.screenshot(release ? 'webos-back-window-keyup' : 'webos-back-missing-keyup');
  });
}

test('webOS Back closes the Plex profile dialog without navigation', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.route('**/vela/v0/capabilities', async route => {
    const headers = await route.request().allHeaders();
    delete headers['if-none-match'];
    const response = await route.fetch({ headers });
    await route.fulfill({ json: { ...await response.json(), plexHomeProfiles: true } });
  });
  await page.route('**/vela/v0/auth/plex/profiles/challenge', route => route.fulfill({ json: {
    selectionToken: 'mock-profile-selection', expiresAt: '2099-01-01T00:00:00.000Z',
    profiles: [
      { id: 'owner', name: 'Demo Owner', protected: true },
      { id: 'kids', name: 'Kids', protected: false },
    ],
  } }));
  await signInRemote(page);
  await page.getByTestId('profile-menu').click();
  await page.getByRole('button', { name: "Who's watching?" }).click();
  await page.getByRole('button', { name: /^Demo Viewer · 1 profile/ }).click();
  await page.getByTestId('viewer-more-profiles').click();
  const dialog = screen.getByRole('dialog', 'Switch Plex Home profile');
  await expect(dialog).toBeVisible();
  await waitForPaint(page.getByRole('button', { name: 'Kids', exact: true }));
  await app.screenshot('webos-plex-profile-dialog');
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(dialog).toBeHidden();
  await expect(screen.getByRole('link', 'Home')).toBeVisible();
});

test('TV direction leaves the username field and Back leaves editing', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await connectRemote(page);
  await page.getByRole('button', { name: 'Sign in with a username instead' }).click();
  await page.getByTestId('connect-username').press('ArrowDown');
  await expect(screen.getByTestId('connect-password')).toBeFocused();
  const url = page.url();
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  expect(await page.getByTestId('connect-password').evaluate(el => document.activeElement === el)).toBe(false);
  expect(page.url()).toBe(url);
  await expect(screen.getByTestId('connect-password')).toBeVisible();
});

test('TV direction enters the Versions sheet from retained title focus', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await app.open('/vela/title/disc-dvd');
  const versions = page.getByTestId('detail-versions');
  await versions.click();
  const sheet = page.getByTestId('versions-sheet');
  await expect(screen.getByTestId('versions-sheet')).toBeVisible();
  // The sheet mounts before onShow hands focus to its entry control.
  await expect.poll(() => sheet.evaluate(element => element.contains(document.activeElement))).toBe(true);
  // Recreate stale route focus without RN Web's focus trap immediately correcting it.
  await versions.evaluate(element => {
    const suppressTrap = (event: Event) => event.stopPropagation();
    window.addEventListener('focus', suppressTrap, true);
    try { (element as HTMLElement).focus(); }
    finally { window.removeEventListener('focus', suppressTrap, true); }
  });
  expect(await versions.evaluate(element => element === document.activeElement)).toBe(true);
  await page.keyboard.press('ArrowDown');
  expect(await sheet.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await app.screenshot('webos-versions-focus');
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByTestId('versions-sheet')).toBeHidden();
  await expect(screen.getByTestId('detail-versions')).toBeVisible();
});

test('TV direction gives the reader first refusal of a page turn', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await app.open('/vela/title/book-harbour-of-bells?library=books');
  await page.getByTestId('media-read').click();
  const hint = screen.getByTestId('reader-hint');
  await expect(hint).toHaveText(/\d+%$/, { timeout: 30_000 });
  const openingPosition = await hint.textContent();
  const reader = page.getByTestId('reader');
  await reader.press('ArrowRight');
  await expect(hint).not.toHaveText(openingPosition!);
});

test('TV Plex sign-in displays the short device code without opening a window', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const pins: string[] = [];
  await page.route('https://plex.tv/api/v2/pins**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') pins.push(url.searchParams.get('strong') ?? '');
    await route.fulfill({ json: { id: 123, code: 'V4LA', expiresIn: 60, authToken: null } });
  });
  await page.addInitScript(() => {
    Object.assign(window, { popupCalls: 0 });
    window.open = () => { (window as typeof window & { popupCalls: number }).popupCalls++; return null; };
  });
  await connectRemote(page);
  await page.getByRole('button', { name: 'Continue with Plex' }).click();
  await expect.poll(() => pins).toEqual(['false']);
  await expect(screen.getByTestId('plex-code')).toHaveAttribute('aria-label', 'V4LA');
  expect(await page.evaluate(() => (window as typeof window & { popupCalls: number }).popupCalls)).toBe(0);
  await waitForPaint(page.getByTestId('plex-code').getByText('A', { exact: true }));
  await app.screenshot('webos-plex-device-code');
});

test('TV Quick Connect displays the Ether pairing code and opens Home after approval', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const device = { id: crypto.randomUUID(), name: 'Mock code approver', platform: 'web', appVersion: '0.2.0' };
  const signIn = await page.request.post(`${origin}/vela/v0/auth/sign-in`, {
    data: { username: 'demo', password: 'vela', device, idempotencyKey: crypto.randomUUID() },
  });
  expect(signIn.status()).toBe(200);
  const { accessToken } = await signIn.json();

  await connectRemote(page);
  const [issued] = await Promise.all([
    page.waitForResponse(response => response.url() === `${origin}/vela/v0/auth/quick-connect`
      && response.request().method() === 'POST'),
    page.getByTestId('connect-quick').press('Enter'),
  ]);
  expect(issued.status()).toBe(200);
  const { code } = await issued.json();
  expect(code).toMatch(/^[0-9A-F]{8}$/);
  await expect(screen.getByTestId('connect-code')).toHaveAttribute('aria-label', code);

  const approval = await page.request.post(`${origin}/vela/v0/auth/quick-connect/approve`, {
    data: { code, idempotencyKey: crypto.randomUUID() },
    headers: { Authorization: `Bearer ${accessToken}`, 'X-Vela-Device-Id': device.id },
  });
  expect(approval.status()).toBe(200);
  await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 30_000 });
});

for (const installed of [false, true]) {
  test(`Settings handles direction and Back outside the panel on ${installed ? 'webOS' : 'web'}`, async ({ app, browser, screen }) => {
    if (installed) {
      await app.open('/vela/');
      await signInRemote(runningBrowserPage(new URL(await browser.url()).origin));
    } else {
      await signInMockViewer(app, screen);
    }
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await openSettings(screen);
    const back = page.getByTestId('settings-back');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press('ArrowDown');
    expect(await back.evaluate(element => document.activeElement === element)).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('radio');
    await app.screenshot('settings-keyboard-focus');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    if (installed) expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    else await page.keyboard.press('Escape');
    await expect(screen.getByTestId('settings-screen')).toBeHidden();
  });
}

test('webOS opens the selected Search channel and returns to Search on Back', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await screen.getByRole('link', 'Search', { exact: true }).press('Enter');
  const field = screen.getByRole('textbox', 'Search your library', { exact: true });
  await field.fill('music');
  const channel = screen.getByTestId('hit-channel-channel-11');
  await expect(channel).toBeVisible();
  try {
    await channel.press('Enter');
    await waitForVideoPlayback(browser, screen);
    const target = new URL(await browser.url());
    expect(target.pathname).toBe('/vela/watch/channel-11');
    expect(target.searchParams.get('kind')).toBe('channel');
    await app.screenshot('webos-search-channel-11-playing');
    await remoteBack(page);
    await expect(channel).toBeVisible();
    await expect(field).toHaveValue('music');
  } finally {
    if (await screen.getByTestId('watch-stage').isVisible()) await app.open('/vela/');
  }
});
