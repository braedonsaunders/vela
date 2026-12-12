import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { mutePageMedia, runningBrowserPage } from '../muted-browser';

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
const shownKeys = async (page: Page) => (await strip(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('data-testid'))))
  .map(id => id!.slice('library-letter-'.length));

/** A finger pressed on one letter's middle and moved toward another's in steps, as touch events
 * dispatched in the page. Playwright's touchscreen only taps, and its mouse does not stand in for a
 * finger here, so every engine gets the same events, all targeted at the pressed letter as a browser
 * does. WebKit has no Touch constructor, so it builds them with document.createTouch. */
async function touchSweep(page: Page, from: ReturnType<typeof letter>, to: ReturnType<typeof letter>, rest = true) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const x = a.x + a.width / 2;
  const y0 = a.y + a.height / 2;
  const y1 = b.y + b.height / 2;
  const send = (type: 'touchstart' | 'touchmove' | 'touchend', y: number) => page.evaluate(([type, x, y]) => {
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

    await letter(page, 'M').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focusLabel(page)).toMatch(/^Open M 01/);
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');

    // A later row leads with a different letter while staying on the same jumped window.
    const grid = page.locator('[data-vela-library-grid]');
    await grid.evaluate(track => {
      let scroller = track.parentElement;
      while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) throw new Error('Expected the library scroll view');
      scroller.scrollTop = 1950;
    });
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
    // A phone keeps the toolbar's Jump button and draws no strip.
    await firstRow(page).waitFor();
    const jump = page.getByTestId('library-jump');
    await expect.poll(() => jump.count()).toBe(1);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    expect(await letter(page, 'A').count()).toBe(0);
    // Nor does the web grid measure a lane or its visible row for a strip.
    expect(await page.locator('[data-vela-library-grid]').getAttribute('data-vela-grid-letters')).toBeNull();
    await jump.tap();
    await page.getByTestId('library-jump-Z').tap();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open Z 01/);

    // A tablet in portrait: the strip in the gutter, touch-sized rows, the cards left to the finger.
    await page.setViewportSize({ width: 820, height: 1180 });
    await letter(page, 'A').waitFor();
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
