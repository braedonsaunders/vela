import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Library, LibraryContents, Page as ProtocolPage } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { tabTo, videoState, waitForVideoPlayback } from './player-ready';
import { openSettings } from './settings-controls';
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
  await page.addInitScript({ content: host + '\nif (location.protocol !== "about:" && sessionStorage.getItem("e2e-own-keyboard")) window.__VELA_WEB_APP_HOST__.tv.tvKeyboard = true;' });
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
    const box = kept ? Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${kept}"]`)).map(card => card.getBoundingClientRect()).find(rect => rect.width > 0) : undefined;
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
  // The toolbar's remote-focusable controls in order, named as the place names the focused one.
  const controls = await page.evaluate(() => {
    const toolbar = document.querySelector('[data-testid="library-toolbar"]')!;
    const name = (window as typeof window & { velaControl(el: Element | null): string }).velaControl;
    return Array.from(toolbar.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'))
      .filter(el => el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
      .map(name);
  });
  const at = controls.indexOf(onTab.control);
  // The last tab, then Search (Android TV's own search went from Collections to a poster here).
  expect(controls.slice(at + 1, at + 3)).toEqual(['tab:Collections:false', 'Search this library']);
  expect(controls).toContain('Filters');
  expect(controls.some(control => control.startsWith('Sort'))).toBe(true);
  const along = async (key: 'ArrowRight' | 'ArrowLeft', control: string) => {
    await page.keyboard.press(key);
    await expect.poll(async () => (await place(page)).control, { message: `${key} to ${control}` }).toBe(control);
    for (const seen of await frames(page)) expect(seen).toEqual({ ...onTab, control });
  };
  // Press past the last control, then return via the first tab.
  for (const control of controls.slice(at + 1)) await along('ArrowRight', control);
  await along('ArrowRight', controls.at(-1)!);
  for (const control of controls.slice(0, -1).reverse()) await along('ArrowLeft', control);
  for (const control of controls.slice(1, at + 1)) await along('ArrowRight', control);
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

for (const installed of [false, true]) {
  test(`Down keeps player volume, menu navigation and idle wake on ${installed ? 'webOS' : 'web'}`, async ({ app, browser, screen }) => {
    if (installed) await app.open('/vela/');
    else await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: 640, height: 640 });
    if (installed) await signInRemote(page);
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
      for (const target of [timeline, installed ? page.getByTestId('player-close') : play]) {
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
      await page.getByTestId('player-more-button').click();
      const menu = page.getByTestId('player-menu');
      expect(await page.locator('#player-info-entry').count()).toBe(0);
      await tabTo(page, menu.getByTestId('player-start-over'));
      await page.keyboard.press('ArrowDown');
      expect(await menu.getByTestId(installed ? 'player-audio-button' : 'player-start-over').evaluate(el => document.activeElement === el)).toBe(true);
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
}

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
    const info = 'player-info-button';
    const more = 'player-more-button';
    await page.mouse.move(720, 700);
    const play = page.getByTestId('player-toggle');
    await play.click();
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
    expect(await page.locator('#player-info-entry').count()).toBe(0);
    for (const id of ['player-toggle', 'player-mute', more, info]) {
      await tabTo(page, page.getByTestId(id));
      await page.keyboard.press('ArrowDown');
      await expect(screen.getByTestId('player-info-close')).toBeFocused();
      expect(await remoteBack(page)).toEqual({ fallbacks: 0, exits: 0 });
      await expect(screen.getByTestId(id)).toBeFocused();
    }
    const chromium = await browser.evaluate(() => /Chrome/.test(navigator.userAgent));
    let position = Math.round((await videoState(browser)).position);
    const buttons = ['player-toggle', 'player-back-10', 'player-forward-10', 'player-start-over', 'player-mute',
      'player-cc-button', 'player-audio-button', 'player-quality-button', 'player-speed-button', 'player-chapters-button',
      'player-sleep-button', 'player-pip-button', 'player-fullscreen', more, info];
    for (const id of buttons) {
      const button = page.getByTestId(id);
      const pip = id === 'player-pip-button';
      if (pip && !chromium && !(await button.count())) continue;
      for (const key of ['ArrowRight', 'ArrowLeft']) {
        let destination = id;
        if (key === 'ArrowRight' && id === 'player-fullscreen') destination = more;
        if (key === 'ArrowRight' && id === more) destination = info;
        if (key === 'ArrowLeft' && id === info) destination = more;
        if (destination === id) position += key === 'ArrowRight' ? 10 : -10;
        if (pip) await expect(screen.getByTestId(id)).toBeEnabled();
        await tabTo(page, button);
        await page.keyboard.press(key);
        await expect.poll(async () => Math.round((await videoState(browser)).position)).toBe(position);
        // Seeking temporarily disables Picture in picture and releases its browser focus.
        if (pip) expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        else await expect(screen.getByTestId(destination)).toBeFocused();
      }
    }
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
        await expect.poll(async () => Math.round((await videoState(browser)).position)).toBe(position);
        await expect(screen.getByTestId(start)).toBeFocused();
      }
      for (const [key, destination] of [['ArrowRight', more], ['ArrowRight', info], ['ArrowLeft', more], ['ArrowRight', info]]) {
        await page.keyboard.press(key);
        await expect(screen.getByTestId(destination)).toBeFocused();
        expect(Math.round((await videoState(browser)).position)).toBe(position);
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
      expect(Math.round((await videoState(browser)).position)).toBe(position);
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

// With the Movies grid at the top, these are the host's Left destinations on main.
for (const skin of ['Cinematic', 'Mochi', 'Lounge', 'Index']) {
  test(`webOS Left leaves the first library tab and Right stops at the last control in ${skin}`, async ({ app, browser, screen }) => {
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
    await expect(screen.getByRole('link', skin === 'Index' ? 'Movies' : 'Vela home')).toBeFocused();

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
