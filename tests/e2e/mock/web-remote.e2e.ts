import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Library, LibraryContents, Page as ProtocolPage } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { tabTo, videoState, waitForVideoPlayback } from './player-ready';
import { openPlayerPreferences, openSettings } from './settings-controls';
import { waitForLaunchDismissal } from './launch-controls';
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

async function focusSettledCard(page: Page, testId: string) {
  // The loading cover draws a copy of the page and fades out; the opening focus can land after the
  // grid draws. Wait for the one card on show, then focus it until it keeps focus.
  const cards = page.getByTestId(testId).filter({ visible: true });
  await expect.poll(() => cards.count()).toBe(1);
  const card = cards.first();
  await waitForPaint(card);
  await expect.poll(() => card.evaluate(node => {
    const element = node as HTMLElement;
    if (document.activeElement !== element) element.focus();
    return document.activeElement === element;
  })).toBe(true);
  return card;
}

async function installRemote(page: Page) {
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  // about:blank (below) has no session storage to read.
  await page.addInitScript({ content: host + '\nif (location.protocol !== "about:" && sessionStorage.getItem("e2e-own-keyboard")) window.__VELA_WEB_APP_HOST__.tv.tvKeyboard = true;'
    + '\nif (location.protocol !== "about:" && sessionStorage.getItem("e2e-guided-focus")) Object.assign(window.__VELA_WEB_APP_HOST__.tv, { tvFocus: "guided", capturedRemote: true });' });
  await page.addInitScript(() => {
    const state = { fallbacks: 0, exits: 0 };
    Object.assign(window, { remoteBackState: state, PalmSystem: {
      platformBack() { state.exits++; },
    } });
    window.addEventListener('vela:host-back', () => { state.fallbacks++; });
  });
  // Start the app again, now with the host. Reloaded while the first open's app is still starting,
  // WebKit can run that app's pending commit after the new page commits: its Back listener lands on
  // the new window and sees the host there, so one Back runs two apps' handlers (the old one exits).
  // A blank page between them ends the first app before the second starts.
  const url = page.url();
  await page.goto('about:blank');
  await page.goto(url);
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

for (const skin of ['Cinematic', 'Late Night']) {
  test(`Down from Movies clears ${skin} header focus without moving Home`, async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: 1280, height: 720 });
    await signInRemote(page);
    await waitForLaunchDismissal(screen);
    if (skin === 'Late Night') {
      await page.getByTestId('profile-menu').press('Enter');
      await page.getByTestId('skin-picker').press('Enter');
      await page.getByRole('button', { name: skin, exact: true }).press('Enter');
      await page.getByTestId('channel-home').waitFor();
    }
    const nav = page.getByRole('navigation').first();
    const home = nav.getByRole('link', { name: 'Home', exact: true });
    const movies = nav.getByRole('link', { name: 'Movies', exact: true });
    const hero = page.getByTestId('hero-primary');
    await hero.waitFor();
    // Home can mount the hero underneath its outgoing loading cover.
    await expect(screen.getByTestId('vela-content-loader')).toHaveCount(0);
    await waitForPaint(hero);
    const movieFill = () => movies.locator('..').evaluate(el => getComputedStyle(el).backgroundColor);
    const idleFill = await movieFill();
    await movies.focus();
    await expect.poll(movieFill).not.toBe(idleFill);
    const heroPosition = await hero.evaluate(el => el.getBoundingClientRect().top);
    await app.screenshot(`${skin}-movies-focused`);
    expect(await movies.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => hero.evaluate(el => el === document.activeElement)).toBe(true);
    await expect.poll(movieFill).toBe(idleFill);
    expect(await home.getAttribute('aria-current')).toBe('page');
    expect(await movies.getAttribute('aria-current')).toBeNull();
    expect(await hero.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(heroPosition, 0);
    await app.screenshot(`${skin}-body-focused`);
  });
}

test('The TV keyboard is interactive above a playlist sheet', async ({ app, browser }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await page.evaluate(() => sessionStorage.setItem('e2e-own-keyboard', '1'));
  await app.open('/vela/title/title-1-1');
  await page.getByTestId('detail-add-playlist').click();
  const field = page.getByTestId('new-playlist-name');
  await field.click();
  const keyboard = page.getByTestId('new-playlist-name-keyboard');
  await keyboard.waitFor();
  const letter = keyboard.getByRole('button', { name: 'q', exact: true });
  await letter.waitFor();
  // A notification with the same fullscreen parent must preserve portal order.
  await page.evaluate(() => document.dispatchEvent(new Event('fullscreenchange')));
  expect(await letter.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
  })).toBe(true);
  await letter.click();
  expect(await keyboard.getByTestId('new-playlist-name-keyboard-line').inputValue()).toBe('q');
});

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

type Place = { card: string; control: string; scrollTop: number; shown: boolean };

/** Where focus is in a library grid: the card (test id, grid row and column) or the control, the
 * titles' scroll offset, and whether the card first focused there (`window.velaKept`) is drawn wholly
 * inside the titles' scroll view (below the pinned toolbar). */
function installPlace() {
  const velaControl = (active: Element | null) => active?.getAttribute('role') === 'tab'
    ? `tab:${active.getAttribute('aria-label')}:${active.getAttribute('aria-selected')}`
    : active?.getAttribute('aria-label') || active?.textContent || '';
  Object.assign(window, { velaControl, velaPlace: () => {
    const active = document.activeElement as HTMLElement | null;
    const track = document.querySelector('[data-vela-library-grid]');
    let scroller = track?.parentElement ?? null;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const row = active?.closest<HTMLElement>('[data-vela-grid-row]');
    const kept = (window as typeof window & { velaKept?: string }).velaKept;
    const box = kept ? Array.from(document.querySelectorAll<HTMLElement>(`[data-vela-library-grid] [data-testid="${kept}"]`)).map(card => card.getBoundingClientRect()).find(rect => rect.width > 0) : undefined;
    const body = scroller?.getBoundingClientRect();
    return {
      card: active && row ? `${active.dataset.testid}@${row.dataset.velaGridRow}:${Array.from(row.querySelectorAll('[data-testid^="title-"]')).indexOf(active)}` : '',
      control: velaControl(active),
      scrollTop: Math.round(scroller?.scrollTop ?? 0),
      // A few pixels of slack for a skin that lifts the focused card (Mochi scales it past its layout box).
      shown: !!box && !!body && box.top >= Math.max(body.top, 0) - 8 && box.bottom <= Math.min(body.bottom, innerHeight) + 8,
    };
  } });
}

const place = (page: Page) => page.evaluate(() => (window as typeof window & { velaPlace(): Place }).velaPlace());

/** The place over the next few frames, so a move that lands a frame or two late is seen. */
const frames = (page: Page, count = 6) => page.evaluate(async count => {
  const seen: Place[] = [];
  for (let i = 0; i < count; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    seen.push((window as typeof window & { velaPlace(): Place }).velaPlace());
  }
  return seen;
}, count);

/** Presses Enter on the Library tab once one copy of it has stayed alone for a few frames (a
 * view sliding in draws a copy of the tabs over it until the slide ends). */
async function openLibraryTab(page: Page) {
  await expect.poll(() => page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (document.querySelectorAll('[role="tab"][aria-label="Library"]').length !== 1) return false;
    }
    return true;
  })).toBe(true);
  await page.getByRole('tab', { name: 'Library', exact: true }).press('Enter');
  // The old view stays drawn, inert, while the new one slides in; the slide's end hands focus to the
  // new view's Library tab a frame later. Until then a focus the test gives can be taken away again.
  // The pressed tab is not selected, and is inert or gone once the view changes, so this holds only
  // after the handoff.
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement;
    return !!active?.matches('[role="tab"][aria-label="Library"][aria-selected="true"]') && !active.closest('[inert]');
  })).toBe(true);
}

/** The mock's Movies views, named as the place names a focused tab, with Library selected. */
const LIBRARY_TABS = ['tab:Recommendations:false', 'tab:Library:true', 'tab:Collections:false'];

/** From the selected tab, Right along the named toolbar controls to the last and once more (focus
 * stays there), Left back to the first, then Right to the selected tab again. Each press must reach
 * exactly the next named control while the titles keep their offset and the kept card stays drawn
 * in sight (`onTab` is the place with focus on the selected tab). */
async function walkToolbar(page: Page, onTab: Place, controls: string[]) {
  const along = async (key: 'ArrowRight' | 'ArrowLeft', control: string) => {
    await page.keyboard.press(key);
    await expect.poll(async () => (await place(page)).control, { message: `${key} to ${control}` }).toBe(control);
    for (const seen of await frames(page)) expect(seen).toEqual({ ...onTab, control });
  };
  // The named list is every remote-focusable control the toolbar draws, in order.
  expect(await page.evaluate(() => {
    const toolbar = document.querySelector('[data-testid="library-toolbar"]')!;
    const name = (window as typeof window & { velaControl(el: Element | null): string }).velaControl;
    return Array.from(toolbar.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'))
      .filter(el => el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
      .map(name);
  })).toEqual(controls);
  const at = controls.indexOf(onTab.control);
  expect(at).toBeGreaterThanOrEqual(0);
  for (const control of controls.slice(at + 1)) await along('ArrowRight', control);
  await along('ArrowRight', controls.at(-1)!);
  for (const control of controls.slice(0, -1).reverse()) await along('ArrowLeft', control);
  for (const control of controls.slice(1, at + 1)) await along('ArrowRight', control);
}

/** Signs in, opens Movies' Library tab from Home, loads a second page and focuses a card in it. */
async function deepLibraryCard(page: Page, screen: Parameters<typeof waitForLaunchDismissal>[0]) {
  await signInRemote(page);
  await page.getByRole('link', { name: 'Movies', exact: true }).click();
  await waitForLaunchDismissal(screen);
  await openLibraryTab(page);
  // The view slides in under a pinned copy of the tabs; once that copy is gone, the slide's end
  // hands focus back to the tab a frame later.
  await expect.poll(() => page.getByRole('tablist', { name: 'Library views' }).count()).toBe(1);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  const grid = page.locator('[data-vela-library-grid]');
  const loaded = () => grid.evaluate(node => Number((node as HTMLElement).dataset.velaGridItems));
  await focusSettledCard(page, 'title-title-1-1');
  await page.evaluate(installPlace);
  // Walk down to Show more and load the next page.
  const pageSize = await loaded();
  for (let press = 0; press < 40 && (await place(page)).card; press++) {
    const before = await place(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => JSON.stringify(await place(page))).not.toBe(JSON.stringify(before));
  }
  expect((await place(page)).control).toBe('Show more');
  await page.keyboard.press('Enter');
  await expect.poll(loaded).toBeGreaterThan(pageSize);
  // Show more goes with the last page and focus with it: start again from the first new card.
  const columns = await grid.evaluate(node => node.querySelector('[data-vela-grid-row]')!.querySelectorAll('[data-testid^="title-"]').length);
  const firstNew = Math.floor(pageSize / columns);
  await expect.poll(() => grid.evaluate((node, row) => {
    const card = node.querySelector<HTMLElement>(`[data-vela-grid-row="${row}"] [data-testid^="title-"]`);
    if (card && document.activeElement !== card) card.focus();
    return !!card && document.activeElement === card;
  }, firstNew)).toBe(true);
  for (let press = 0; press < 2; press++) {
    const before = await place(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await place(page)).card).not.toBe(before.card);
  }
  const row = Number((await place(page)).card.split('@')[1]!.split(':')[0]);
  expect(row * columns).toBeGreaterThanOrEqual(pageSize);
  await page.evaluate(() => Object.assign(window, { velaKept: (document.activeElement as HTMLElement).dataset.testid }));
  // Let the scroll that brought the card into view finish: the same place over several frames.
  await expect.poll(async () => new Set((await frames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
  const start = await place(page);
  expect(start.scrollTop).toBeGreaterThan(0);
  expect(start.shown).toBe(true);
  return start;
}

test('webOS Back from far down a library grid focuses the active tab, and Down returns to the same card', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const start = await deepLibraryCard(page, screen);
  await app.screenshot('library-grid-focus');
  const onTab = { card: '', control: 'tab:Library:true', scrollTop: start.scrollTop, shown: true };

  expect(await remoteBack(page, ['keydown', 'keyup'], true)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  for (const seen of await frames(page)) expect(seen).toEqual(onTab);
  await app.screenshot('library-tab-focus');

  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await place(page)).card).toBe(start.card);
  for (const seen of await frames(page)) expect(seen).toEqual(start);

  // Right along every toolbar control and Left back: each press reaches the next control, and the
  // titles stay put and drawn. Down from the tab then still returns to the card.
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  // The last tab, then Search (Android TV's own search went from Collections to a poster here).
  await walkToolbar(page, onTab, [...LIBRARY_TABS, 'Search this library', 'Filters', 'Sort: Recommended order, Ascending']);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await place(page)).card).toBe(start.card);
  for (const seen of await frames(page)) expect(seen).toEqual(start);

  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  expect((await place(page)).scrollTop).toBe(start.scrollTop);
  expect(await remoteBack(page)).toEqual({ fallbacks: 1, exits: 0 });
  await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/');
});

test('webOS Back from a Mochi library grid focuses the active tab, and Down returns to the same card', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  const profile = page.getByTestId('profile-menu');
  await profile.press('Enter');
  await page.getByTestId('skin-picker').press('Enter');
  await page.getByRole('button', { name: 'Mochi', exact: true }).click();
  await page.getByRole('button', { name: 'Mochi', exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Movies', exact: true }).click();
  await waitForLaunchDismissal(screen);
  const tabs = page.getByRole('tablist', { name: 'Library views' }).getByRole('tab');
  await expect.poll(() => tabs.count()).toBeGreaterThan(1);
  await openLibraryTab(page);
  await expect.poll(() => page.getByRole('tablist', { name: 'Library views' }).count()).toBe(1);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await focusSettledCard(page, 'title-title-1-1');
  await page.evaluate(installPlace);
  // A few rows down, so the titles have scrolled under the pinned heading and views.
  for (let press = 0; press < 4; press++) {
    const before = await place(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await place(page)).card).not.toBe(before.card);
  }
  await page.evaluate(() => Object.assign(window, { velaKept: (document.activeElement as HTMLElement).dataset.testid }));
  await expect.poll(async () => new Set((await frames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
  const start = await place(page);
  expect(start.scrollTop).toBeGreaterThan(0);
  expect(start.shown).toBe(true);
  const onTab = { card: '', control: 'tab:Library:true', scrollTop: start.scrollTop, shown: true };

  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  for (const seen of await frames(page)) expect(seen).toEqual(onTab);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await place(page)).card).toBe(start.card);
  for (const seen of await frames(page)) expect(seen).toEqual(start);

  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect(screen.getByRole('tab', 'Library')).toBeFocused();
  expect(await remoteBack(page)).toEqual({ fallbacks: 1, exits: 0 });
  await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/');
});

/** Focuses a grid card `rows` rows down from the first, keeps it, and returns its place once settled. */
async function keptCard(page: Page, first: string, rows: number) {
  await focusSettledCard(page, first);
  await page.evaluate(installPlace);
  for (let press = 0; press < rows; press++) {
    const before = await place(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await place(page)).card).not.toBe(before.card);
  }
  await page.evaluate(() => Object.assign(window, { velaKept: (document.activeElement as HTMLElement).dataset.testid }));
  await expect.poll(async () => new Set((await frames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
  const start = await place(page);
  expect(start.card).toBeTruthy();
  expect(start.shown).toBe(true);
  return start;
}

/** Back from the kept card to the selected Library tab, the named walk along the toolbar, and Down to
 * the same card, with the titles kept throughout. */
async function backAlongToolbar(page: Page, start: Place, controls: string[]) {
  const onTab = { card: '', control: 'tab:Library:true', scrollTop: start.scrollTop, shown: true };
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect.poll(async () => (await place(page)).control).toBe(onTab.control);
  for (const seen of await frames(page)) expect(seen).toEqual(onTab);
  await walkToolbar(page, onTab, controls);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await place(page)).card).toBe(start.card);
  for (const seen of await frames(page)) expect(seen).toEqual(start);
}

/** A fictional Plex server on the app's own origin with one movie section of six first-letter buckets
 * (`each` titles in each, 120 by default), signed in through a stored grant (no plex.tv). Its
 * title-ascending grid is the one the letter jump serves: the mock Ether server has no jump index.
 * From 80 titles a ten-foot library shows the letter strip in place of Jump. */
async function plexMovies(page: Page, origin: string, each = 20) {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const films = letters.flatMap((letter, l) => Array.from({ length: each }, (_, i) => ({
    ratingKey: String(1000 + l * each + i), key: `/library/metadata/${1000 + l * each + i}`, type: 'movie',
    title: `${letter} Film ${String(i + 1).padStart(2, '0')}`, year: 2000 + i,
  })));
  await page.route(url => url.origin === origin && url.pathname !== '/vela' && !url.pathname.startsWith('/vela/'), route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const identity = { machineIdentifier: 'mock-plex', version: 'mock' };
    const start = Number(url.searchParams.get('X-Plex-Container-Start') ?? 0);
    const size = Number(url.searchParams.get('X-Plex-Container-Size') ?? 100);
    const container = path === '/identity' ? identity
      : path === '/' ? { ...identity, friendlyName: 'Mock Plex' }
      : path === '/library/sections' ? { size: 1, Directory: [{ key: '1', type: 'movie', title: 'Plex Movies' }] }
      : path === '/library/sections/1/all' ? { size: Math.max(0, Math.min(size, films.length - start)), totalSize: films.length, offset: start, librarySectionID: 1, Metadata: films.slice(start, start + size) }
      : path === '/library/sections/1/firstCharacter' ? { size: letters.length, Directory: letters.map(letter => ({ key: letter, title: letter, size: each })) }
      : { size: 0, Directory: [], Metadata: [] };
    return route.fulfill({ json: { MediaContainer: container } });
  });
  await page.evaluate(() => {
    const id = '00000000-0000-4000-8000-000000000001';
    localStorage.setItem('vela.servers', JSON.stringify({ selectedId: id, servers: [
      { id, name: 'Mock Plex', kind: 'plex', origin: location.origin, basePath: '/', machineIdentifier: 'mock-plex' },
    ] }));
    localStorage.setItem('vela.server-sessions', JSON.stringify({ [id]: {
      accessToken: 'mock-pms-grant', refreshToken: '', expiresAt: '9999-12-31T23:59:59Z',
      viewer: { id: 'mock-plex-owner', name: 'Mock Plex Owner', policyRevision: 'plex' },
    } }));
  });
}

test('webOS Back from a title-sorted grid reaches Jump along the toolbar and back, keeping the grid', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  // 78 titles: under the letter strip's 80, so the toolbar keeps its real Jump, and still enough to scroll.
  await plexMovies(page, origin, 13);
  await installRemote(page);
  await app.open('/vela/library/1?view=library');
  await waitForLaunchDismissal(screen);
  // Jump is offered only for an unfiltered title-ascending grid with at least two letters.
  await expect.poll(() => page.getByTestId('library-jump').filter({ visible: true }).count()).toBe(1);
  const start = await keptCard(page, 'title-1000', 4);
  expect(start.scrollTop).toBeGreaterThan(0);
  await backAlongToolbar(page, start, ['tab:Recommended:false', 'tab:Library:true', 'tab:Collections:false',
    'Search this library', 'Filters', 'Sort: Title, Ascending', 'Jump to letter']);
  expect(await page.getByRole('button', { name: 'Clear all', exact: true }).count()).toBe(0);
});

test('webOS Back from a grid whose letter strip shows every letter walks the toolbar without Jump, keeping the grid', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await plexMovies(page, origin);
  await installRemote(page);
  await app.open('/vela/library/1?view=library');
  await waitForLaunchDismissal(screen);
  // 120 titles: every letter is in the strip, and Jump keeps only its unseen place in the toolbar.
  await expect.poll(() => page.getByRole('navigation', { name: 'Jump to letter' }).getByRole('button').count()).toBe(6);
  await expect.poll(() => page.getByTestId('library-jump-slot').count()).toBe(1);
  expect(await page.getByTestId('library-jump').count()).toBe(0);
  const start = await keptCard(page, 'title-1000', 4);
  expect(start.scrollTop).toBeGreaterThan(0);
  // Sort ends the chain: Right past it stays there.
  await backAlongToolbar(page, start, ['tab:Recommended:false', 'tab:Library:true', 'tab:Collections:false',
    'Search this library', 'Filters', 'Sort: Title, Ascending']);
});

test('webOS keeps active filters in the panel and returns Up to the toolbar control', async ({ app, browser, screen }) => {
  // 720p, so the filtered titles still scroll under the pinned toolbar.
  await browser.setViewport({ width: 1280, height: 720 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await app.open('/vela/library/movies?view=library&played=false&year=2012');
  await waitForLaunchDismissal(screen);
  const filters = page.getByTestId('library-filters').filter({ visible: true });
  await expect.poll(() => filters.getAttribute('aria-label')).toBe('Filters, 2 active');
  const clear = page.getByRole('button', { name: 'Clear all', exact: true });
  expect(await clear.count()).toBe(0);
  const first = await page.locator('[data-vela-library-grid] [data-testid^="title-"]').filter({ visible: true }).first().getAttribute('data-testid');
  const start = await keptCard(page, first!, 1);
  expect(start.scrollTop).toBeGreaterThan(0);
  // Active filters and Jump never show together (library-query.ts jumpIndexEligible).
  await backAlongToolbar(page, start, [...LIBRARY_TABS, 'Search this library', 'Filters, 2 active',
    'Sort: Recommended order, Ascending']);
  expect(await page.getByTestId('library-jump').count()).toBe(0);

  await filters.focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-vela-library-grid-card'))).toBe(true);
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => filters.evaluate(node => node === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  await clear.waitFor();
  await page.getByRole('button', { name: 'Remove Unwatched', exact: true }).click();
  await expect.poll(() => filters.getAttribute('aria-label')).toBe('Filters, 1 active');
  await clear.click();
  await expect.poll(() => filters.getAttribute('aria-label')).toBe('Filters');
});

/** Picks a skin from the profile menu's Appearance list. */
async function chooseSkin(page: Page, skin: string) {
  await page.getByTestId('profile-menu').press('Enter');
  await page.getByTestId('skin-picker').click();
  await page.getByRole('button', { name: skin, exact: true }).click();
  await page.getByRole('button', { name: skin, exact: true }).waitFor({ state: 'hidden' });
}

/** The visible copy of `text` and whether it lies wholly inside its scroll view and the window. */
const inTitles = (page: Page, text: string) => page.evaluate(text => {
  const node = Array.from(document.querySelectorAll<HTMLElement>('body *'))
    .find(element => element.childElementCount === 0 && element.textContent === text && element.getBoundingClientRect().width > 0 && !element.closest('[aria-hidden="true"], [inert]'));
  let body = node?.parentElement ?? null;
  while (body && !['auto', 'scroll'].includes(getComputedStyle(body).overflowY)) body = body.parentElement;
  if (!node || !body) return { found: !!node, inside: false, scrollTop: Math.round(body?.scrollTop ?? -1) };
  const box = node.getBoundingClientRect();
  const frame = body.getBoundingClientRect();
  return {
    found: true,
    inside: box.top >= Math.max(frame.top, 0) && box.bottom <= Math.min(frame.bottom, innerHeight),
    scrollTop: Math.round(body.scrollTop),
  };
}, text);

/** In `skin`, opens Movies' Library tab and walks well down the grid, so the heading and the first rows
 * have scrolled away under the pinned views (the next page loads as the grid nears its end, so a press
 * can wait on it). */
async function scrolledMovies(page: Page, screen: Parameters<typeof waitForLaunchDismissal>[0], skin: string) {
  await chooseSkin(page, skin);
  await page.getByRole('link', { name: 'Movies', exact: true }).first().click();
  await waitForLaunchDismissal(screen);
  await openLibraryTab(page);
  await focusSettledCard(page, 'title-title-1-1');
  await page.evaluate(installPlace);
  await expect.poll(async () => {
    await page.keyboard.press('ArrowDown');
    await frames(page);
    return (await place(page)).scrollTop;
  }, { message: 'scrolled deep', timeout: 45_000 }).toBeGreaterThan(1500);
  await expect.poll(async () => new Set((await frames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
  expect((await place(page)).card).toBeTruthy();
}

/** Filters the library on show to Unwatched, and Favourites too, through the Filters panel. */
async function filterMovies(page: Page, screen: Parameters<typeof waitForLaunchDismissal>[0], favourites: boolean) {
  await page.getByTestId('library-filters').filter({ visible: true }).click();
  await page.getByRole('radio', { name: 'Unwatched', exact: true }).click();
  if (favourites) await page.getByRole('checkbox', { name: /Favou?rites/ }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(screen.getByRole('button', 'Remove Unwatched')).toBeVisible();
  if (favourites) await expect(screen.getByRole('button', /Remove Favou?rites/)).toBeVisible();
}

for (const [skin, empty] of [['Lounge', 'Nothing here with these filters'], ['Cinematic', 'Nothing matches these filters']] as const) {
test(`webOS ${skin} shows its empty message after a scrolled library filters down to nothing`, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  // The viewer has no unwatched favourite (the mock has one).
  await page.route(/\/vela\/v0\/libraries\/movies\/items\?.*favorite=true/, async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const { nextCursor: _, ...data } = await response.json() as LibraryContents;
    await route.fulfill({ response, json: { ...data, items: [], total: 0, continuation: 'exhausted' } });
  });
  await signInRemote(page);
  await scrolledMovies(page, screen, skin);
  await filterMovies(page, screen, true);
  await expect.poll(() => inTitles(page, empty), { message: 'the empty message in sight' })
    .toEqual({ found: true, inside: true, scrollTop: 0 });
  await app.screenshot(`${skin.toLowerCase()}-filtered-empty`);
});
}

/** The grid's first card on show: its test id, the titles' scroll offset, and whether that card lies
 * wholly inside the titles' scroll view and the window. Measured on the grid's own card: a hidden page
 * behind it can draw a card with the same test id. */
const firstCard = (page: Page) => page.evaluate(() => {
  const card = Array.from(document.querySelectorAll<HTMLElement>('[data-vela-library-grid] [data-vela-grid-row="0"] [data-testid^="title-"]'))
    .find(node => node.getBoundingClientRect().width > 0 && !node.closest('[aria-hidden="true"], [inert]'));
  // The grid draws only rows near the view: from far down, the first row is not drawn at all.
  let scroller = (card ?? document.querySelector('[data-vela-library-grid]'))?.parentElement ?? null;
  while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const box = card?.getBoundingClientRect();
  const body = scroller?.getBoundingClientRect();
  return {
    id: card?.dataset.testid ?? '',
    scrollTop: Math.round(scroller?.scrollTop ?? -1),
    shown: !!box && !!body && box.top >= Math.max(body.top, 0) && box.bottom <= Math.min(body.bottom, innerHeight),
  };
});

for (const skin of ['Lounge', 'Cinematic']) {
test(`webOS ${skin} starts a scrolled library's results at the top once a filter settles, and keeps that place for Back`, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await scrolledMovies(page, screen, skin);
  await filterMovies(page, screen, false);
  // Many titles are left, so the old offset would still fit: the first row shows instead.
  await expect.poll(async () => {
    const { scrollTop, shown } = await firstCard(page);
    return { scrollTop, shown };
  }, { message: 'the first row in sight' }).toEqual({ scrollTop: 0, shown: true });
  await app.screenshot(`${skin.toLowerCase()}-filtered-top`);

  // From there the viewer's own place is kept: a few rows down, Back to the tab and Down to the same card.
  await focusSettledCard(page, (await firstCard(page)).id);
  for (let press = 0; press < 3; press++) {
    const before = await place(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await place(page)).card).not.toBe(before.card);
  }
  await page.evaluate(() => Object.assign(window, { velaKept: (document.activeElement as HTMLElement).dataset.testid }));
  await expect.poll(async () => new Set((await frames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
  const start = await place(page);
  expect(start.scrollTop).toBeGreaterThan(0);
  expect(start.shown).toBe(true);
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect.poll(async () => (await place(page)).control).toBe('tab:Library:true');
  for (const seen of await frames(page)) expect(seen).toEqual({ card: '', control: 'tab:Library:true', scrollTop: start.scrollTop, shown: true });
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await place(page)).card).toBe(start.card);
  for (const seen of await frames(page)) expect(seen).toEqual(start);
});

test(`webOS ${skin} shows the only result whole after a scrolled library filters down to one`, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await scrolledMovies(page, screen, skin);
  // The mock has one unwatched favourite.
  await filterMovies(page, screen, true);
  await expect.poll(() => page.locator('[data-vela-library-grid] [data-testid^="title-"]').filter({ visible: true }).count()).toBe(1);
  await expect.poll(async () => {
    const { scrollTop, shown } = await firstCard(page);
    return { scrollTop, shown };
  }, { message: 'the one card in sight' }).toEqual({ scrollTop: 0, shown: true });
  await app.screenshot(`${skin.toLowerCase()}-filtered-one`);
});
}

type RowPlace = { row: string; control: string; scrollTop: number; shown: boolean };

/** Where focus is in a Smart View list or timeline: the row (its test id) or the control, the rows'
 * scroll offset, and whether the row first focused there (`window.velaKeptRow`) is drawn wholly inside
 * the rows' scroll view and the window. */
function installRowPlace() {
  Object.assign(window, { velaRowPlace: (): RowPlace => {
    const active = document.activeElement as HTMLElement | null;
    const control = active?.getAttribute('role') === 'tab'
      ? `tab:${active.getAttribute('aria-label')}:${active.getAttribute('aria-selected')}`
      : active?.getAttribute('aria-label') || active?.textContent || '';
    const kept = (window as typeof window & { velaKeptRow?: string }).velaKeptRow;
    const row = kept ? Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${kept}"]`)).find(node => node.getBoundingClientRect().width > 0) : undefined;
    let scroller = row?.parentElement ?? null;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const box = row?.getBoundingClientRect();
    const body = scroller?.getBoundingClientRect();
    return {
      row: active?.dataset.testid?.startsWith('smart-view-') ? active.dataset.testid : '',
      control,
      scrollTop: Math.round(scroller?.scrollTop ?? -1),
      shown: !!box && !!body && box.top >= Math.max(body.top, 0) && box.bottom <= Math.min(body.bottom, innerHeight),
    };
  } });
}

const rowPlace = (page: Page) => page.evaluate(() => (window as typeof window & { velaRowPlace(): RowPlace }).velaRowPlace());

/** The row place over the next few frames. */
const rowFrames = (page: Page) => page.evaluate(async () => {
  const seen: RowPlace[] = [];
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    seen.push((window as typeof window & { velaRowPlace(): RowPlace }).velaRowPlace());
  }
  return seen;
});

for (const [tab, layout] of [['History list', 'list'], ['History timeline', 'timeline']] as const) {
test(`webOS Back from a Cinematic ${tab} row focuses the selected tab, and Down returns to the same row`, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await chooseSkin(page, 'Cinematic');
  await app.open(`/vela/library/videos?view=smart-${layout}`);
  await waitForLaunchDismissal(screen);
  await expect.poll(() => page.getByTestId(`smart-view-${layout}`).filter({ visible: true }).count()).toBe(1);
  const row = page.locator(`[data-testid^="smart-view-"][aria-label^="The Record Store, "]`).filter({ visible: true });
  await expect.poll(() => row.count()).toBe(1);
  await waitForPaint(row);
  await expect.poll(() => row.evaluate(node => {
    const element = node as HTMLElement;
    if (document.activeElement !== element) element.focus();
    return document.activeElement === element;
  })).toBe(true);
  await page.evaluate(installRowPlace);
  // Back from his row, then from the last row with the rows scrolled: each time Back reaches the
  // selected tab and Down returns to that row at the same offset.
  const roundTrip = async (name: string) => {
    const id = (await page.evaluate(() => (document.activeElement as HTMLElement).dataset.testid))!;
    expect(id).toMatch(/^smart-view-/);
    await page.evaluate(kept => Object.assign(window, { velaKeptRow: kept }), id);
    await expect.poll(async () => new Set((await rowFrames(page)).map(seen => JSON.stringify(seen))).size).toBe(1);
    const start = await rowPlace(page);
    expect(start.row).toBe(id);
    expect(start.shown).toBe(true);
    await app.screenshot(`cinematic-${layout}-${name}-row-focus`);

    expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    const onTab = { row: '', control: `tab:${tab}:true`, scrollTop: start.scrollTop, shown: true };
    await expect.poll(async () => (await rowPlace(page)).control).toBe(onTab.control);
    for (const seen of await rowFrames(page)) expect(seen).toEqual(onTab);
    await app.screenshot(`cinematic-${layout}-${name}-tab-focus`);

    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await rowPlace(page)).row).toBe(id);
    for (const seen of await rowFrames(page)) expect(seen).toEqual(start);
    return start;
  };
  await roundTrip('record-store');
  // His row is the first of the mock's six, so its rows have not scrolled. At 720p the last row is
  // below the view: focus it (the row scrolls itself into view), then the same round trip.
  await browser.setViewport({ width: 1280, height: 720 });
  await expect.poll(() => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="smart-view-"][role="button"]')).filter(node => node.getBoundingClientRect().width > 0);
    const last = rows.at(-1);
    if (last && document.activeElement !== last) last.focus();
    return rows.length > 1 && document.activeElement === last;
  })).toBe(true);
  await expect.poll(async () => (await rowPlace(page)).scrollTop).toBeGreaterThan(0);
  const lower = await roundTrip('lower');
  expect(lower.scrollTop).toBeGreaterThan(0);
});
}

test('webOS Back blurs the library search field without moving to its tab', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  // Start in Collections so switching tabs cannot restore focus while testing Back.
  await app.open('/vela/library/movies?view=collections');
  await waitForLaunchDismissal(screen);
  const search = page.getByRole('textbox', { name: 'Search Collections' });
  await expect.poll(() => search.count()).toBe(1);
  // The route's opening focus can land after the field draws: focus it until it keeps focus.
  await expect.poll(() => search.evaluate(async element => {
    for (let frame = 0; frame < 3; frame++) {
      if (document.activeElement !== element) (element as HTMLElement).focus();
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return document.activeElement === element;
  })).toBe(true);
  await expect(screen.getByRole('textbox', 'Search Collections')).toBeFocused();
  const url = page.url();
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  expect(await search.evaluate(element => document.activeElement === element)).toBe(false);
  await expect(screen.getByRole('tab', 'Collections')).not.toBeFocused();
  expect(page.url()).toBe(url);
});

test('webOS Left and Right in a library search field collapse a selection and move the caret before leaving', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await app.open('/vela/library/movies?view=library');
  await waitForLaunchDismissal(screen);
  const search = page.getByRole('textbox', { name: 'Search this library' });
  await expect.poll(() => search.count()).toBe(1);
  await expect.poll(() => search.evaluate(async element => {
    for (let frame = 0; frame < 3; frame++) {
      if (document.activeElement !== element) (element as HTMLElement).focus();
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return document.activeElement === element;
  })).toBe(true);
  await page.keyboard.type('wild');
  const field = () => search.evaluate(element => {
    const input = element as HTMLInputElement;
    return { focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd };
  });
  // All of the text selected: Left collapses it to the start and stays in the field.
  await search.evaluate(element => (element as HTMLInputElement).select());
  await page.keyboard.press('ArrowLeft');
  expect(await field()).toEqual({ focused: true, start: 0, end: 0 });
  // A caret inside the text moves; at the end, Right leaves along the toolbar.
  await page.keyboard.press('ArrowRight');
  expect(await field()).toEqual({ focused: true, start: 1, end: 1 });
  await search.evaluate(element => (element as HTMLInputElement).select());
  await page.keyboard.press('ArrowRight');
  expect(await field()).toEqual({ focused: true, start: 4, end: 4 });
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await field()).focused).toBe(false);
  // To Filters, the next control along the toolbar, not the navigation above it.
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement;
    return active && !active.closest('nav, [role="navigation"]') ? active.getAttribute('aria-label') ?? (active as HTMLElement).innerText.trim() : '';
  })).toBe('Filters');
});

test('webOS Back closes a library card menu before moving to the selected tab', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  await app.open('/vela/library/movies?view=library');
  await waitForLaunchDismissal(screen);
  const tab = page.getByRole('tab', { name: 'Library', exact: true, selected: true });
  await expect.poll(() => tab.count()).toBe(1);
  const card = await focusSettledCard(page, 'title-title-1-1');
  await card.click({ button: 'right' });
  const menu = screen.getByTestId('card-context-menu');
  await expect(menu).toBeVisible();

  // The scope should handle keydown, even when the remote sends no keyup.
  expect(await remoteBack(page, ['keydown'])).toEqual({ fallbacks: 0, exits: 0 });
  // The closing menu's Escape scope remains registered until it unmounts.
  await page.getByTestId('card-context-menu').waitFor({ state: 'detached' });
  // Let the menu's queued focus restoration finish before sending another press.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect.poll(() => card.evaluate(element => document.activeElement === element)).toBe(true);

  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  await expect.poll(() => tab.evaluate(element => document.activeElement === element)).toBe(true);
});

test('webOS Back leaves a single-tab library in one press', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const singleTabMovies = (library: Library) => library.id === 'movies'
    ? { ...library, tabs: library.tabs?.filter(tab => tab.kind === 'library') }
    : library;
  // The items response also carries the library declaration and can replace the earlier list entry.
  await page.route(/\/vela\/v0\/libraries(?:\/movies\/items)?(?:\?|$)/, async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const data = await response.json() as ProtocolPage<Library> | LibraryContents;
    const json = 'library' in data
      ? { ...data, library: singleTabMovies(data.library) }
      : { ...data, items: data.items.map(singleTabMovies) };
    await route.fulfill({ response, json });
  });
  await signInRemote(page);
  await page.getByRole('link', { name: 'Movies', exact: true }).click();
  await waitForLaunchDismissal(screen);
  const tabs = page.getByRole('tablist', { name: 'Library views' }).getByRole('tab');
  await expect.poll(() => tabs.count()).toBe(1);
  expect(await tabs.first().getAttribute('aria-selected')).toBe('true');
  await focusSettledCard(page, 'title-title-1-1');

  expect(await remoteBack(page)).toEqual({ fallbacks: 1, exits: 0 });
  await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/');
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
  await page.getByTestId('viewer-manage').click();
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
  await versions.focus();
  await versions.click();
  const sheet = page.getByTestId('versions-sheet');
  await expect(screen.getByTestId('versions-sheet')).toBeVisible();
  expect(await versions.evaluate(element => element === document.activeElement)).toBe(true);
  await page.keyboard.press('Tab');
  expect(await sheet.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(screen.getByTestId('versions-sheet')).toBeHidden();
  await expect(screen.getByTestId('detail-versions')).toBeFocused();

  await versions.click();
  await expect(screen.getByTestId('versions-sheet')).toBeVisible();
  await expect(screen.getByTestId('detail-versions')).toBeFocused();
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
  await expect(hint).toHaveText(/\d+%$/, { timeout: 45_000 });
  const openingPosition = await hint.textContent();
  const reader = page.getByTestId('reader');
  await reader.press('ArrowRight');
  await expect(hint).not.toHaveText(openingPosition!);
});

test('TV Plex sign-in displays the short device code and approval QR without opening a window', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const pins: string[] = [];
  await page.route('https://plex.tv/api/v2/pins**', async route => {
    const url = new URL(route.request().url());
    const creating = route.request().method() === 'POST';
    const strong = creating ? url.searchParams.get('strong') === 'true' : url.pathname.endsWith('/124');
    if (creating) pins.push(String(strong));
    await route.fulfill({ json: {
      id: strong ? 124 : 123, code: strong ? 'MOCK-STRONG-PLEX-APPROVAL' : 'V4LA',
      expiresAt: new Date(Date.now() + 60_000).toISOString(), authToken: null,
    } });
  });
  await page.addInitScript(() => {
    Object.assign(window, { popupCalls: 0 });
    window.open = () => { (window as typeof window & { popupCalls: number }).popupCalls++; return null; };
  });
  await connectRemote(page);
  await page.getByRole('button', { name: 'Continue with Plex' }).click();
  await expect.poll(() => [...pins].sort()).toEqual(['false', 'true']);
  const qr = page.getByTestId('plex-approval-qr').locator('svg');
  await expect(screen.getByTestId('plex-approval-qr')).toBeVisible();
  await expect(screen.getByText('Scan with your phone, or enter the code at plex.tv/link')).toBeVisible();
  expect(await qr.locator('..').getAttribute('aria-label')).toBe('Plex approval QR code');
  expect(await qr.locator('rect').getAttribute('fill')).toBe('#fff');
  expect((await qr.locator('path').getAttribute('d'))?.length ?? 0).toBeGreaterThan(0);
  const bounds = await qr.boundingBox();
  const codeBounds = await page.getByTestId('plex-code').boundingBox();
  expect(bounds?.width).toBe(340);
  expect((codeBounds?.x ?? Infinity) + (codeBounds?.width ?? 0)).toBeLessThan(bounds?.x ?? 0);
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
  await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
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
    await waitForLaunchDismissal(screen);
    await openSettings(screen);
    const back = page.getByTestId('settings-back');
    await expect(screen.getByTestId('settings-back')).toBeFocused();
    await back.evaluate((element: HTMLElement) => element.blur());
    await page.keyboard.press('ArrowDown');
    await expect(screen.getByTestId('settings-back')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('radio');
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

test('Down keeps player volume, menu navigation and idle wake on browser web', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 640, height: 640 });
  const path = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), path);
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    // Observe the requested level before the mock browser's volume setter clamps it to zero.
    const video = page.locator('[data-testid="watch-stage"] video');
    await video.evaluate(element => {
      const volume = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume')!;
      Object.defineProperty(element, 'volume', { get: volume.get, set(value: number) {
        element.setAttribute('data-requested-volume', String(value));
        volume.set!.call(this, value);
      } });
    });
    const play = page.getByTestId('player-toggle');
    await play.click();
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
    const timeline = page.getByTestId('player-scrub');
    for (const target of [timeline, play]) {
      await tabTo(page, target);
      await page.keyboard.press('ArrowUp');
      await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0.05');
      expect(await target.evaluate(el => document.activeElement === el)).toBe(true);
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0');
      expect(await target.evaluate(el => document.activeElement === el)).toBe(true);
      await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
      expect(await page.locator('#player-info-entry').count()).toBe(0);
    }
    await tabTo(page, page.getByTestId('player-more-button'));
    await page.keyboard.press('Enter');
    const menu = page.getByTestId('player-menu');
    await expect(screen.getByTestId('player-start-over')).toBeFocused();
    expect(await page.locator('#player-info-entry').count()).toBe(0);
    await tabTo(page, menu.getByTestId('player-start-over'));
    await page.keyboard.press('ArrowDown');
    expect(await menu.getByTestId('player-start-over').evaluate(el => document.activeElement === el)).toBe(true);
    await expect(screen.getByTestId('player-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await play.click();
    const hidden = () => page.locator('[data-player-focus-zone][inert]').count();
    await expect.poll(hidden).toBe(2);
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    expect(await page.locator('#player-info-entry').count()).toBe(0);
    await video.evaluate(el => el.removeAttribute('data-requested-volume'));
    await page.keyboard.press('ArrowDown');
    await expect.poll(hidden).toBe(0);
    await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0');
    await video.evaluate(el => el.removeAttribute('data-requested-volume'));
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0');
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const awakeFocus = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0.05');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => video.getAttribute('data-requested-volume')).toBe('0');
    expect(await awakeFocus.evaluate(el => document.activeElement === el)).toBe(true);
    await awakeFocus.dispose();
    await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path, saved })).toBe(200);
  }
});

test('Player preferences uses metered network labels with guided TV focus', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await signInRemote(page);
  const path = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), path);
  try {
    // Keep web styling while exercising the same TV focus fact as Settings.
    await page.evaluate(() => sessionStorage.setItem('e2e-guided-focus', '1'));
    await app.open('/vela/watch/title-1-1?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    await page.mouse.move(100, 120);
    await page.getByTestId('player-toggle').click();
    await openPlayerPreferences(screen);
    const groups = page.getByTestId('player-menu').getByRole('radiogroup');
    expect(await groups.first().getAttribute('aria-label')).toBe('On unmetered networks');
    expect(await groups.nth(1).getAttribute('aria-label')).toBe('On metered networks');
  } finally {
    await page.evaluate(() => sessionStorage.removeItem('e2e-guided-focus'));
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path, saved })).toBe(200);
  }
});

test('the remote reaches Playback info through More on wide and compact rows', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInRemote(page);
  const path = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), path);
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    const watchURL = page.url();
    const chromium = await browser.evaluate(() => /Chrome/.test(navigator.userAgent));
    const info = 'player-info-button';
    const more = 'player-more-button';
    await page.mouse.move(720, 700);
    const play = page.getByTestId('player-toggle');
    await play.click();
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
    expect(await page.locator('#player-info-entry').count()).toBe(0);
    await tabTo(page, page.getByTestId(more));
    await page.keyboard.press('Enter');
    const menu = page.getByTestId('player-menu');
    const preferences = 'player-preferences-button';
    await expect(screen.getByTestId(preferences)).toBeVisible();
    // TV More holds Preferences and the Fit/Fill picture choice (#204).
    expect(await menu.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('data-testid'))))
      .toEqual([preferences, 'player-picture-button']);
    await expect(screen.getByTestId(preferences)).toBeFocused();
    await app.screenshot('menus-tv-more');
    await page.keyboard.press('Enter');
    const network = menu.getByRole('radiogroup', { name: 'On Wi-Fi' });
    await expect.poll(() => network.getByRole('radio', { checked: true }).evaluate(el => document.activeElement === el)).toBe(true);
    await page.keyboard.press('ArrowUp');
    await expect(screen.getByTestId('player-menu-back')).toBeFocused();
    await app.screenshot('menus-tv-preferences');
    expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    await expect(screen.getByTestId(preferences)).toBeFocused();
    expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    await expect(screen.getByTestId(more)).toBeFocused();
    for (const name of ['audio', 'quality']) {
      const id = 'player-' + name + '-button';
      await tabTo(page, page.getByTestId(id));
      await page.keyboard.press('Enter');
      await expect(screen.getByTestId('player-menu')).toBeVisible();
      expect(await menu.getByTestId('player-menu-back').count()).toBe(0);
      await app.screenshot('menus-tv-' + name);
      expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
      await expect(screen.getByTestId(id)).toBeFocused();
    }
    for (const id of ['player-toggle', 'player-mute', more, info]) {
      await tabTo(page, page.getByTestId(id));
      await page.keyboard.press('ArrowDown');
      await expect(screen.getByTestId('player-info-close')).toBeFocused();
      expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
      await expect(screen.getByTestId(id)).toBeFocused();
    }
    // Each check reads the player once, so a missing video is not taken for one at zero
    // and a failure prints the whole media state.
    const media = async () => {
      const video = await videoState(browser);
      return { found: video.found, position: Math.round(video.position), currentTime: video.position,
        paused: video.paused, hasFrame: video.hasFrame, seeking: video.seeking };
    };
    let sample = await media();
    const settle = (expected: Record<string, unknown>, message: string) =>
      expect.poll(async () => (sample = await media()), { message }).toMatchObject({ found: true, hasFrame: true, seeking: false, ...expected });
    await settle({ paused: true }, 'the paused video never settled on a frame before the seeks');
    // The watch opened at 30 seconds and played briefly before the pause.
    expect(sample.currentTime, `the paused video is before the requested 30 seconds: ${JSON.stringify(sample)}`).toBeGreaterThanOrEqual(29);
    let position = sample.position;
    const dialog = screen.getByRole('dialog', 'Playback info');
    for (const [width, start] of [[1440, 'player-fullscreen'], [640, 'player-cc-button']] as const) {
      if (width === 640) await tabTo(page, page.getByTestId(start));
      await page.setViewportSize({ width, height: 900 });
      if (width === 640) await expect(screen.getByTestId('player-phone-controls')).toBeVisible();
      else await expect(screen.getByTestId('player-fullscreen')).toBeVisible();
      if (width === 640) await expect(screen.getByTestId(start)).toBeFocused();
      else await tabTo(page, page.getByTestId(start));
      if (start === 'player-cc-button') {
        await page.keyboard.press('Shift+ArrowRight');
        position += 10;
        await settle({ position }, `Shift+ArrowRight on ${start} did not settle the video at ${position} seconds`);
        await expect(screen.getByTestId(start)).toBeFocused();
      }
      for (const [key, destination] of [['ArrowRight', more], ['ArrowRight', info], ['ArrowLeft', more], ['ArrowRight', info]]) {
        await page.keyboard.press(key);
        await expect(screen.getByTestId(destination)).toBeFocused();
        expect(await media(), `${key} to ${destination} moved the video`).toMatchObject({ found: true, position });
      }
      const row = page.getByTestId(more).locator('..');
      expect(await row.getByRole('button').last().getAttribute('aria-label')).toBe('Playback info');
      if (width === 1440) await app.screenshot('tv-controls');
      await page.keyboard.press('Enter');
      await expect(screen.getByTestId('player-info-close')).toBeFocused();
      if (width === 1440) await app.screenshot('tv-info');
      expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
      await expect(dialog).toBeHidden();
      await expect(screen.getByTestId(info)).toBeFocused();
      expect(page.url()).toBe(watchURL);
    }
    if (chromium) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(screen.getByTestId('player-fullscreen')).toBeVisible();
      await page.locator('[data-testid="watch-stage"] video').evaluate(element => {
        Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
        (element as HTMLVideoElement).disablePictureInPicture = true;
        element.dispatchEvent(new Event('volumechange'));
      });
      await expect(screen.getByTestId('player-fullscreen')).toBeHidden();
      await expect(screen.getByTestId('player-pip-button')).toBeDisabled();
      await tabTo(page, page.getByTestId('player-sleep-button'));
      await page.keyboard.press('ArrowRight');
      await expect(screen.getByTestId(more)).toBeFocused();
      expect(await media(), `ArrowRight to ${more} moved the video`).toMatchObject({ found: true, position });
      await tabTo(page, page.getByTestId('player-sleep-button'));
      await page.setViewportSize({ width: 640, height: 900 });
      await expect(screen.getByTestId('player-phone-controls')).toBeVisible();
      await expect(screen.getByTestId(more)).toBeFocused();
    }
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path, saved })).toBe(200);
  }
});

for (const skin of ['Cinematic', 'Mochi', 'Lounge', 'Index']) {
  test(`webOS Left returns from the first library tab to Movies and Right stops at the last control in ${skin}`, async ({ app, browser, screen }) => {
    await browser.setViewport(skin === 'Lounge' ? { width: 1280, height: 720 } : { width: 1920, height: 1080 });
    await app.open('/vela/');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await signInRemote(page);
    await page.getByTestId('profile-menu').press('Enter');
    await page.getByTestId('skin-picker').click();
    await page.getByRole('button', { name: skin, exact: true }).click();
    await page.getByRole('button', { name: skin, exact: true }).waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: 'Movies', exact: true }).first().click();
    await waitForLaunchDismissal(screen);
    await openLibraryTab(page);
    await focusSettledCard(page, 'title-title-1-1');
    const first = page.getByRole('tablist', { name: 'Library views' }).getByRole('tab').first();
    await expect.poll(() => page.getByRole('tablist', { name: 'Library views' }).count()).toBe(1);
    await expect.poll(async () => { await first.focus(); return first.evaluate(tab => tab === document.activeElement); }).toBe(true);
    await page.keyboard.press('ArrowLeft');
    await expect(screen.getByRole('link', 'Movies', { exact: true })).toBeFocused();

    // Sort ends this toolbar: the mock's unfiltered grid offers no Jump and no filter chips. The
    // title-sorted and the filtered grids above end at Jump and at Clear all.
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Clear all', exact: true }).count()).toBe(0);
    const last = page.getByTestId('library-sort');
    await last.focus();
    await page.evaluate(installPlace);
    const before = await place(page);
    expect(before.control).toBeTruthy();
    await page.keyboard.press('ArrowRight');
    for (const seen of await frames(page)) expect(seen).toEqual(before);
    expect(await last.evaluate(node => node === document.activeElement)).toBe(true);
  });
}

test('Forward button stays focused through repeated Center presses', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInRemote(page);
  const path = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), path);
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=30');
    await waitForVideoPlayback(browser, screen);
    const forward = page.getByTestId('player-forward-10');
    await page.mouse.move(720, 700);
    await tabTo(page, forward);
    for (let press = 1; press <= 4; press++) {
      const asked = Date.now();
      const before = (await videoState(browser)).position;
      await page.keyboard.press('Enter');
      // Ten seconds further than playing on alone would be, however long the check takes.
      await expect.poll(async () => {
        const { position } = await videoState(browser);
        return position - before - (Date.now() - asked) / 1000;
      }).toBeGreaterThan(5);
      await expect(screen.getByTestId('player-forward-10')).toBeFocused();
      expect((await videoState(browser)).paused).toBe(false);
    }
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path, saved })).toBe(200);
  }
});

test('webOS keeps focus in navigation when More disappears on resize', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1280, height: 720 });
  await signInRemote(page);
  await waitForLaunchDismissal(screen);
  const nav = page.getByRole('navigation').first();
  const more = nav.getByTestId('nav-more');
  const inline = () => nav.locator('[data-vela-nav-destination]').evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-vela-nav-destination')).filter((id): id is string => !!id && id !== 'more'));
  await expect.poll(async () => (await inline()).length).toBeGreaterThan(2);
  // Capture the old links in the same browser turn that focuses More. An initial
  // measurement can otherwise add links between the snapshot and the focus event.
  const previouslyShown = await more.evaluate(node => {
    const button = node as HTMLElement;
    button.focus();
    return Array.from(button.closest('[role="navigation"], nav')!.querySelectorAll<HTMLElement>('[data-vela-nav-destination]'))
      .filter(link => link !== button && link.getClientRects().length && !link.closest('[aria-hidden="true"], [inert]'))
      .map(link => link.dataset.velaNavDestination);
  });
  await expect(screen.getByTestId('nav-more')).toBeFocused();
  expect(await more.getAttribute('data-vela-nav-destination')).toBe('more');
  // The mock catalog has enough destinations to overflow even at 1080p.
  await page.setViewportSize({ width: 2560, height: 1080 });
  await more.waitFor({ state: 'hidden' });
  const revealed = (await inline()).find(id => !previouslyShown.includes(id));
  expect(revealed).toBeTruthy();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-vela-nav-destination'))).toBe(revealed);
});

test('Browser Tab keeps the named Skip to content and Home links in order', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const skip = page.getByRole('link', { name: 'Skip to content', exact: true });
  const brand = page.getByRole('link', { name: 'Vela home', exact: true });
  const home = page.getByRole('link', { name: 'Home', exact: true });
  await waitForPaint(page.getByTestId('hero-primary'));
  // The hero can finish painting during the launch fade while the shell is still inert.
  await waitForLaunchDismissal(screen);
  await home.waitFor();
  await expect.poll(() => skip.evaluate(node => !node.closest('[inert]'))).toBe(true);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  for (const [name, link] of [['Skip to content', skip], ['Vela home', brand], ['Home', home]] as const) {
    await page.keyboard.press('Tab');
    await expect.poll(() => link.evaluate(node => document.activeElement === node), { message: name }).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await brand.evaluate(node => document.activeElement === node)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await skip.evaluate(node => document.activeElement === node)).toBe(true);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('main');
});

test('webOS 1080p hands off between the pointer and D-pad across the TV routes', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  // Keep this fixture's shelf list small enough to fit at 1080p. The resize test
  // exercises overflow separately with the full catalog.
  await page.route(/\/vela\/v0\/libraries(?:\?|$)/, async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const data = await response.json() as ProtocolPage<Library>;
    const items = data.items.filter(library => library.id === 'movies' || library.id === 'shows' || library.kind === 'live');
    await route.fulfill({ response, json: { ...data, items, total: items.length, nextCursor: undefined } });
  });
  await signInRemote(page);
  await waitForLaunchDismissal(screen);

  // WAM sends ordinary browser arrows and Enter, with these legacy codes. Use trusted key presses
  // for their default actions (including OK on native buttons), and dispatch WAM's special Back.
  await page.evaluate(() => {
    window.addEventListener('keydown', event => {
      if (event.isTrusted) document.documentElement.dataset.lastRemoteCode = String(event.keyCode);
    }, true);
  });
  const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 };
  const press = async (key: keyof typeof codes) => {
    await page.keyboard.press(key);
    expect(await page.locator('html').getAttribute('data-last-remote-code')).toBe(String(codes[key]));
  };
  const focused = async (target: ReturnType<Page['locator']>) => {
    await expect.poll(() => target.evaluate(node => {
      const active = document.activeElement;
      return active === node ? true : active?.getAttribute('data-testid') ?? active?.getAttribute('aria-label') ?? active?.textContent?.slice(0, 120);
    }, undefined, { timeout: 45_000 }), { message: String(target), timeout: 45_000 }).toBe(true);
  };
  const home = page.getByTestId('nav-Home');
  const movies = page.getByTestId('nav-Movies');
  await expect(screen.getByTestId('vela-content-loader')).toHaveCount(0);
  await waitForPaint(page.getByTestId('hero-primary'));
  await waitForPaint(movies);
  await page.getByRole('navigation').first().getByTestId('nav-more').waitFor({ state: 'hidden' });
  await press('ArrowRight');
  await focused(home);
  await press('ArrowRight');
  await focused(movies);
  await app.screenshot('home-dpad-focus');
  await press('Enter');
  const library = page.getByRole('tab', { name: 'Library', exact: true });
  await expect.poll(() => library.count()).toBe(1);
  await press('ArrowDown');
  await focused(library);
  await press('Enter');
  await expect.poll(async () => await library.count() === 1 && await library.getAttribute('aria-selected')).toBe('true');
  await focused(library);
  await press('ArrowDown');
  const firstCard = page.getByTestId('section-library:movies').getByTestId('title-title-1-1');
  const secondCard = page.getByTestId('section-library:movies').getByTestId('title-title-1-2');
  await focused(firstCard);
  await press('ArrowRight');
  await focused(secondCard);
  await press('ArrowLeft');
  await focused(firstCard);
  await press('Enter');
  const play = page.getByTestId('detail-play');
  await focused(play);
  const path = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), path);
  try {
    await press('Enter');
    await waitForVideoPlayback(browser, screen);
    const toggle = page.getByTestId('player-toggle');
    await press('ArrowDown');
    await focused(toggle);
    await app.screenshot('player-dpad-entry');
    await press('ArrowRight');
    await focused(page.getByTestId('player-back-10'));
    await press('ArrowLeft');
    await focused(toggle);
    await press('Enter');
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
    expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    await focused(play);
    expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
    await focused(firstCard);

    const profile = page.getByTestId('profile-menu');
    await profile.hover();
    await focused(firstCard);
    await profile.click();
    const panel = page.getByTestId('profile-menu-panel');
    await panel.waitFor();
    await press('ArrowDown');
    await focused(panel.getByTestId('switch-profile'));
    await press('ArrowRight');
    expect(await panel.evaluate(node => node.contains(document.activeElement))).toBe(true);
    await app.screenshot('profile-dpad-scope');
    const settings = panel.getByTestId('profile-settings');
    await settings.click();
    const settingsBack = page.getByTestId('settings-back');
    // Down from outside Settings enters at Back. Wait for route entry focus before moving to a radio.
    await focused(settingsBack);
    await press('ArrowDown');
    await focused(page.getByRole('radio', { name: 'Home', exact: true }));
    await press('ArrowRight');
    await focused(page.getByRole('radio', { name: 'Live TV', exact: true }));
    await press('ArrowUp');
    await focused(settingsBack);
    await remoteBack(page);
    await expect(screen.getByTestId('settings-screen')).toBeHidden();

    await page.getByRole('link', { name: 'Search', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Search your library' });
    await field.fill('music');
    await page.getByTestId('hit-channel-channel-11').waitFor();
    await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(input.value.length, input.value.length));
    await press('ArrowRight');
    const clear = page.getByRole('button', { name: 'Clear search', exact: true });
    await focused(clear);
    await press('ArrowLeft');
    await focused(field);
    expect(await field.evaluate(node => getComputedStyle(node).outlineWidth)).toBe('3px');
    await app.screenshot('search-dpad-focus');
    await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(input.value.length, input.value.length));
    await press('ArrowRight');
    await focused(clear);
    await press('Enter');
    await focused(field);
    expect(await field.inputValue()).toBe('');
    await app.screenshot('search-clear-retains-focus');
    await field.fill('music');
    await page.getByTestId('hit-channel-channel-11').waitFor();
    // Down leaves the editor without changing the query.
    await press('ArrowDown');
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('main') !== null
      && document.activeElement?.getAttribute('data-testid') !== 'search-0')).toBe(true);
    await field.click();
    expect(await remoteBack(page)).toMatchObject({ exits: 0 });
    await expect(screen.getByRole('textbox', 'Search your library')).toHaveValue('music');
    expect(await field.evaluate(node => document.activeElement === node)).toBe(false);
    await remoteBack(page);
    await expect(screen.getByTestId('settings-screen')).toBeHidden();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/library/movies');
  } catch (error) {
    await app.screenshot('tv-walk-failure');
    throw error;
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path, saved })).toBe(200);
  }
});

test('webOS Back from a cold-linked Search returns Home before exiting', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signInRemote(page);
  await app.open('/vela/search?q=music');
  const field = page.getByRole('textbox', { name: 'Search your library' });
  await field.click();
  await expect.poll(() => field.evaluate(node => document.activeElement === node)).toBe(true);
  expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
  expect(await field.inputValue()).toBe('music');
  expect(await remoteBack(page)).toMatchObject({ exits: 0 });
  await expect(screen.getByTestId('hero-primary')).toBeVisible();
});
