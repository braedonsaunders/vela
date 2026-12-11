import { expect } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const FILM = 'title-1-1';

/** The film's watch state as the case found it; the answer puts it back once every playback the
 * case started has stopped (the mock traces the film's starts and stops), so a late stop cannot
 * write over the restored progress. Call it off the watch route. */
async function watchState(browser: Browser) {
  const before = await browser.evaluate(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  }, FILM);
  const trace = (method: 'GET' | 'POST' | 'DELETE') => browser.evaluate(async ({ method, id }) => {
    const response = await fetch('/__admin/video-playback-trace', method === 'POST' ? {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ titleId: id }),
    } : { method });
    if (!response.ok) throw new Error('The mock playback trace failed');
    const trace = await response.json() as { starts: unknown[]; stops: unknown[] } | null;
    return { starts: trace?.starts.length ?? 0, stops: trace?.stops.length ?? 0 };
  }, { method, id: FILM });
  await trace('POST');
  return async () => {
    await expect.poll(async () => {
      const { starts, stops } = await trace('GET');
      return stops >= starts;
    }, { message: 'every playback the case started has stopped' }).toBe(true);
    await trace('DELETE');
    expect(await browser.evaluate(async ({ before, id }) => (await fetch('/__admin/download-watch/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before),
    })).status, { before, id: FILM })).toBe(200);
  };
}

/** A phone's primary pointer for the page while its flag is set: the player lays out its phone row.
 * `flip` changes the primary pointer on the running page, as a browser reports it (a change event). */
async function pointerOf(browser: Browser) {
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    const initial = sessionStorage.getItem('vela-e2e-touch');
    if (!initial) return;
    let coarse = initial === 'coarse';
    const lists: MediaQueryList[] = [];
    let listening = 0;
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => {
      const list = matchMedia(query);
      const asksCoarse = /\((any-)?pointer:\s*coarse\)/.test(query);
      if (!asksCoarse && !/\((any-)?pointer:\s*fine\)/.test(query)) return list;
      Object.defineProperty(list, 'matches', { get: () => asksCoarse === coarse });
      // Count who listens, so a case can tell a subscribed fact from one read again by chance.
      const add = list.addEventListener.bind(list);
      list.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean) => {
        if (type === 'change') listening += 1;
        add(type, listener, options);
      }) as typeof list.addEventListener;
      lists.push(list);
      return list;
    };
    (window as unknown as { velaE2ePointer(next: boolean): number }).velaE2ePointer = next => {
      coarse = next;
      sessionStorage.setItem('vela-e2e-touch', next ? 'coarse' : 'fine');
      for (const list of lists) list.dispatchEvent(new Event('change'));
      return listening;
    };
  });
  const viewport = page.viewportSize();
  return {
    page,
    async use(coarse: boolean) {
      await page.evaluate(coarse => coarse ? sessionStorage.setItem('vela-e2e-touch', 'coarse') : sessionStorage.removeItem('vela-e2e-touch'), coarse);
    },
    /** Change the primary pointer; answers how many change listeners the page has added for it. */
    flip(coarse: boolean) {
      return page.evaluate(next => (window as unknown as { velaE2ePointer(next: boolean): number }).velaE2ePointer(next), coarse);
    },
    async restore() {
      await page.evaluate(() => sessionStorage.removeItem('vela-e2e-touch'));
      if (viewport) await page.setViewportSize(viewport);
      await browser.reload();
    },
  };
}

/** The row's geometry as drawn: which row it is (the overflow row with More, or the full toolbar),
 * its first and last faces against the timeline's ends, and Play's disc against the viewport's bottom. */
function rowGeometry(browser: Browser) {
  return browser.evaluate(() => {
    const r = (value: number) => Math.round(value) + 0;
    const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
    const face = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.firstElementChild?.getBoundingClientRect();
    const toggle = box('player-toggle'), play = face('player-toggle'), scrub = box('player-scrub');
    if (!toggle || !play || !scrub) return null;
    // The row's last face: the rightmost of the buttons drawn under the timeline.
    const faces = [...document.querySelectorAll('[role="button"][data-testid^="player-"]')]
      .map(button => button.firstElementChild?.getBoundingClientRect())
      .filter((rect): rect is DOMRect => !!rect && rect.width > 0 && rect.top > scrub.bottom);
    const last = Math.max(...faces.map(rect => rect.right));
    return {
      full: !document.querySelector('[data-testid="player-phone-controls"]'),
      toggle: { width: r(toggle.width), height: r(toggle.height) },
      disc: { width: r(play.width), height: r(play.height) },
      ends: { start: r(play.left - scrub.left), end: r(scrub.right - last) },
      // Play's disc above the viewport's bottom edge (no bottom inset on web).
      row: r(innerHeight - play.bottom),
    };
  });
}

test('a phone\'s button row and full toolbar meet the timeline\'s ends with an ordinary Play target, and a mouse window keeps its row', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restoreWatch = await watchState(browser);
  const pointer = await pointerOf(browser);
  const toggle = screen.getByTestId('player-toggle');
  const phone = { full: false, toggle: { width: 44, height: 44 }, disc: { width: 40, height: 40 }, ends: { start: 0, end: 0 } };
  try {
    // Play's disc ends where it did: 6 pt above the edge on a short landscape phone, 18 in portrait.
    // A landscape phone wide enough for the full toolbar (an iPhone 12's 844 pt) meets the timeline's
    // ends the same way. A narrow window driven by a mouse is compact too, and keeps the 48 pt Play and its row.
    // The bar picks the full toolbar when its row is at least Play (44 pt on a phone, 52 with a mouse)
    // plus 52 pt per other control wide, and the controls depend on the browser (picture in picture,
    // fullscreen): 13 in Chromium, 12 where there is no picture in picture. So each width stays clear
    // of that line for 10 to 14 controls: a 568 pt landscape phone (an iPhone SE, a 536 pt row) and a
    // 560 pt window (528) are short of the 564 that 10 would take, and 844 (812) fits the 772 of 14.
    for (const [viewport, coarse, want] of [
      [{ width: 568, height: 320 }, true, { ...phone, row: 6 }],
      [{ width: 844, height: 390 }, true, { ...phone, full: true, row: 6 }],
      [{ width: 440, height: 956 }, true, { ...phone, row: 18 }],
      [{ width: 560, height: 480 }, false, { full: false, toggle: { width: 48, height: 48 }, disc: { width: 48, height: 48 }, ends: { start: 0, end: 6 }, row: 18 }],
    ] as const) {
      // Off the watch route first, so the reload leaves no playback running.
      await app.open('/vela/');
      await pointer.use(coarse);
      await pointer.page.setViewportSize(viewport);
      await browser.reload();
      await app.open('/vela/watch/' + FILM + '?positionSeconds=20');
      await waitForVideoPlayback(browser, screen);
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await expect.poll(() => rowGeometry(browser), { message: `${viewport.width}×${viewport.height}` }).toEqual(want);
    }
  } finally {
    await app.open('/vela/');
    await restoreWatch();
    await pointer.restore();
  }
});

test('the row follows a change of the primary pointer without a reload', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restoreWatch = await watchState(browser);
  const pointer = await pointerOf(browser);
  const toggle = screen.getByTestId('player-toggle');
  const phone = { full: false, toggle: { width: 44, height: 44 }, disc: { width: 40, height: 40 }, ends: { start: 0, end: 0 }, row: 18 };
  const mouse = { full: false, toggle: { width: 48, height: 48 }, disc: { width: 48, height: 48 }, ends: { start: 0, end: 6 }, row: 18 };
  try {
    await app.open('/vela/');
    await pointer.use(true);
    await pointer.page.setViewportSize({ width: 560, height: 480 });
    await browser.reload();
    await app.open('/vela/watch/' + FILM + '?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect.poll(() => rowGeometry(browser), { message: 'touch' }).toEqual(phone);
    // A mouse becomes the primary pointer (a keyboard cover attached): the row it had comes back.
    // The host follows the change itself (it listens), not only when something else redraws it.
    expect(await pointer.flip(false)).toBeGreaterThan(0);
    await expect.poll(() => rowGeometry(browser), { message: 'mouse' }).toEqual(mouse);
    await pointer.flip(true);
    await expect.poll(() => rowGeometry(browser), { message: 'touch again' }).toEqual(phone);
  } finally {
    await app.open('/vela/');
    await restoreWatch();
    await pointer.restore();
  }
});
