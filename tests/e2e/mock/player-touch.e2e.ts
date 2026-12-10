import { expect } from 'e2e';
import { describe, test, type Browser } from '@e2e-dev/web';
import { mutePageMedia, runningBrowserPage } from '../muted-browser';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

/** Whether the controls are drawn: a resting chrome keeps its place and fades out. */
function controlsShown(browser: Browser) {
  return browser.evaluate(() => {
    let node = document.querySelector('[data-testid="player-toggle"]');
    if (!node) return false;
    for (; node; node = node.parentElement) if (getComputedStyle(node).opacity === '0') return false;
    return true;
  });
}

/** A touch screen for the page while its flag is set, and taps that are real touches. Its primary
 * pointer is coarse (a phone or a tablet) or fine (a laptop with a touch screen, where the mouse
 * still clicks). The touches go through Chromium's own input, so Chromium only. */
async function touchScreen(browser: Browser, primary: 'coarse' | 'fine' = 'coarse') {
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    const primary = sessionStorage.getItem('vela-e2e-touch');
    if (primary !== 'coarse' && primary !== 'fine') return;
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => {
      const list = matchMedia(query);
      const coarse = /\(pointer:\s*coarse\)/.test(query);
      if (coarse || /\(pointer:\s*fine\)/.test(query)) Object.defineProperty(list, 'matches', { value: coarse === (primary === 'coarse') });
      if (/\(any-pointer:\s*coarse\)/.test(query) || (primary === 'fine' && /\(any-pointer:\s*fine\)/.test(query))) {
        Object.defineProperty(list, 'matches', { value: true });
      }
      return list;
    };
  });
  await page.evaluate(primary => sessionStorage.setItem('vela-e2e-touch', primary), primary);
  const input = await page.context().newCDPSession(page);
  await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const tap = async (x: number, y: number) => {
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  return {
    page,
    tap,
    /**
     * A tap as WebKit's touch emulation delivers it: the finger's own pointerdown, then a
     * compatibility click that names the mouse, with no mouse pointer events before it. Chromium
     * stands in: its touch click is held back, and a real mouse click follows without its pointer
     * events. Every event the page sees is the browser's own.
     */
    async webkitTap(x: number, y: number) {
      await page.evaluate(() => {
        const hold = (event: Event) => {
          const pointer = (event as PointerEvent).pointerType;
          if (event.type === 'click' ? pointer === 'touch' : pointer === 'mouse') {
            event.stopImmediatePropagation();
            event.preventDefault();
          }
        };
        const types = ['click', 'pointerdown', 'pointermove', 'pointerup', 'pointerover', 'pointerenter'];
        for (const type of types) window.addEventListener(type, hold, true);
        (window as unknown as { velaWebkitTapDone(): void }).velaWebkitTapDone = () => {
          for (const type of types) window.removeEventListener(type, hold, true);
        };
      });
      try {
        await tap(x, y);
        await page.mouse.click(x, y);
      } finally {
        await page.evaluate(() => (window as unknown as { velaWebkitTapDone(): void }).velaWebkitTapDone());
      }
    },
    async restore() {
      await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await input.detach();
      await page.evaluate(() => sessionStorage.removeItem('vela-e2e-touch'));
    },
  };
}

const FILM = 'title-1-1';

/** The film's watch state as the case found it; the answer puts it back. */
async function watchState(browser: Browser) {
  const before = await browser.evaluate(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  }, FILM);
  return async () => {
    expect(await browser.evaluate(async ({ before, id }) => (await fetch('/__admin/download-watch/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before),
    })).status, { before, id: FILM })).toBe(200);
  };
}

describe('Player touch release gate', () => {
  test('a tap on the picture of a playing film shows the resting controls and the next tap hides them', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Touches are sent through Chromium');
    const restore = await watchState(browser);
    const touch = await touchScreen(browser);
    try {
      await app.open('/vela/watch/' + FILM + '?positionSeconds=0');
      await waitForVideoPlayback(browser, screen);
      // The launch cover stands over the player until it has gone and would take the first tap.
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      // Left alone, the controls rest after a few seconds.
      await expect.poll(() => controlsShown(browser), { timeout: 15_000 }).toBe(false);
      const stage = await screen.getByTestId('player-stage-input').boundingBox();
      expect(stage).not.toBeNull();
      const tap = () => touch.tap(stage!.x + stage!.width / 2, stage!.y + stage!.height * 0.4);
      // Read once the finger has been off the screen a while: the controls stay up after the tap.
      const settled = () => new Promise(resolve => setTimeout(resolve, 600));
      await tap();
      await settled();
      expect(await controlsShown(browser)).toBe(true);
      await tap();
      await settled();
      expect(await controlsShown(browser)).toBe(false);
      await tap();
      await settled();
      expect(await controlsShown(browser)).toBe(true);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await touch.restore();
      await app.open('/vela/');
      await restore();
    }
  });

  test('double taps on the halves of the picture step ten seconds, further taps add to the run, and the controls stay as they were', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Touches are sent through Chromium');
    const restore = await watchState(browser);
    const touch = await touchScreen(browser);
    try {
      await app.open('/vela/watch/' + FILM + '?positionSeconds=60');
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      await expect.poll(() => controlsShown(browser), { timeout: 15_000 }).toBe(false);
      const stage = await screen.getByTestId('player-stage-input').boundingBox();
      expect(stage).not.toBeNull();
      const tap = (share: number) => touch.tap(stage!.x + stage!.width * share, stage!.y + stage!.height * 0.4);
      const badge = screen.getByTestId('player-tap-skip');
      /** The film settles this many seconds from where it was, give or take what played meanwhile. */
      const settlesAt = (from: number, seconds: number) => expect.poll(async () => {
        const video = await videoState(browser);
        return !video.seeking && video.position - from >= seconds - 1 && video.position - from < seconds + 8;
      }, { timeout: 10_000 }).toBe(true);

      // Right half, the controls resting: two taps step forward, a third adds ten more to the same badge.
      let from = (await videoState(browser)).position;
      await tap(0.75);
      await tap(0.75);
      await expect(badge).toHaveText('+10 sec');
      await tap(0.75);
      await expect(badge).toHaveText('+20 sec');
      await settlesAt(from, 20);
      await expect(badge).toBeHidden();
      expect(await controlsShown(browser)).toBe(false);

      // Left half: back ten.
      from = (await videoState(browser)).position;
      await tap(0.25);
      await tap(0.25);
      await expect(badge).toHaveText('−10 sec');
      await settlesAt(from, -10);
      await expect(badge).toBeHidden();
      expect(await controlsShown(browser)).toBe(false);

      // One tap on each half is two taps: the controls come up and rest again, and nothing steps.
      from = (await videoState(browser)).position;
      await tap(0.25);
      await tap(0.75);
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(await badge.isVisible()).toBe(false);
      expect(await controlsShown(browser)).toBe(false);
      await settlesAt(from, 0);

      // With the controls standing over a paused film, a double tap steps and they stay. The tap
      // that brings them up is on the other half, so it cannot pair with the taps that follow.
      await tap(0.25);
      await expect.poll(() => controlsShown(browser)).toBe(true);
      await screen.getByTestId('player-toggle').tap();
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Play');
      from = (await videoState(browser)).position;
      await tap(0.75);
      await tap(0.75);
      await expect(badge).toHaveText('+10 sec');
      await expect.poll(async () => Math.abs((await videoState(browser)).position - from - 10) < 1, { timeout: 10_000 }).toBe(true);
      expect(await controlsShown(browser)).toBe(true);
      await expect(badge).toBeHidden();

      // Two quick taps on a control are that control's: play and pause again, no step.
      const toggle = await screen.getByTestId('player-toggle').boundingBox();
      expect(toggle).not.toBeNull();
      from = (await videoState(browser)).position;
      await touch.tap(toggle!.x + toggle!.width / 2, toggle!.y + toggle!.height / 2);
      await touch.tap(toggle!.x + toggle!.width / 2, toggle!.y + toggle!.height / 2);
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(await badge.isVisible()).toBe(false);
      expect(Math.abs((await videoState(browser)).position - from)).toBeLessThan(2);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await touch.restore();
      await app.open('/vela/');
      await restore();
    }
  });
  test('on a touch screen beside a mouse, finger taps on a half step while mouse clicks still play, pause and go full screen', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Touches are sent through Chromium');
    const restore = await watchState(browser);
    const touch = await touchScreen(browser, 'fine');
    const page = touch.page;
    try {
      await app.open('/vela/watch/' + FILM + '?positionSeconds=60');
      expect(await page.evaluate(() => ({
        fine: matchMedia('(hover: hover) and (pointer: fine)').matches
          && matchMedia('(any-pointer: fine)').matches,
        touch: matchMedia('(any-pointer: coarse)').matches && navigator.maxTouchPoints > 0,
      }))).toEqual({ fine: true, touch: true });
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      const stage = await screen.getByTestId('player-stage-input').boundingBox();
      expect(stage).not.toBeNull();
      const x = stage!.x + stage!.width * 0.75;
      const y = stage!.y + stage!.height * 0.4;
      const badge = screen.getByTestId('player-tap-skip');
      const toggle = screen.getByTestId('player-toggle');

      // The badge expires after 800 ms. Observe it before input so a runner
      // scheduling delay between the gesture and the assertion can't miss it.
      const readBadges = await page.evaluateHandle(() => {
        const badges = new Set<string>();
        const observer = new MutationObserver(() => {
          const text = document.querySelector('[data-testid="player-tap-skip"]')?.textContent;
          if (text) badges.add(text);
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        return { badges, observer };
      });
      const from = (await videoState(browser)).position;
      try {
        await touch.tap(x, y);
        await touch.tap(x, y);
        await expect.poll(() => readBadges.evaluate(({ badges }) => [...badges])).toEqual(['+10 sec']);
      } finally {
        await readBadges.evaluate(({ observer }) => observer.disconnect());
        await readBadges.dispose();
      }
      await expect.poll(async () => {
        const video = await videoState(browser);
        return !video.seeking && video.position - from >= 9 && video.position - from < 18;
      }, { timeout: 10_000 }).toBe(true);
      await expect(badge).toBeHidden();

      // The mouse, right after, on the same spot: one click pauses, the next plays.
      await page.mouse.click(x, y);
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await new Promise(resolve => setTimeout(resolve, 600));
      await page.mouse.click(x, y);
      await expect(toggle).toHaveAttribute('aria-label', 'Pause');
      await new Promise(resolve => setTimeout(resolve, 600));

      // A double click goes full screen and leaves the film playing, with no step.
      const before = (await videoState(browser)).position;
      await page.mouse.dblclick(x, y);
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(await badge.isVisible()).toBe(false);
      expect((await videoState(browser)).position - before).toBeLessThan(4);
      await expect(toggle).toHaveAttribute('aria-label', 'Pause');
      await page.evaluate(() => document.exitFullscreen());
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await page.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : undefined);
      await touch.restore();
      await app.open('/vela/');
      await restore();
    }
  });

  test('taps whose click names the mouse after a finger pressed, as WebKit sends them, step ten seconds', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'The WebKit sequence is rebuilt from Chromium input here');
    const restore = await watchState(browser);
    const touch = await touchScreen(browser);
    try {
      await app.open('/vela/watch/' + FILM + '?positionSeconds=60');
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      const stage = await screen.getByTestId('player-stage-input').boundingBox();
      expect(stage).not.toBeNull();
      const badge = screen.getByTestId('player-tap-skip');
      const y = stage!.y + stage!.height * 0.4;

      let from = (await videoState(browser)).position;
      await touch.webkitTap(stage!.x + stage!.width * 0.75, y);
      await touch.webkitTap(stage!.x + stage!.width * 0.75, y);
      await expect(badge).toHaveText('+10 sec');
      await expect.poll(async () => {
        const video = await videoState(browser);
        return !video.seeking && video.position - from >= 9 && video.position - from < 18;
      }, { timeout: 10_000 }).toBe(true);
      await expect(badge).toBeHidden();

      from = (await videoState(browser)).position;
      await touch.webkitTap(stage!.x + stage!.width * 0.25, y);
      await touch.webkitTap(stage!.x + stage!.width * 0.25, y);
      await expect(badge).toHaveText('−10 sec');
      await expect.poll(async () => {
        const video = await videoState(browser);
        return !video.seeking && from - video.position >= 2 && from - video.position <= 11;
      }, { timeout: 10_000 }).toBe(true);
      await screen.getByRole('button', 'Close player').tap();
    } finally {
      await touch.restore();
      await app.open('/vela/');
      await restore();
    }
  });

  test('in WebKit with a touch screen, two taps on a half of the picture step ten seconds', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'WebKit\'s own touch input');
    const restore = await watchState(browser);
    const origin = new URL(await browser.url()).origin;
    // Touch is fixed when a context opens: this case opens its own, signed in afresh.
    const context = await runningBrowserPage(origin).context().browser()!.newContext({
      serviceWorkers: 'block',
      viewport: { width: 1024, height: 768 }, hasTouch: true, reducedMotion: 'reduce', locale: 'en-US',
    });
    try {
      await context.addInitScript(mutePageMedia);
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      await page.goto(origin + '/vela/');
      await page.getByRole('button', { name: 'Sign in with a username instead', exact: true }).click();
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill('demo');
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill('vela');
      await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
      await page.getByRole('link', { name: 'Home', exact: true }).waitFor({ timeout: 30_000 });
      await page.goto(origin + '/vela/watch/' + FILM + '?positionSeconds=60');
      const toggle = page.getByTestId('player-toggle');
      await toggle.waitFor({ timeout: 45_000 });
      // WebKit can leave a loaded video paused when playback starts after navigation.
      if (await toggle.getAttribute('aria-label') === 'Play') await toggle.press('Enter');
      await expect.poll(() => toggle.getAttribute('aria-label'), { timeout: 30_000 }).toBe('Pause');
      await expect.poll(() => page.getByTestId('vela-launch').isVisible()).toBe(false);
      const position = () => page.evaluate(() => {
        for (const element of document.querySelector('[data-testid="watch-stage"]')?.querySelectorAll('*') ?? []) {
          const video = element.shadowRoot?.querySelector('video');
          if (video) return video.seeking ? Number.NaN : video.currentTime;
        }
        return Number.NaN;
      });
      const stage = await page.getByTestId('player-stage-input').boundingBox();
      expect(stage).not.toBeNull();
      // The player chrome can be ready while WebKit is still seeking to the resume point.
      let from = Number.NaN;
      await expect.poll(async () => {
        from = await position();
        return Number.isFinite(from);
      }, { message: 'WebKit settles at a readable position before the double tap' }).toBe(true);
      await page.touchscreen.tap(stage!.x + stage!.width * 0.75, stage!.y + stage!.height * 0.4);
      await page.touchscreen.tap(stage!.x + stage!.width * 0.75, stage!.y + stage!.height * 0.4);
      await expect.poll(() => page.getByTestId('player-tap-skip').textContent()).toBe('+10 sec');
      await expect.poll(async () => {
        const at = await position();
        return at - from >= 9 && at - from < 18;
      }, { timeout: 10_000 }).toBe(true);
    } finally {
      await context.close();
      await app.open('/vela/');
      await restore();
    }
  });
});

for (const [name, width, height] of [['portrait', 390, 844], ['landscape', 844, 390]] as const) {
  test(`one tap opens Playback info in ${name}`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    test.skip(!await browser.evaluate(() => /Chrome/.test(navigator.userAgent)), 'Touches are sent through Chromium');
    const restore = await watchState(browser);
    const touch = await touchScreen(browser);
    try {
      await touch.page.setViewportSize({ width, height });
      await app.open('/vela/watch/' + FILM + '?positionSeconds=0');
      await waitForVideoPlayback(browser, screen);
      await expect(screen.getByTestId('vela-launch')).toBeHidden();
      const button = screen.getByTestId('player-info-button');
      const dialog = screen.getByRole('dialog', 'Playback info');
      await app.screenshot(name + '-controls');
      const focused = await touch.page.evaluateHandle(() => document.activeElement);
      const bounds = await button.boundingBox();
      expect(bounds).not.toBeNull();
      await touch.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      await expect(dialog).toBeVisible();
      expect(await focused.evaluate(el => document.activeElement === el)).toBe(true);
      await expect(screen.getByTestId('player-menu')).toBeHidden();
      await screen.getByRole('heading', 'Playback info').tap();
      await expect(dialog).toBeVisible();
      await app.screenshot(name + '-info');
      await screen.getByRole('button', 'Close playback info').tap();
      await expect(dialog).toBeHidden();
      await expect.poll(() => focused.evaluate(el => document.activeElement === el)).toBe(true);
      await focused.dispose();
      expect((await videoState(browser)).paused).toBe(false);
      await button.tap();
      await expect(dialog).toBeVisible();
      await touch.tap(8, 8);
      await expect(dialog).toBeHidden();
      expect((await videoState(browser)).paused).toBe(false);
    } finally {
      await touch.restore();
      await app.open('/vela/');
      await restore();
    }
  });
}
