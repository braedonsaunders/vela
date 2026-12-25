import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { mutePageMedia, runningBrowserPage } from '../muted-browser';
import { jumpKey } from '../../../mock-server/library-jump';

const plexId = '00000000-0000-4000-8000-000000000002';
const library = '/vela/library/1?view=library';
const keys = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const directory = keys.map((key, index) => ({ key, title: key, size: index < 3 ? 10 : index === 13 ? 30 : 5 }));
const titles = directory.flatMap(({ title, size }, bucket) => Array.from({ length: size }, (_, index) => ({
  type: 'movie', ratingKey: bucket * 100 + index + 1, title: `${title} ${String(index + 1).padStart(2, '0')}`,
  year: 2024 - index % 12,
  thumb: `/library/metadata/${(bucket * 4 + index) % 40 + 1}/thumb`,
})));

type Page = ReturnType<typeof runningBrowserPage>;

async function mockPlex(page: Page, origin: string, readIndex: () => Promise<typeof directory>, listing = titles) {
  await page.addInitScript(({ id }) => {
    localStorage.setItem('vela.servers', JSON.stringify({ selectedId: id, servers: [
      { id, name: 'Mock Plex', kind: 'plex', origin: location.origin, basePath: '/', machineIdentifier: 'mock-plex' },
    ] }));
    localStorage.setItem('vela.server-sessions', JSON.stringify({ [id]: {
      accessToken: 'mock-pms-grant', refreshToken: '', expiresAt: '9999-12-31T23:59:59Z',
      viewer: { id: 'mock-plex-owner', name: 'Mock Plex Owner', policyRevision: 'plex' },
    } }));
  }, { id: plexId });
  await page.route(url => url.hostname === 'plex.tv' || url.hostname.endsWith('.plex.tv')
    || (url.origin === origin && url.pathname !== '/vela' && !url.pathname.startsWith('/vela/')), async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 403 });
    const identity = { machineIdentifier: 'mock-plex', version: 'mock', friendlyName: 'Mock Plex' };
    let container: object;
    switch (url.pathname) {
      case '/':
      case '/identity':
        container = identity;
        break;
      case '/security/token':
        container = { token: 'mock-artwork' };
        break;
      case '/photo/:/transcode': {
        const id = /^\/library\/metadata\/(\d+)\/thumb$/.exec(url.searchParams.get('url') ?? '')?.[1];
        if (!id) return route.fulfill({ status: 404 });
        const artwork = await route.fetch({ url: `${origin}/vela/v0/artwork/title-1-${id}?kind=poster&width=300` });
        return route.fulfill({ response: artwork });
      }
      case '/library/sections':
        container = { Directory: [{ key: '1', title: 'Movies', type: 'movie' }] };
        break;
      case '/library/sections/1/firstCharacter':
        container = { Directory: await readIndex() };
        break;
      case '/library/sections/1/all': {
        const start = Number(url.searchParams.get('X-Plex-Container-Start') || 0);
        const size = Number(url.searchParams.get('X-Plex-Container-Size') || 100);
        container = { Metadata: listing.slice(start, start + size), totalSize: listing.length, librarySectionID: '1' };
        break;
      }
      default:
        container = { size: 0, Directory: [], Metadata: [] };
    }
    await route.fulfill({ json: { MediaContainer: container } });
  });
}

const letter = (page: Page, key: string) => page.getByTestId(`library-letter-${key}`);
const selected = (page: Page) => page.locator('nav[aria-label="Jump to letter"] [aria-current="true"]');
/** The letter drawn highlighted: the selection, or the tracked letter under a resting pointer. */
const lit = (page: Page) => page.locator('nav[aria-label="Jump to letter"] [data-vela-letter-lit="true"]');
const firstRow = (page: Page) => page.locator('[data-vela-grid-row="0"]');
const firstCard = (page: Page) => firstRow(page).locator('a, button').first();
const focusLabel = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
const strip = (page: Page) => page.getByRole('navigation', { name: 'Jump to letter' }).getByRole('button');
const handle = (page: Page) => page.getByTestId('library-letter-handle');
const handleState = (page: Page) => handle(page).getAttribute('data-vela-handle');
const bubble = (page: Page) => page.getByTestId('library-letter-bubble');
const grip = (page: Page) => page.getByTestId('library-letter-handle-grip');
/** The grip once it has stopped moving with the scroll that showed it. */
async function steadyGrip(page: Page) {
  let last = '';
  let steady: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    const box = await grip(page).boundingBox();
    const seen = JSON.stringify(box);
    // Only a drawn grip counts: two reads with no box are not a still one.
    const same = !!box && seen === last;
    last = seen;
    if (same) steady = box;
    return same;
  }).toBe(true);
  return steady!;
}
/** A drag has started once the bubble takes its dragging size. */
const dragging = async (page: Page) => (await bubble(page).boundingBox())?.width === 56;
/** Shows the handle by scrolling and presses its grip. It hides by itself soon after, so where a slow
 * machine came too late to press it, this scrolls and presses again. */
async function takeGrip(page: Page, press: (x: number, y: number) => Promise<unknown>) {
  let at = { x: 0, y: 0 };
  await expect.poll(async () => {
    await scrollBy(page, 40);
    const box = await steadyGrip(page);
    at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (await handleState(page) !== 'shown' || !(await landsOn(page, at.x, at.y)).handle) return false;
    await press(at.x, at.y);
    for (let look = 0; look < 40; look++) {
      if (await dragging(page)) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  }).toBe(true);
  return at;
}
const scrollBy = (page: Page, top: number) => page.locator('[data-vela-library-grid]').evaluate((track, by) => {
  let scroller = track.parentElement;
  while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  if (!scroller) throw new Error('Expected the library scroll view');
  scroller.scrollTop += by;
}, top);
/** What a touch at a window point lands on: the handle's column or the grid. */
const landsOn = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => {
  const target = document.elementFromPoint(px!, py!);
  return {
    handle: !!target?.closest('[data-testid="library-letter-handle"]'),
    grid: !!target?.closest('[data-vela-library-grid]'),
  };
}, [x, y]);
const scrollTop = (page: Page) => page.locator('[data-vela-library-grid]').evaluate(track => {
  let scroller = track.parentElement;
  while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  return scroller!.scrollTop;
});
const shownKeys = async (page: Page) => (await strip(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('data-testid'))))
  .map(id => id!.slice('library-letter-'.length));

/** One finger's touch event at (x, y), dispatched in the page. Playwright's touchscreen only taps, and
 * its mouse does not stand in for a finger on every engine, so each engine gets the same events, all
 * targeted at the element first touched, as a browser does. WebKit has no Touch constructor, so it
 * builds them with document.createTouch. */
function touchAt(page: Page, type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number) {
  return page.evaluate(([type, x, y]) => {
    const held = window as unknown as { sweptFrom?: Element };
    const target = held.sweptFrom ??= document.elementFromPoint(x, y)!;
    const legacy = document as unknown as {
      createTouch?: (view: Window, target: EventTarget, id: number, pageX: number, pageY: number, screenX: number, screenY: number) => Touch;
      createTouchList?: (...touches: Touch[]) => TouchList;
    };
    let touch: Touch;
    try {
      touch = new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y });
    } catch {
      touch = legacy.createTouch!(window, target, 1, x + scrollX, y + scrollY, x, y);
    }
    const list = (...touches: Touch[]) => (legacy.createTouchList ? legacy.createTouchList(...touches) : touches) as unknown as Touch[];
    const down = type === 'touchend' ? list() : list(touch);
    target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: list(touch) }));
    if (type === 'touchend') delete held.sweptFrom;
  }, [type, x, y] as const);
}

/** A finger pressed on one letter's middle and moved toward another's in steps. */
async function touchSweep(page: Page, from: ReturnType<typeof letter>, to: ReturnType<typeof letter>, rest = true) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const x = a.x + a.width / 2;
  const y0 = a.y + a.height / 2;
  const y1 = b.y + b.height / 2;
  const send = (type: 'touchstart' | 'touchmove' | 'touchend', y: number) => touchAt(page, type, x, y);
  await send('touchstart', y0);
  // A resting finger: the press registers after the responder's short delay and lights the strip. A
  // flick moves on at once.
  if (rest) await expect.poll(() => selected(page).count()).toBe(1);
  let at = 0;
  return {
    async moveTo(fraction: number) {
      for (const step of [1, 2, 3, 4]) await send('touchmove', y0 + (y1 - y0) * (at + (fraction - at) * step / 4));
      at = fraction;
    },
    async release() {
      await send('touchend', y1);
    },
  };
}

/** Where the strip's hit column sits against the last card column and the scroller's content edge,
 * and what a touch just inside the last card's end edge, level with a letter, lands on. */
function hitBounds(page: Page) {
  return page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Jump to letter"] [data-testid^="library-letter-"]')];
    const row = document.querySelector('[data-vela-grid-row="0"]')!;
    const card = row.lastElementChild!.getBoundingClientRect();
    let scroller = row.parentElement;
    while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const box = scroller!.getBoundingClientRect();
    const contentEnd = box.left + scroller!.clientLeft + scroller!.clientWidth;
    const hits = buttons.map(button => button.getBoundingClientRect());
    // Level with both the strip and the first row's last card.
    const top = Math.max(card.top, hits[0]!.top), bottom = Math.min(card.bottom, hits.at(-1)!.bottom);
    const under = document.elementFromPoint(card.right - 2, (top + bottom) / 2);
    return {
      clearOfCards: hits.every(hit => hit.left >= card.right - 0.5),
      clearOfScrollbar: hits.every(hit => hit.right <= contentEnd + 0.5),
      cardUnderEdge: !!under && row.contains(under),
      heights: [...new Set(hits.map(hit => Math.round(hit.height)))],
      coarse: matchMedia('(pointer: coarse)').matches,
    };
  });
}

test('Plex letters overlay the grid, follow scroll and handle the ten-foot remote', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  await page.addInitScript({ content: host });

  let releaseIndex = () => {};
  const index = new Promise<typeof directory>(resolve => { releaseIndex = () => resolve(directory); });
  await mockPlex(page, origin, () => index);
  try {
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    const before = await firstCard(page).boundingBox();
    expect(before?.width).toBeGreaterThan(0);
    expect(await letter(page, 'M').count()).toBe(0);
    releaseIndex();
    await letter(page, 'M').waitFor();
    await expect.poll(() => firstCard(page).boundingBox()).toEqual(before);
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    // The strip's own layers stay in its lane, off the toolbar: with one over the whole route, tvOS
    // moved Up from the titles past the toolbar and kept Down on it.
    const overToolbar = await page.evaluate(() => {
      const toolbar = document.querySelector('[data-testid="library-toolbar"]')!;
      const bar = toolbar.getBoundingClientRect();
      const over: string[] = [];
      for (let node = document.querySelector('[data-testid="library-letter-A"]')?.parentElement; node && !node.contains(toolbar); node = node.parentElement) {
        const box = node.getBoundingClientRect();
        if (box.left < bar.right && box.right > bar.left && box.top < bar.bottom && box.bottom > bar.top) {
          over.push(`${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}`);
        }
      }
      return over;
    });
    expect(overToolbar).toEqual([]);
    // The route-wide measuring frame stays under the route's content and takes no pointer events.
    const frameLayer = await page.getByTestId('library-letter-frame').evaluate(frame => {
      const style = getComputedStyle(frame);
      return { under: Number(style.zIndex) < 0, pointer: style.pointerEvents };
    });
    expect(frameLayer).toEqual({ under: true, pointer: 'none' });
    // Visible from the start, but nothing is highlighted until the remote enters the strip.
    expect(await letter(page, 'M').isVisible()).toBe(true);
    expect(await selected(page).count()).toBe(0);

    // Focus the last card of the first row, then enter at the tracked letter, which then highlights.
    await firstRow(page).locator('a, button').last().focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusLabel(page)).toBe('#, 10 titles');
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-#');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => new URL(page.url()).searchParams.get('start')).toBe('10');
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-A');

    // Left and Back flush the pending selection and focus the first card of the new window.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => focusLabel(page)).toMatch(/^Open B 01/);
    // Leaving the strip clears its highlight.
    await expect.poll(() => selected(page).count()).toBe(0);
    await firstRow(page).locator('a, button').last().focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusLabel(page)).toBe('B, 10 titles');
    await page.keyboard.press('ArrowUp');
    await page.evaluate(() => {
      const back = new KeyboardEvent('keydown', { cancelable: true });
      Object.defineProperty(back, 'keyCode', { value: 461 });
      window.dispatchEvent(back);
    });
    await expect.poll(() => focusLabel(page)).toMatch(/^Open A 01/);
    // The strip takes Back even when it comes in the same task as the move into it, before the
    // card's blur has settled and before the strip has drawn its focus.
    const startBefore = new URL(page.url()).searchParams.get('start');
    await firstRow(page).locator('a, button').last().focus();
    await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      const back = new KeyboardEvent('keydown', { cancelable: true });
      Object.defineProperty(back, 'keyCode', { value: 461 });
      window.dispatchEvent(back);
    });
    await expect.poll(() => focusLabel(page)).toMatch(/^Open A 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe(startBefore);

    await letter(page, 'M').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focusLabel(page)).toMatch(/^Open M 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');

    // A later row leads with a different letter while staying on the same jumped window.
    const grid = page.locator('[data-vela-library-grid]');
    // The jump to M may still be settling its own scroll: scroll again until the place holds.
    await expect.poll(() => grid.evaluate(async track => {
      let scroller = track.parentElement;
      while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) throw new Error('Expected the library scroll view');
      scroller.scrollTop = 1950;
      const asked = scroller.scrollTop;
      await new Promise(resolve => setTimeout(resolve, 500));
      return asked > 1000 && Math.abs(scroller.scrollTop - asked) < 2;
    })).toBe(true);
    // The strip tracks the row while focus is on the cards; a pointer over it shows that letter.
    await page.waitForFunction(() => document.querySelector('[data-vela-library-grid]') !== null);
    expect(await selected(page).count()).toBe(0);
    await letter(page, '#').hover();
    await expect.poll(() => lit(page).getAttribute('data-testid')).not.toBe('library-letter-M');
    await expect.poll(() => lit(page).count()).toBe(1);
    // Lit, not selected: a resting pointer is not a selection.
    expect(await selected(page).count()).toBe(0);
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');
  } finally {
    releaseIndex();
    // An artwork read still in flight must not fulfil after the test has moved on.
    await page.unrouteAll({ behavior: 'wait' });
  }
});

/** Whether the letter lies wholly inside its strip's scroll window. */
const inWindow = (target: ReturnType<typeof letter>) => target.evaluate(button => {
  let scroller = button.parentElement;
  while (scroller && !/^(auto|scroll|hidden)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  if (!scroller) return true;
  const box = button.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5;
});

test('ten-foot letters that do not fit scroll with focus and survive a resize back and forth', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  await page.addInitScript({ content: host });
  // Fifty letters: more than a 1080p strip holds even at its floor.
  const many = Array.from({ length: 50 }, (_, index) => ({ key: `K${String(index).padStart(2, '0')}`, title: `K${String(index).padStart(2, '0')}`, size: 2 }));
  const listing = many.flatMap(({ title }, bucket) => [0, 1].map(index => ({
    type: 'movie', ratingKey: bucket * 100 + index + 1, title: `${title} ${index + 1}`, year: 2020,
    thumb: `/library/metadata/${(bucket * 2 + index) % 40 + 1}/thumb`,
  })));
  await mockPlex(page, origin, async () => many, listing);
  try {
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    const first = letter(page, 'K00');
    const last = letter(page, 'K49');
    await first.waitFor();
    // Every letter is kept; the window starts at the top.
    expect(await strip(page).count()).toBe(50);
    expect(await inWindow(first)).toBe(true);
    expect(await inWindow(last)).toBe(false);

    // Moving down the letters keeps the focused one in view. Each press puts off the jump, so it lands
    // on K49 once the presses stop.
    await first.focus();
    for (let step = 0; step < 49; step++) await page.keyboard.press('ArrowDown');
    await expect.poll(() => focusLabel(page)).toBe('K49, 2 titles');
    expect(await inWindow(last)).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.get('start')).toBe('98');

    // Leaving before a queued jump fires drops it and puts the window back on the current letter. The
    // press and the blur run in one task, so the jump's delay cannot pass between them.
    await first.focus();
    await expect.poll(() => inWindow(last)).toBe(false);
    const moved = await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const to = document.activeElement?.getAttribute('data-testid');
      (document.activeElement as HTMLElement | null)?.blur();
      return to;
    });
    expect(moved).toBe('library-letter-K01');
    await expect.poll(() => inWindow(last)).toBe(true);
    expect(await inWindow(first)).toBe(false);
    await page.waitForTimeout(500);
    expect(new URL(page.url()).searchParams.get('start')).toBe('98');

    // At the last letter, a resize that fits every letter and back keeps it focused and in view.
    await last.focus();
    await expect.poll(() => inWindow(last)).toBe(true);
    await page.setViewportSize({ width: 1920, height: 2600 });
    await expect.poll(() => inWindow(first)).toBe(true);
    expect(await inWindow(last)).toBe(true);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect.poll(() => inWindow(last)).toBe(true);
    await expect.poll(() => focusLabel(page)).toBe('K49, 2 titles');

    // Wait for the new posters, not just the URL. A replacement button could have the same label.
    const target = await letter(page, 'K48').elementHandle();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open K48 1/);
    expect(await target!.evaluate(button => button === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => focusLabel(page)).toMatch(/^Open K48 1/);
    await firstRow(page).locator('a, button').last().focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusLabel(page)).toBe('K48, 2 titles');
    expect(await inWindow(letter(page, 'K48'))).toBe(true);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Plex letters fit a desktop window, spread on a short one and keep Jump for the rest', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await context.addInitScript(mutePageMedia);
    let buckets = directory;
    await mockPlex(page, origin, async () => buckets);
    await page.goto(origin + library);
    await letter(page, 'M').waitFor();
    // A mouse host: every letter in compact rows, so the strip replaces Jump.
    await expect.poll(() => shownKeys(page)).toEqual(keys);
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    await expect.poll(() => hitBounds(page)).toMatchObject({
      clearOfCards: true, clearOfScrollbar: true, cardUnderEdge: true, heights: [26], coarse: false,
    });
    await letter(page, 'Z').click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open Z 01/);
    await letter(page, 'M').click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open M 01/);
    // A pointer over the strip is in it; with the pointer and focus on the cards, the highlight goes.
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-M');
    // The pointer stays over the strip while Enter on a letter sends focus to the cards: nothing is
    // selected any more, the tracked letter is only lit under the pointer.
    await letter(page, 'Z').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open Z 01/);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).toMatch(/^Open Z 01/);
    await expect.poll(() => selected(page).count()).toBe(0);
    await expect.poll(() => lit(page).getAttribute('data-testid')).toBe('library-letter-Z');
    const cardBox = (await firstCard(page).boundingBox())!;
    await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
    await firstCard(page).focus();
    await expect.poll(() => selected(page).count()).toBe(0);

    // A short window: letters spread across the alphabet and Jump reaches the rest. A focused
    // letter the subset drops hands focus to the nearest letter still shown, without jumping.
    // Jump keeps its slot while the strip shows every letter, so the toolbar and cards stay put.
    const toolbarHeight = async () => (await page.getByTestId('library-toolbar').boundingBox())?.height;
    const fullHeight = await toolbarHeight();
    const fullCard = await firstCard(page).boundingBox();
    await letter(page, 'A').focus();
    await page.setViewportSize({ width: 1440, height: 420 });
    await expect.poll(async () => {
      const shown = await shownKeys(page);
      return shown.length > 2 && shown.length < keys.length && shown[0] === '#' && shown.at(-1) === 'Z';
    }).toBe(true);
    const shown = await shownKeys(page);
    expect(shown).not.toContain('A');
    await expect.poll(() => focusLabel(page)).toMatch(/^#, /);
    await page.waitForTimeout(600);
    // Still the window Enter on Z opened.
    expect(new URL(page.url()).searchParams.get('start')).toBe('170');
    const jump = page.getByTestId('library-jump');
    await jump.waitFor();
    expect(await toolbarHeight()).toBe(fullHeight);
    expect((await firstCard(page).boundingBox())?.y).toBe(fullCard?.y);
    // A letter left out of the subset: the nearest shown letter before it takes the highlight.
    const missing = keys.find((key, index) => index > 1 && !shown.includes(key))!;
    const standIn = [...shown].reverse().find(key => keys.indexOf(key) < keys.indexOf(missing))!;
    await jump.click();
    await page.getByTestId(`library-jump-${missing}`).click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(new RegExp(`^Open ${missing} 01`));
    await strip(page).first().hover();
    await expect.poll(() => lit(page).getAttribute('data-testid')).toBe(`library-letter-${standIn}`);
    // The Jump panel keeps main's Back to top.
    await jump.click();
    await page.getByTestId('library-jump-top').click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open # 01/);
    // A window too short for any letter takes the focused letter away: Back is no longer the strip's,
    // so Escape opens no letter's window.
    await strip(page).last().focus();
    const opened = page.url();
    await page.setViewportSize({ width: 1440, height: 160 });
    await expect.poll(() => strip(page).count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    expect(page.url()).toBe(opened);
    await page.setViewportSize({ width: 1440, height: 420 });

    // A short mouse window keeps the strip and its scroll bar: the handle is for touch phones.
    const scrollBar = () => page.locator('[data-vela-library-grid]').evaluate(track => {
      let scroller = track.parentElement;
      while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      return scroller!.offsetWidth - scroller!.clientWidth;
    });
    const bar = await scrollBar();
    await page.setViewportSize({ width: 900, height: 500 });
    await expect.poll(async () => (await shownKeys(page)).length).toBeGreaterThan(1);
    expect(await handle(page).count()).toBe(0);
    expect(await scrollBar()).toBe(bar);

    buckets = directory.slice(0, 2);
    await page.goto(origin + library);
    // The loading toolbar can draw its own Jump until the library settles.
    await firstRow(page).waitFor();
    await expect.poll(() => jump.count()).toBe(1);
    expect(await letter(page, 'A').count()).toBe(0);
    await jump.click();
    await page.getByTestId('library-jump-A').click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open A 01/);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('Plex letters stay off phones and sit in the gutter on a touch tablet', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, viewport: { width: 400, height: 844 } });
  const page = await context.newPage();
  try {
    await context.addInitScript(mutePageMedia);
    await mockPlex(page, origin, async () => directory);
    await page.goto(origin + library);
    // A phone uses the Sort menu's Jump action and draws no strip.
    await firstRow(page).waitFor();
    const sort = page.getByTestId('library-sort');
    await expect.poll(() => sort.count()).toBe(1);
    const jump = page.getByTestId('library-jump');
    expect(await jump.count()).toBe(0);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    expect(await letter(page, 'A').count()).toBe(0);
    // The web grid still measures its visible row, for the phone's scroll handle.
    expect(await page.locator('[data-vela-library-grid]').getAttribute('data-vela-grid-letters')).toBe('');
    await sort.tap();
    await page.getByTestId('library-jump-from-sort').tap();
    await page.getByTestId('library-jump-Z').tap();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open Z 01/);

    // A tablet in portrait: the strip in the gutter, touch-sized rows, the cards left to the finger.
    await page.setViewportSize({ width: 820, height: 1180 });
    await letter(page, 'A').waitFor();
    expect(await handle(page).count()).toBe(0);
    expect(await page.locator('[data-vela-library-grid]').getAttribute('data-vela-grid-letters')).toBe('');
    await expect.poll(() => hitBounds(page)).toMatchObject({ clearOfCards: true, clearOfScrollbar: true, cardUnderEdge: true });
    const bounds = await hitBounds(page);
    expect(Math.min(...bounds.heights)).toBeGreaterThanOrEqual(bounds.coarse ? 32 : 18);
    const shown = await shownKeys(page);
    expect([shown[0], shown.at(-1)]).toEqual(['#', 'Z']);
    if (shown.length < keys.length) await jump.waitFor();
    else expect(await jump.count()).toBe(0);
    await letter(page, 'M').tap();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open M 01/);

    // A finger swept along the strip from B to H: the highlight follows it, nothing is read while it
    // moves, and release jumps once, to H.
    // The tap above left M focused, which keeps the strip lit; a sweep starts from a strip at rest.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect.poll(() => selected(page).count()).toBe(0);
    const reads: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/library/sections/1/all') reads.push(url.searchParams.get('X-Plex-Container-Start') ?? '0');
    });
    const sweep = await touchSweep(page, letter(page, 'B'), letter(page, 'H'));
    await sweep.moveTo(0.5);
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-E');
    await sweep.moveTo(1);
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-H');
    expect(reads).toEqual([]);
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');
    await sweep.release();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open H 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe('55');
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(reads).toEqual(['55']);
    // A sweep focuses nothing: the strip goes back to rest.
    await expect.poll(() => selected(page).count()).toBe(0);

    // A flick that moves before the press registers still follows the finger and jumps once, to B.
    reads.length = 0;
    const flick = await touchSweep(page, letter(page, 'H'), letter(page, 'B'), false);
    await flick.moveTo(0.5);
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-E');
    await flick.moveTo(1);
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe('library-letter-B');
    expect(reads).toEqual([]);
    await flick.release();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open B 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe('20');
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(reads).toEqual(['20']);
    await expect.poll(() => selected(page).count()).toBe(0);

    // Landscape: where every letter does not fit, the ends stay and Jump returns.
    await page.setViewportSize({ width: 1180, height: 600 });
    await expect.poll(async () => {
      const landscape = await shownKeys(page);
      return landscape.length > 1 && landscape.length < keys.length && landscape[0] === '#' && landscape.at(-1) === 'Z';
    }).toBe(true);
    await jump.waitFor();
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('Plex phones scrub the library by letter with a handle that shows while scrolling', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, viewport: { width: 390, height: 844 } });
  await context.addInitScript(mutePageMedia);
  const page = await context.newPage();
  try {
    await mockPlex(page, origin, async () => directory);
    // Each window read, by where it starts.
    const windowReads: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/library/sections/1/all') windowReads.push(url.searchParams.get('X-Plex-Container-Start') ?? '0');
    });
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    // Nothing at rest; the handle is no screen-reader stop.
    await expect.poll(() => handleState(page)).toBe('hidden');
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    expect(await handle(page).getAttribute('aria-hidden')).toBe('true');

    // Scrolling shows it, with the letter at the top of the grid in the bubble; it hides once scrolling stops.
    await page.locator('[data-vela-library-grid]').evaluate(async track => {
      let scroller = track.parentElement;
      while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) throw new Error('Expected the library scroll view');
      for (let step = 0; step < 60; step++) {
        const card = track.querySelector('[aria-label^="Open M 03"]');
        if (card) return card.scrollIntoView({ block: 'start' });
        scroller.scrollTop += scroller.clientHeight / 2;
        await new Promise(next => requestAnimationFrame(() => requestAnimationFrame(next)));
      }
      throw new Error('Expected M 03 in the first window');
    });
    await expect.poll(() => handleState(page)).toBe('shown');
    await expect.poll(() => bubble(page).textContent()).toBe('M');
    await expect.poll(() => handleState(page)).toBe('hidden');

    // A phone in landscape takes the handle too.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => handleState(page)).toBe('hidden');
    await scrollBy(page, -100);
    await expect.poll(() => handleState(page)).toBe('shown');
    expect(await page.getByTestId('library-jump').count()).toBe(1);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    // So does a wide one.
    await page.setViewportSize({ width: 956, height: 440 });
    await expect.poll(() => handleState(page)).toBe('hidden');
    await scrollBy(page, 100);
    await expect.poll(() => handleState(page)).toBe('shown');
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => handleState(page)).toBe('hidden');

    // A rotation mid-drag gives the drag up: no jump, and the handle hides again.
    const held = await takeGrip(page, async (x, y) => {
      await page.mouse.up();
      await page.mouse.move(x, y);
      await page.mouse.down();
    });
    await page.mouse.move(held.x, held.y + 150, { steps: 3 });
    // Released at once, before the new track may be drawn: still no jump on the old scale.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.mouse.up();
    await expect.poll(async () => (await bubble(page).boundingBox())?.width).toBe(44);
    await expect.poll(() => handleState(page)).toBe('hidden');
    expect(new URL(page.url()).searchParams.get('start')).toBeNull();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => handleState(page)).toBe('hidden');

    // A drag shows the letter under the finger and reads nothing; release jumps once, to that letter.
    // A finger, as on a phone: pressed on the grip, then slid down the track in steps.
    const { x, y } = await takeGrip(page, (x, y) => touchAt(page, 'touchstart', x, y));
    windowReads.length = 0;
    const slide = async (from: number, to: number) => {
      for (const step of [1, 2, 3, 4]) await touchAt(page, 'touchmove', x, from + (to - from) * step / 4);
    };
    // Halfway down the track the bubble has moved past F to a letter from the middle of the alphabet.
    await slide(y, 422);
    await expect.poll(async () => /^[G-T]$/.test(await bubble(page).textContent() ?? '')).toBe(true);
    await slide(422, 843);
    await expect.poll(() => bubble(page).textContent()).toBe('Z');
    expect(windowReads).toEqual([]);
    expect(new URL(page.url()).searchParams.get('start')).toBeNull();
    await touchAt(page, 'touchend', x, 843);
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open Z 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe('170');
    // Exactly one jump: one window read, at Z.
    expect(windowReads).toEqual(['170']);
    await expect.poll(() => handleState(page)).toBe('hidden');

    // Only a title-ascending library has one.
    await page.goto(origin + library + '&dir=desc');
    await firstRow(page).waitFor();
    // The loading toolbar can draw its own until the library settles.
    await expect.poll(() => page.getByTestId('library-sort').count()).toBe(1);
    await scrollBy(page, 400);
    expect(await handle(page).count()).toBe(0);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('Plex phone handle shows at full strength at once under Reduce Motion', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  await context.addInitScript(mutePageMedia);
  const page = await context.newPage();
  try {
    await mockPlex(page, origin, async () => directory);
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    await expect.poll(() => handleState(page)).toBe('hidden');
    // The opacity in the same frame the handle is shown: no fade in between.
    await handle(page).evaluate(node => {
      const seen: string[] = [];
      (window as unknown as { handleOpacity: string[] }).handleOpacity = seen;
      new MutationObserver(() => {
        if (node.getAttribute('data-vela-handle') === 'shown') seen.push(getComputedStyle(node.firstElementChild!).opacity);
      }).observe(node, { attributes: true, attributeFilter: ['data-vela-handle'] });
    });
    await scrollBy(page, 300);
    await expect.poll(() => page.evaluate(() => (window as unknown as { handleOpacity: string[] }).handleOpacity)).toEqual(['1']);
  } finally {
    // Artwork may still be on its way: closing must not fail its reply.
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('Plex phone handle leaves the grid\'s end column to taps and scrolling', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, viewport: { width: 390, height: 844 } });
  await context.addInitScript(mutePageMedia);
  const page = await context.newPage();
  try {
    await mockPlex(page, origin, async () => directory);
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    await expect.poll(() => handleState(page)).toBe('hidden');
    // The end column's card, inside the handle's column and under where its grip and bubble draw.
    const lastCard = firstRow(page).locator('a, button').last();
    const card = (await lastCard.boundingBox())!;
    const x = card.x + card.width - 12;
    expect(x).toBeGreaterThan(390 - 44);
    expect(await landsOn(page, x, card.y + card.height / 2)).toEqual({ handle: false, grid: true });
    const label = await lastCard.getAttribute('aria-label');
    await page.touchscreen.tap(x, card.y + card.height / 2);
    await expect.poll(() => new URL(page.url()).pathname).not.toBe('/vela/library/1');
    expect(label).toMatch(/^Open /);
    await page.goBack();
    await firstRow(page).waitFor();
    await expect.poll(() => handleState(page)).toBe('hidden');

    // Scrolling from the end column moves the grid, at rest and while the handle shows.
    const grip = page.getByTestId('library-letter-handle-grip');
    const hidden = (await grip.boundingBox())!;
    expect(await landsOn(page, hidden.x + hidden.width / 2, hidden.y + hidden.height / 2)).toEqual({ handle: false, grid: true });
    const before = await scrollTop(page);
    await page.mouse.move(x, 600);
    await page.mouse.wheel(0, 500);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(before);
    await expect.poll(() => handleState(page)).toBe('shown');
    const shown = (await grip.boundingBox())!;
    const ball = (await bubble(page).boundingBox())!;
    // The grip takes the finger; the bubble and the rest of the column do not.
    expect((await landsOn(page, shown.x + shown.width / 2, shown.y + shown.height / 2)).handle).toBe(true);
    expect(await landsOn(page, ball.x + ball.width / 2, ball.y + ball.height / 2)).toEqual({ handle: false, grid: true });
    const away = shown.y > 500 ? shown.y - 100 : shown.y + shown.height + 100;
    expect(await landsOn(page, x, away)).toEqual({ handle: false, grid: true });
    const during = await scrollTop(page);
    await page.mouse.move(x, away);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(during);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

/** A fresh context signed in to the Ether mock as the demo viewer. With a TV host, which is
 * standalone and has no page-origin server, the same session is saved as a chosen Ether server. */
async function etherPage(origin: string, viewport: { width: number; height: number }, host?: string) {
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', viewport });
  await context.addInitScript(mutePageMedia);
  const page = await context.newPage();
  await page.goto(origin + '/vela/');
  await page.getByRole('button', { name: 'Sign in with a username instead', exact: true }).click();
  await page.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.getByTestId('profile-menu').waitFor();
  if (host) {
    await page.evaluate(({ origin, etherId }) => {
      localStorage.setItem('vela.servers', JSON.stringify({ selectedId: etherId, servers: [
        { id: etherId, name: 'Demo Server', kind: 'ether', origin, basePath: '/' },
      ] }));
      localStorage.setItem('vela.server-sessions', JSON.stringify({ [etherId]: JSON.parse(localStorage.getItem('vela.session')!) }));
    }, { origin, etherId: '00000000-0000-4000-8000-000000000003' });
    await page.addInitScript({ content: host });
  }
  return { context, page };
}

const etherMovies = '/vela/library/movies?view=library&sort=title&dir=asc';
const titleCount = (page: Page) => page.getByTestId('library-toolbar').getByText(/^\d[\d,]* titles$/).first().textContent();
const firstTitleKey = async (page: Page) => {
  const label = await firstCard(page).getAttribute('aria-label');
  const name = /^Open (.+?)(?:, |$)/.exec(label ?? '')?.[1];
  return name ? jumpKey(name) : undefined;
};

test('the compact Movies header fits all labels and controls before and after scrolling', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const { context, page } = await etherPage(origin, { width: 430, height: 844 });
  const authFailures: string[] = [];
  page.on('response', response => {
    const { origin: responseOrigin, pathname } = new URL(response.url());
    if (responseOrigin === origin && [401, 403].includes(response.status())) {
      authFailures.push(`${response.status()} ${pathname}`);
    }
  });
  try {
    await page.route('**/vela/v0/libraries/movies/items?**', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), total: 25_852 } });
    });
    const toolbar = page.getByTestId('library-toolbar');
    const labels = ['For You', 'Library', 'Collections'];
    for (const width of [320, 375, 430]) {
      // Load each phone viewport at its final width. This exercises the initial
      // compact layout and its scrolled state with the same signed-in viewer.
      await page.setViewportSize({ width, height: 844 });
      await page.goto(origin + etherMovies);
      await firstRow(page).waitFor();
      await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
      await scrollBy(page, -100_000);
      for (const scrolled of [false, true]) {
        if (scrolled) {
          await scrollBy(page, 250);
          await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
        }
        // Observe one layout per sample while the font and width measurements settle.
        await expect.poll(async () => {
          const layout = await page.evaluate(viewportWidth => {
            const node = document.querySelector('[data-testid="library-toolbar"]');
            if (!node) return null;
            const segments = node.querySelector('[data-testid="library-segmented-tabs"]');
            const scrolling = node.querySelector('[data-testid="library-scrolling-tabs"]');
            const row = segments ?? scrolling;
            const search = node.querySelector<HTMLInputElement>('input[aria-label="Search this library"]');
            const filters = node.querySelector('[data-testid="library-filters"]');
            const sort = node.querySelector('[data-testid="library-sort"]');
            if (!row || !search || !filters || !sort) return null;

            const tabs = [...row.querySelectorAll('[role="tab"]')];
            const bounds = tabs.map(tab => tab.getBoundingClientRect());
            const rowBox = row.getBoundingClientRect();
            const searchBox = search.getBoundingClientRect();
            const filterBox = filters.getBoundingClientRect();
            const sortBox = sort.getBoundingClientRect();
            const shared = {
              labels: tabs.map(tab => tab.getAttribute('aria-label')),
              tabsAboveSearch: rowBox.bottom <= searchBox.top,
              controlsFit: searchBox.width > 0 && filterBox.width > 0 && sortBox.width > 0 &&
                searchBox.right <= filterBox.left && filterBox.right <= sortBox.left && sortBox.right <= viewportWidth,
              placeholder: search.placeholder,
            };
            const textRanges = tabs.map(tab => {
              const label = tab.getAttribute('aria-label');
              const walker = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                const text = walker.currentNode;
                const parent = text.parentElement;
                if (text.textContent?.trim() !== label || !parent || getComputedStyle(parent).visibility !== 'visible') continue;
                const range = document.createRange();
                range.selectNodeContents(text);
                return { range, container: parent.getBoundingClientRect() };
              }
            });
            if (segments) {
              const widths = bounds.map(box => box.width);
              const font = getComputedStyle(search, '::placeholder');
              const style = getComputedStyle(search);
              const canvas = document.createElement('canvas').getContext('2d')!;
              canvas.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
              return {
                ...shared,
                mode: 'segmented',
                tabsInsideViewport: bounds.every(box => box.width > 0 && box.left >= 0 && box.right <= viewportWidth),
                labelsUnclipped: textRanges.every(text => {
                  if (!text) return false;
                  const content = text.range.getBoundingClientRect();
                  return content.left >= text.container.left - 1 && content.right <= text.container.right + 1;
                }),
                equalTabWidths: Math.max(...widths) - Math.min(...widths) <= 1,
                placeholderFits: canvas.measureText(search.placeholder).width <=
                  search.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
              };
            }

            const selected = bounds.filter((_, index) => tabs[index]?.getAttribute('aria-selected') === 'true');
            return {
              ...shared,
              mode: 'scrolling',
              singleLine: bounds.every(box => box.height > 0 && box.top === bounds[0]?.top) &&
                textRanges.every(text => text?.range.getClientRects().length === 1),
              selectedTabFullyVisible: selected.length === 1 && selected.every(box => box.width > 0 &&
                box.left >= Math.max(rowBox.left, 0) && box.right <= Math.min(rowBox.right, viewportWidth)),
            };
          }, width);
          const shared = {
            labels,
            tabsAboveSearch: true,
            controlsFit: true,
            placeholder: 'Search 25,852 titles',
          };
          const expectedLayout = width === 320 && layout?.mode === 'scrolling'
            ? { ...shared, mode: 'scrolling', singleLine: true, selectedTabFullyVisible: true }
            : { ...shared, mode: 'segmented', tabsInsideViewport: true, labelsUnclipped: true, equalTabWidths: true, placeholderFits: true };
          const observed = { path: new URL(page.url()).pathname, layout };
          return isDeepStrictEqual(observed, { path: '/vela/library/movies', layout: expectedLayout }) ? null : observed;
        }).toBeNull();
        expect(await toolbar.getByRole('button', { name: /^(Previous|Next) tabs$/ }).count()).toBe(0);
        expect(await toolbar.getByTestId('library-jump').count()).toBe(0);
        expect(await toolbar.getByText('25,852 titles', { exact: true }).count()).toBe(0);
      }
    }
  } catch (error) {
    if (error instanceof Error) {
      const diagnostic = await page.evaluate(() => {
        const toolbar = document.querySelector('[data-testid="library-toolbar"]');
        const segmented = document.querySelector('[data-testid="library-segmented-tabs"]');
        const scrolling = document.querySelector('[data-testid="library-scrolling-tabs"]');
        return {
          width: window.innerWidth,
          toolbarWidth: toolbar?.getBoundingClientRect().width ?? null,
          segmented: !!segmented,
          scrolling: !!scrolling,
          tabs: [...(segmented ?? scrolling)?.querySelectorAll('[role="tab"]') ?? []]
            .map(tab => tab.getAttribute('aria-label')),
          search: !!toolbar?.querySelector('input[aria-label="Search this library"]'),
          filters: !!toolbar?.querySelector('[data-testid="library-filters"]'),
          sort: !!toolbar?.querySelector('[data-testid="library-sort"]'),
        };
      }).catch(() => undefined);
      error.message += `\nCompact test page: ${new URL(page.url()).pathname}. Auth responses: ${authFailures.join(', ') || 'none'}. Layout: ${JSON.stringify(diagnostic)}.`;
    }
    throw error;
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('Ether letters start the listing at the bucket key and keep the whole library on the ten-foot remote', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  const { context, page } = await etherPage(origin, { width: 1920, height: 1080 }, host);
  try {
    const reads: URL[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^\/vela\/v0\/libraries\/movies\/(items|jump)$/.test(url.pathname)) reads.push(url);
    });
    await page.goto(origin + etherMovies);
    await letter(page, 'M').waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    expect(reads.some(url => url.pathname.endsWith('/jump') && url.searchParams.get('sort') === 'title' && url.searchParams.get('direction') === 'asc')).toBe(true);
    const total = await titleCount(page);
    expect(total).toMatch(/^\d/);
    const first = (await shownKeys(page))[0]!;
    // Nothing is highlighted until the remote enters the strip.
    expect(await selected(page).count()).toBe(0);

    // Enter at the tracked letter, then move down and let the selection settle.
    await firstRow(page).locator('a, button').last().focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusLabel(page)).toMatch(new RegExp(`^${first}, \\d+ titles?$`));
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe(`library-letter-${first}`);
    await page.keyboard.press('ArrowDown');
    const second = (await shownKeys(page))[1]!;
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe(`library-letter-${second}`);
    await expect.poll(() => Number(new URL(page.url()).searchParams.get('start'))).toBeGreaterThan(0);
    await expect.poll(() => firstTitleKey(page)).toBe(second);

    // Select on M: focus lands on the first card of M, read from the M bucket with no numeric cursor.
    await letter(page, 'M').focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => /^Open /.test(await focusLabel(page) ?? '') && await firstTitleKey(page)).toBe('M');
    expect(await focusLabel(page)).toBe(await firstCard(page).getAttribute('aria-label'));
    const items = reads.filter(url => url.pathname.endsWith('/items') && url.searchParams.get('from') === 'M');
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.searchParams.has('cursor')).toBe(false);
    expect(reads.some(url => url.pathname.endsWith('/items') && /^\d+$/.test(url.searchParams.get('cursor') ?? ''))).toBe(false);
    // The server counts a from read from the bucket; the toolbar still counts the whole library.
    expect(await titleCount(page)).toBe(total);
    // Focus left the strip with Select; a pointer over it lights the tracked letter again, without
    // selecting it.
    expect(await selected(page).count()).toBe(0);
    await letter(page, first).hover();
    await expect.poll(() => lit(page).getAttribute('data-testid')).toBe('library-letter-M');
    expect(await selected(page).count()).toBe(0);

    // Scrolling the jumped window moves the lit letter further down.
    const start = new URL(page.url()).searchParams.get('start');
    await page.locator('[data-vela-library-grid]').evaluate(track => {
      let scroller = track.parentElement;
      while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) throw new Error('Expected the library scroll view');
      scroller.scrollTop = scroller.scrollHeight;
    });
    await expect.poll(() => lit(page).getAttribute('data-testid')).not.toBe('library-letter-M');
    expect(await selected(page).count()).toBe(0);
    expect(new URL(page.url()).searchParams.get('start')).toBe(start);
    expect(await titleCount(page)).toBe(total);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

/** Answers every listing read that carries `from` with 400, as a server would for a library that no
 * longer qualifies, and records each listing read. */
async function refuseFrom(page: Page, origin: string): Promise<URL[]> {
  const items: URL[] = [];
  await page.route(url => url.origin === origin && url.pathname === '/vela/v0/libraries/movies/items', async route => {
    const url = new URL(route.request().url());
    items.push(url);
    if (!url.searchParams.has('from')) return route.fallback();
    await route.fulfill({ status: 400, json: { error: { class: 'invalid', code: 'unsupported_library_query', message: 'from is not supported here' } } });
  });
  return items;
}

test('a jump the server refuses drops the letters and opens the top; ten-foot focus lands on its first poster, a pointer\'s nowhere', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  const tv = await etherPage(origin, { width: 1920, height: 1080 }, host);
  try {
    const { page } = tv;
    await page.goto(origin + etherMovies);
    await letter(page, 'M').waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    const items = await refuseFrom(page, origin);
    await firstRow(page).locator('a, button').last().focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusLabel(page)).toMatch(/^[A-Z#], \d+ titles?$/);
    await letter(page, 'M').focus();
    await page.keyboard.press('Enter');
    // The strip goes away with focus on it; focus moves on to the first poster of the top.
    await expect.poll(() => page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    await expect.poll(async () => /^Open /.test(await focusLabel(page) ?? '') && await firstTitleKey(page)).toBe('A');
    expect(await focusLabel(page)).toBe(await firstCard(page).getAttribute('aria-label'));
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    const refused = items.findIndex(url => url.searchParams.has('from'));
    expect(refused).toBeGreaterThanOrEqual(0);
    expect(items.slice(refused + 1).length).toBeGreaterThan(0);
    expect(items.slice(refused + 1).every(url => !url.searchParams.has('from') && !url.searchParams.has('cursor'))).toBe(true);
  } finally {
    await tv.page.unrouteAll({ behavior: 'wait' });
    await tv.context.close();
  }

  const desk = await etherPage(origin, { width: 1440, height: 900 });
  try {
    const { page } = desk;
    await page.goto(origin + etherMovies);
    await letter(page, 'M').waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    await refuseFrom(page, origin);
    await letter(page, 'M').click();
    await expect.poll(() => page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    await expect.poll(() => firstTitleKey(page)).toBe('A');
    expect(await focusLabel(page) ?? '').not.toMatch(/^Open /);
  } finally {
    await desk.page.unrouteAll({ behavior: 'wait' });
    await desk.context.close();
  }
});

test('an Ether server without the jump feature shows no letters and no Jump, and a jumped link opens at the top', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const { context, page } = await etherPage(origin, { width: 1440, height: 900 });
  try {
    let described = 0;
    const jumps: string[] = [];
    const items: URL[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/vela/v0/libraries/movies/items') items.push(url);
    });
    // An older server: the capabilities say nothing of libraryJump and /jump does not exist.
    await page.route(url => url.origin === origin && url.pathname === '/vela/v0/capabilities', async route => {
      const headers = { ...route.request().headers() };
      delete headers['if-none-match'];
      const answer = await (await route.fetch({ headers })).json() as { features: Record<string, unknown> };
      delete answer.features.libraryJump;
      described++;
      await route.fulfill({ json: answer, headers: { 'cache-control': 'no-store' } });
    });
    await page.route(url => url.origin === origin && /\/libraries\/[^/]+\/jump$/.test(url.pathname), async route => {
      jumps.push(route.request().url());
      await route.fulfill({ status: 404, json: { error: { class: 'not-found', code: 'not_found', message: 'Not found' } } });
    });
    // A jumped link: the store settles the server's (absent) index before it reads the listing, so
    // once the grid draws the capability check is done. It opens at the top, never at a numeric offset.
    await page.goto(origin + etherMovies + '&start=40');
    await firstRow(page).waitFor();
    await page.getByTestId('vela-launch').waitFor({ state: 'hidden' });
    await expect.poll(() => titleCount(page)).toMatch(/^\d/);
    expect(described).toBeGreaterThan(0);
    expect(await firstTitleKey(page)).toBe('A');
    expect(items.length).toBeGreaterThan(0);
    expect(items.every(url => !url.searchParams.has('cursor') && !url.searchParams.has('from'))).toBe(true);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    expect(await page.getByTestId('library-jump').count()).toBe(0);
    expect(await page.getByTestId('library-jump-slot').count()).toBe(0);
    expect(jumps).toEqual([]);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});
