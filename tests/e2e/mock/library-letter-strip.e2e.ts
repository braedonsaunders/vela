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

async function mockPlex(page: Page, origin: string, readIndex: () => Promise<typeof directory>) {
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
        container = { Metadata: titles.slice(start, start + size), totalSize: titles.length, librarySectionID: '1' };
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
    await expect.poll(() => selected(page).getAttribute('data-testid')).not.toBe('library-letter-M');
    await expect.poll(() => selected(page).count()).toBe(1);
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');
  } finally {
    releaseIndex();
    // An artwork read still in flight must not fulfil after the test has moved on.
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
    expect(new URL(page.url()).searchParams.get('start')).toBe('80');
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
    await expect.poll(() => selected(page).getAttribute('data-testid')).toBe(`library-letter-${standIn}`);
    // The Jump panel keeps main's Back to top.
    await jump.click();
    await page.getByTestId('library-jump-top').click();
    await expect.poll(() => firstCard(page).getAttribute('aria-label')).toMatch(/^Open # 01/);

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
    // A phone keeps the toolbar's Jump button and draws no strip.
    await firstRow(page).waitFor();
    const jump = page.getByTestId('library-jump');
    await expect.poll(() => jump.count()).toBe(1);
    expect(await page.getByRole('navigation', { name: 'Jump to letter' }).count()).toBe(0);
    expect(await letter(page, 'A').count()).toBe(0);
    // The web grid still measures its visible row, for the phone's scroll handle.
    expect(await page.locator('[data-vela-library-grid]').getAttribute('data-vela-grid-letters')).toBe('');
    await jump.tap();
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
  try {
    await context.addInitScript(mutePageMedia);
    const page = await context.newPage();
    await mockPlex(page, origin, async () => directory);
    // Each window read, by where it starts.
    const windowReads: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/library/sections/1/all') windowReads.push(url.searchParams.get('X-Plex-Container-Start') ?? '0');
    });
    await page.goto(origin + library);
    await firstRow(page).waitFor();
    // Nothing at rest; Jump stays, and the handle is no screen-reader stop.
    await expect.poll(() => handleState(page)).toBe('hidden');
    expect(await page.getByTestId('library-jump').count()).toBe(1);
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

    // A phone in landscape takes the handle too, beside Jump.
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
    await scrollBy(page, 40);
    await expect.poll(() => handleState(page)).toBe('shown');
    const held = await steadyGrip(page);
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
    await page.mouse.down();
    await expect.poll(() => dragging(page)).toBe(true);
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2 + 150, { steps: 3 });
    // Released at once, before the new track may be drawn: still no jump on the old scale.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.mouse.up();
    await expect.poll(async () => (await bubble(page).boundingBox())?.width).toBe(44);
    await expect.poll(() => handleState(page)).toBe('hidden');
    expect(new URL(page.url()).searchParams.get('start')).toBeNull();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => handleState(page)).toBe('hidden');

    // A drag shows the letter under the finger and reads nothing; release jumps once, to that letter.
    await scrollBy(page, 40);
    await expect.poll(() => handleState(page)).toBe('shown');
    const box = await steadyGrip(page);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    windowReads.length = 0;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect.poll(() => dragging(page)).toBe(true);
    // Halfway down the track the bubble names a letter from the middle of the alphabet.
    await page.mouse.move(x, 422, { steps: 4 });
    await expect.poll(async () => /^[F-T]$/.test(await bubble(page).textContent() ?? '')).toBe(true);
    await page.mouse.move(x, 843, { steps: 4 });
    await expect.poll(() => bubble(page).textContent()).toBe('Z');
    expect(windowReads).toEqual([]);
    expect(new URL(page.url()).searchParams.get('start')).toBeNull();
    await page.mouse.up();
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
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  } finally {
    await context.close();
  }
});

test('Plex phone handle shows at full strength at once under Reduce Motion', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  try {
    await context.addInitScript(mutePageMedia);
    const page = await context.newPage();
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
    // Artwork may still be on its way: closing must not fail its reply.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  } finally {
    await context.close();
  }
});

test('Plex phone handle leaves the grid\'s end column to taps and scrolling', async ({ app, browser }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const engine = runningBrowserPage(origin).context().browser()!;
  const context = await engine.newContext({ serviceWorkers: 'block', locale: 'en-US', hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    await context.addInitScript(mutePageMedia);
    const page = await context.newPage();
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
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  } finally {
    await context.close();
  }
});
