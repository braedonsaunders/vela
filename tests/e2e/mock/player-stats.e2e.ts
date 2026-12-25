import { CAPTION_MOVE_MS } from '../../../packages/skin/src/widgets/player/caption-area';
import type { Snapshot } from '@vela/player-api';
import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { PLAYER_CHROME_IDLE_MS } from '../../../packages/skin/src/widgets/player/idle-visibility';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { tabTo, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';
import { imageSubtitleWindow } from '../../../mock-server/image-subtitles';

type Page = ReturnType<typeof runningBrowserPage>;
type Report = Partial<Snapshot>;

// What the Windows and Linux hosts report: the buffer and a drop count without a total. They never report a
// bitrate or a connection reading in a snapshot, so those rows must stay out.
const reading: Report = {
  // Early in the mock's three-minute title: no skip range or end within the resting clock's reach.
  state: 'playing', strategy: 'direct', position: 40,
  bufferAheadSeconds: 24.5, droppedFrames: 12,
};

/** A fake desktop host: it publishes `initial` for each plan identity it is given (unless `holdReports` is set,
 * like an engine still opening the new place), `publishPlayer` publishes more, and it keeps the caption insets
 * the chrome sends it. */
async function installHost(page: Page, initial: Report) {
  await page.addInitScript(value => {
    type Identity = Pick<Snapshot, 'sessionId' | 'sourceGeneration' | 'seekGeneration'>;
    const listeners = new Set<(event: { data: object }) => void>();
    const emit = (data: object) => { for (const listener of listeners) listener({ data }); };
    let mounted: { id: string; identity: Identity } | undefined;
    const state = window as unknown as { captionInsets?: { left?: number }; identities: string[]; holdReports?: boolean };
    state.identities = [];
    const publish = (report: Report) => {
      if (mounted) emit({ kind: 'event', event: 'snapshot', id: mounted.id, value: { ...mounted.identity, videoPresented: true, ...value, ...report } });
    };
    Object.assign(window, {
      publishPlayer: publish,
      __VELA_NATIVE_PLAYER__: {
        version: 1,
        addEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.delete(listener),
        postMessage(message: { kind: string; id: string; requestId?: string; insets?: { left?: number }; props?: { plan?: Identity; captionInsets?: { left?: number } } }) {
          if (message.kind === 'capabilities') queueMicrotask(() => emit({ kind: 'capabilities', requestId: message.requestId, error: true }));
          if (message.kind === 'caption-insets') state.captionInsets = message.insets;
          if (message.props?.captionInsets) state.captionInsets = message.props.captionInsets;
          const plan = message.props?.plan;
          if (!plan || (message.kind !== 'mount' && message.kind !== 'update')) return;
          const { sessionId, sourceGeneration, seekGeneration } = plan;
          if (mounted?.id === message.id && mounted.identity.sessionId === sessionId &&
              mounted.identity.sourceGeneration === sourceGeneration && mounted.identity.seekGeneration === seekGeneration) return;
          mounted = { id: message.id, identity: { sessionId, sourceGeneration, seekGeneration } };
          state.identities.push(`${sessionId}:${sourceGeneration}:${seekGeneration}`);
          if (!state.holdReports) queueMicrotask(() => publish({}));
        },
      },
    });
  }, initial);
}

/** A ten-foot web host whose own focus moves by arrows (a web TV): what a TV's web app tells the client. */
const tenFootHost = () => Object.assign(window, { __VELA_WEB_APP_HOST__: {
  name: 'Test TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
  externalAuthPopup: false, nativeVideoCodecs: [], exit() {},
} });

async function setup(app: App, browser: Browser, screen: Screen, id: string, size = { width: 1440, height: 900 }, host = true, tenFoot = false) {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const watch = `/__admin/download-watch/${id}`;
  const saved = await page.evaluate(async path => (await fetch(path)).json(), watch);
  await page.setViewportSize(size);
  if (tenFoot) await page.addInitScript(tenFootHost);
  if (host) await installHost(page, reading);
  if (host || tenFoot) await page.reload();
  if (tenFoot) {
    // A web app host is not served by the server: it connects and signs in like a TV app.
    await screen.getByTestId('connect-address-open').tap();
    await screen.getByRole('textbox', 'Server address').fill(new URL(page.url()).origin);
    await screen.getByTestId('connect-continue').tap();
    await screen.getByRole('button', 'Sign in with a username instead').tap();
    await screen.getByRole('textbox', 'Username').fill('demo');
    await screen.getByRole('textbox', 'Password').fill('vela');
    await screen.getByRole('button', 'Sign in').press('Enter');
    await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });
  }
  await page.clock.install();
  const restore = async () => {
    await app.open('/vela/');
    expect(await page.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watch, saved })).toBe(200);
  };
  try {
    await app.open(`/vela/watch/${id}?positionSeconds=0`);
    await waitForLaunchDismissal(screen);
    await page.getByTestId('player-title').waitFor();
  } catch (error) {
    await restore();
    throw error;
  }
  return { page, restore };
}

const identities = (page: Page) => page.evaluate(() => (window as unknown as { identities: string[] }).identities);
const holdReports = (page: Page, hold: boolean) => page.evaluate(value => { (window as unknown as { holdReports?: boolean }).holdReports = value; }, hold);
const publish = (page: Page, report: Report) =>
  page.evaluate(value => (window as unknown as { publishPlayer(value: Report): void }).publishPlayer(value), report);
const rows = (page: Page) => page.getByTestId('player-stats').locator('[data-testid^="player-stats-"]:not([data-testid="player-stats-close"])')
  .evaluateAll(cells => cells.map(cell => [cell.getAttribute('data-testid')!.slice('player-stats-'.length), cell.lastElementChild?.textContent]));
const hiddenZones = (page: Page) => page.locator('[data-player-focus-zone][inert]').count();
const chromeUp = async (page: Page) => {
  // Two points inside the stage as it is now (700, 450 at 1440x900), so a narrow viewport still wakes the chrome.
  const stage = (await page.getByTestId('watch-stage').boundingBox())!;
  const x = stage.x + stage.width * 700 / 1440, y = stage.y + stage.height * 450 / 900;
  await page.mouse.move(x, y);
  await page.mouse.move(x + 10, y + 10);
  await expect.poll(() => hiddenZones(page)).toBe(0);
};

/** Watches the pinned card and an authored cue on every frame until the card has been up for `after` ms (or
 * `limit` passes): the worst overlap seen, the overlap read at the moment the card is revealed, before the
 * browser paints it, and the last frame read. With `width`, frames before the window reaches it do not count. */
const watchCardOverCue = (page: Page, limit: number, width?: number, after = CAPTION_MOVE_MS + 300) => page.evaluate(async ({ limit, width, after }) => {
  const surface = () => {
    for (const element of document.querySelectorAll('[data-testid="watch-stage"] *')) {
      const found = element.shadowRoot?.querySelector<HTMLCanvasElement>('canvas[data-vela-subtitle]');
      if (found) return found;
    }
    return document.querySelector<HTMLCanvasElement>('canvas[data-vela-subtitle]');
  };
  // The cue's ink, and how much of it the card covers, with both read at the same moment.
  const ink = () => {
    const card = document.querySelector('[data-testid="player-stats"]')?.getBoundingClientRect();
    const canvas = surface();
    if (!card || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0, covered = 0;
    for (let y = 0; y < canvas.height; y++) {
      const top = rect.top + y * rect.height / canvas.height;
      for (let x = 0; x < canvas.width; x++) {
        if (!pixels[(y * canvas.width + x) * 4 + 3]) continue;
        painted++;
        const left = rect.left + x * rect.width / canvas.width;
        if (top >= card.top && top < card.bottom && left >= card.left && left < card.right) covered++;
      }
    }
    return { painted, covered };
  };
  // Read the moment the card is revealed, before the browser paints that change.
  let reveal = null as { painted: number; covered: number } | null;
  const counting = () => width === undefined || window.innerWidth === width;
  const observer = new MutationObserver(() => { if (counting()) reveal ??= ink(); });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-testid'] });
  const start = performance.now();
  let seen: number | undefined, frames = 0, worst = 0;
  let last = null as { painted: number; covered: number } | null;
  try {
    while (performance.now() - start < limit && (seen === undefined || performance.now() - seen < after)) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (!counting()) continue;
      const now = ink();
      last = now;
      if (!now) continue;
      seen ??= performance.now();
      frames++;
      worst = Math.max(worst, now.covered);
    }
  } finally {
    observer.disconnect();
  }
  return { reveal, frames, worst, last };
}, { limit, width, after });

async function pin(page: Page, screen: Screen) {
  await chromeUp(page);
  await page.getByTestId('player-info-button').click();
  await expect(screen.getByTestId('player-info-pin')).toHaveText('Pin performance stats');
  await page.getByTestId('player-info-pin').click();
  await expect(screen.getByTestId('player-info')).toBeHidden();
  await expect(screen.getByTestId('player-stats')).toBeVisible();
}

const expected = [['buffer', '24.5 sec'], ['dropped', '12']];

test('pinned stats stay through auto-hide and redraw alone while the chrome rests', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1');
  try {
    await pin(page, screen);
    // Missing readings are left out: the desktop bridge has no bitrate.
    await expect.poll(() => rows(page)).toEqual(expected);
    expect(await page.getByTestId('player-stats-bitrate').count()).toBe(0);
    expect(await page.getByTestId('player-stats-throughput').count()).toBe(0);
    const raised = (await page.getByTestId('player-stats').boundingBox())!.y;
    // Start a fresh clock interval with the bars up. Keep wall time spent on
    // screenshots and input out of the ten-second resting redraw interval.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await publish(page, reading);
    await page.mouse.move(700, 600);
    await page.clock.runFor(PLAYER_CHROME_IDLE_MS + 1000);
    await expect.poll(() => hiddenZones(page)).toBe(2);
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    // It keeps its place, so a pointer that wakes the controls on its way to the close button still finds it.
    expect((await page.getByTestId('player-stats').boundingBox())!.y).toBe(raised);
    await app.screenshot('desktop-resting');

    // Four reports a second for four seconds: the card follows each second, the resting chrome's clock does not.
    const watch = await page.getByTestId('player-chrome').evaluateHandle(chrome => {
      const remaining = () => Array.from(chrome.querySelectorAll('div'))
        .find(node => !node.childElementCount && /^-\d+:\d\d$/.test(node.textContent ?? ''))?.textContent;
      const dropped = () => chrome.querySelector('[data-testid="player-stats-dropped"]')?.lastElementChild?.textContent;
      const seen = { remaining: new Set([remaining()]), dropped: new Set([dropped()]) };
      const observer = new MutationObserver(() => { seen.remaining.add(remaining()); seen.dropped.add(dropped()); });
      observer.observe(chrome, { subtree: true, childList: true, characterData: true });
      return () => { observer.disconnect(); return { remaining: seen.remaining.size, dropped: seen.dropped.size }; };
    });
    for (let tick = 1; tick <= 16; tick++) {
      await publish(page, { position: 40 + tick / 4, droppedFrames: 12 + tick });
      await page.clock.runFor(250);
    }
    const seen = await watch.evaluate(read => read());
    await watch.dispose();
    await page.clock.resume();
    expect(seen.remaining).toBe(1);
    expect(seen.dropped).toBeGreaterThanOrEqual(4);
    await expect.poll(() => rows(page)).toEqual([['buffer', '24.5 sec'], ['dropped', '28']]);

    // Its close button works while the controls rest; Escape unpins without leaving full screen or the player.
    await page.getByTestId('player-stats-close').click();
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    await pin(page, screen);
    const fullscreen = await page.evaluate(() => !!document.fullscreenElement);
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(fullscreen);
    await expect(screen.getByTestId('player-title')).toBeVisible();

    // Info stands in for the card: it is hidden while Info is open, and its row unpins.
    await pin(page, screen);
    await page.getByTestId('player-info-button').click();
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    await expect(screen.getByTestId('player-info-pin')).toHaveText('Unpin performance stats');
    await page.getByTestId('player-info-pin').click();
    await expect(screen.getByTestId('player-info-pin')).toHaveText('Pin performance stats');
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-info')).toBeHidden();
    await expect(screen.getByTestId('player-stats')).toBeHidden();
  } finally {
    await restore();
  }
});

test('pinned stats fit a 400 px portrait phone and keep captions clear', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 400, height: 844 });
  try {
    await pin(page, screen);
    await expect.poll(() => rows(page)).toEqual(expected);
    const fits = () => page.getByTestId('player-stats').evaluate(card => {
      const bounds = card.getBoundingClientRect();
      const facts = document.querySelector('[data-testid="player-bar-facts"]') ?? document.querySelector('[data-testid="player-title"]');
      const clipped = Array.from(card.querySelectorAll('div')).some(node => !node.childElementCount && node.scrollWidth > node.clientWidth + 0.5);
      return { inside: bounds.left >= 0 && bounds.right <= window.innerWidth, clearsTop: bounds.top >= facts!.getBoundingClientRect().bottom, clipped };
    });
    await expect.poll(fits).toEqual({ inside: true, clearsTop: true, clipped: false });
    await app.screenshot('portrait-controls');
    // The longest readings still fit without cutting a digit (an engine that reports more, as web and Android do).
    await publish(page, { position: 41, throughputBps: 987_600_000, bufferAheadSeconds: 123.4, droppedFrames: 1_234, totalFrames: 172_800 });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual([['throughput', '987.6 Mbps'], ['buffer', '123.4 sec'], ['dropped', '1,234 of 172,800']]);
    await expect.poll(fits).toEqual({ inside: true, clearsTop: true, clipped: false });
    await app.screenshot('portrait-long-readings');
    // One or two readings make a narrow card, not a panel across the phone.
    const width = async () => (await page.getByTestId('player-stats').boundingBox())!.width;
    await publish(page, { position: 42, bufferAheadSeconds: 123.4, throughputBps: null, droppedFrames: null, totalFrames: null });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual([['buffer', '123.4 sec']]);
    expect(await width()).toBeLessThan(240);
    await app.screenshot('portrait-one-reading');
    await publish(page, { position: 43, bufferAheadSeconds: 123.4, throughputBps: null, droppedFrames: 3 });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual([['buffer', '123.4 sec'], ['dropped', '3']]);
    expect(await width()).toBeLessThan(260);
    await app.screenshot('portrait-two-readings');
    await page.mouse.move(200, 500);
    await page.clock.runFor(PLAYER_CHROME_IDLE_MS + 1000);
    await expect.poll(() => hiddenZones(page)).toBe(2);
    await app.screenshot('portrait-resting');
  } finally {
    await restore();
  }
});

test('in phone landscape the card sits over the picture and captions have a column beside it', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 844, height: 390 });
  try {
    await pin(page, screen);
    // Plain text: its renderer reflows into a column. Authored bitmap or styled cues do not.
    await publish(page, { subtitleTrackId: 'dialogue', subtitleTracks: [{ id: 'dialogue', label: 'English', codec: 'subrip' }] });
    await expect.poll(() => rows(page)).toEqual(expected);
    await expect.poll(async () => {
      const card = (await page.getByTestId('player-stats').boundingBox())!;
      const insets = await page.evaluate(() => (window as unknown as { captionInsets?: { left?: number } }).captionInsets);
      return (insets?.left ?? 0) >= card.x + card.width;
    }).toBe(true);
    await app.screenshot('landscape-controls');
  } finally {
    await restore();
  }
});

test('pinned stats survive the next episode and a fresh watch starts unpinned', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'episode-1-3');
  try {
    await pin(page, screen);
    await expect.poll(() => rows(page)).toEqual(expected);
    const title = await page.getByTestId('player-title').textContent();
    await publish(page, { droppedFrames: 99 });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual([['buffer', '24.5 sec'], ['dropped', '99']]);
    await chromeUp(page);
    // The engine has not reported for the next episode yet: the card stays, and the last episode's figures go
    // as the episode changes, with no tick of the card's clock in between.
    await holdReports(page, true);
    await page.getByTestId('player-next-episode').click();
    await expect.poll(() => page.getByTestId('player-title').textContent(), { timeout: 45_000 }).not.toBe(title);
    await expect.poll(async () => (await identities(page)).length).toBe(2);
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    expect(await rows(page)).toEqual([]);
    // The new episode's own readings, never the last episode's.
    await publish(page, {});
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual(expected);

    await app.open('/vela/');
    await app.open('/vela/watch/episode-1-3?positionSeconds=0');
    await page.getByTestId('player-title').waitFor();
    await expect.poll(() => page.evaluate(() => (window as unknown as { identities: string[] }).identities.length)).toBeGreaterThan(0);
    expect(await page.getByTestId('player-stats').count()).toBe(0);
  } finally {
    await restore();
  }
});

test('on a phone the card moves below a score alert instead of covering it', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 400, height: 844 });
  const box = async (id: string) => (await page.getByTestId(id).first().boundingBox())!;
  try {
    await pin(page, screen);
    await expect.poll(() => rows(page)).toEqual(expected);
    const alone = (await box('player-stats')).y;
    const alert = page.getByTestId('live-alert');
    await expect.poll(async () => {
      if (await alert.getByText('Close game', { exact: true }).first().isVisible()) return true;
      const response = await page.request.post(new URL('/__admin/sports', page.url()).href,
        { data: { alert: { kind: 'close', eventId: 'sports:sports:nfl-nyg-phi' } } });
      expect(response.status()).toBe(200);
      return false;
    }, { interval: 1_000, timeout: 45_000 }).toBe(true);
    await expect.poll(async () => {
      const toasts = await box('live-alerts');
      return (await box('player-stats')).y >= toasts.y + toasts.height;
    }).toBe(true);
    await alert.getByTestId('live-alert-watch').click({ trial: true });
    await app.screenshot('phone-card-below-alert');
    await alert.getByTestId('live-alert-dismiss').click();
    await expect.poll(async () => (await box('player-stats')).y).toBe(alone);
  } finally {
    await restore();
  }
});

test('a version switch keeps the pin and drops the old source\'s readings at once', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1');
  try {
    await pin(page, screen);
    // Moving positions, so the player's stall watchdog never restarts the session under the test.
    await publish(page, { position: 41, droppedFrames: 99 });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual([['buffer', '24.5 sec'], ['dropped', '99']]);

    // Another version: the card is hidden while the menu is open; when it shows again, before any tick of its
    // clock and before the engine reports for the new source, the old source's figures are gone.
    await holdReports(page, true);
    const before = (await identities(page)).length;
    await chromeUp(page);
    await screen.getByTestId('player-quality-button').tap();
    const requested = screen.getByRole('radio', /1080p WEB-DL/);
    await requested.tap();
    await expect(requested).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await identities(page)).length).toBeGreaterThan(before);
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    expect(await rows(page)).toEqual([]);
    await publish(page, { position: 52 });
    await page.clock.runFor(1000);
    await expect.poll(() => rows(page)).toEqual(expected);
    const notice = page.getByTestId('player-version-notice');
    if (await notice.isVisible()) {
      const card = (await page.getByTestId('player-stats').boundingBox())!;
      const shown = (await notice.boundingBox())!;
      expect(card.x + card.width <= shown.x || shown.x + shown.width <= card.x || card.y >= shown.y + shown.height).toBe(true);
    }
  } finally {
    await restore();
  }
});

test('in the web player on a 400 px phone a direct file shows its buffer and frames, nothing cut', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 400, height: 844 }, false);
  try {
    await page.clock.runFor(4000);
    await pin(page, screen);
    // A plain direct file: no rendition or quality bitrate and no connection estimate, so buffer and frames.
    await expect.poll(async () => (await rows(page)).map(([key]) => key)).toEqual(['buffer', 'dropped']);
    const clipped = await page.getByTestId('player-stats').evaluate(card =>
      Array.from(card.querySelectorAll('div')).some(node => !node.childElementCount && node.scrollWidth > node.clientWidth + 0.5));
    expect(clipped).toBe(false);
    await app.screenshot('web-player-readings');
  } finally {
    await restore();
  }
});

test('in app-run full screen Escape closes a menu, then unpins, then leaves full screen', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1');
  try {
    await page.evaluate(() => {
      let active = false;
      window.__VELA_WINDOW_FULLSCREEN__ = {
        getActive: () => active,
        toggle() {
          active = !active;
          window.dispatchEvent(new Event('vela:fullscreen'));
        },
      };
    });
    const fullscreen = () => page.evaluate(() => window.__VELA_WINDOW_FULLSCREEN__!.getActive());
    await chromeUp(page);
    await page.getByTestId('player-fullscreen').click();
    await expect.poll(fullscreen).toBe(true);
    await pin(page, screen);
    await chromeUp(page);
    await screen.getByTestId('player-quality-button').tap();
    await expect(screen.getByRole('radio', /1080p WEB-DL/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen.getByRole('radio', /1080p WEB-DL/)).toBeHidden();
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    expect(await fullscreen()).toBe(true);
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    expect(await fullscreen()).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(fullscreen).toBe(false);
    await expect(screen.getByTestId('player-title')).toBeVisible();
  } finally {
    await restore();
  }
});

test('on a ten-foot web host the X is a stop only with the controls up, and closing hands focus to a visible control', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 1920, height: 1080 }, true, true);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
  try {
    await pin(page, screen);
    // Controls up: the first press enters the controls, then the X is a button that takes focus, and closing
    // from it lands on the bar's Close.
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe('player-toggle');
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe('player-stats-close');
    await app.screenshot('ten-foot-focused');
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('player-toggle');
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe('player-stats-close');
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    await expect.poll(focused).toBe('player-close');

    // Controls at rest: the card shows its figures and nothing to land on; Escape unpins and moves no focus
    // onto a hidden control.
    await pin(page, screen);
    await page.mouse.move(900, 600);
    await page.clock.runFor(PLAYER_CHROME_IDLE_MS + 1000);
    await expect.poll(() => hiddenZones(page)).toBe(2);
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    expect(await page.getByTestId('player-stats-close').count()).toBe(0);
    await app.screenshot('ten-foot-resting');
    const resting = await focused();
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    expect(await focused()).toBe(resting);
  } finally {
    await restore();
  }
});

test('on a landscape phone the paused cast leaves no room: the card steps aside without taking Escape, and returns', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 844, height: 390 });
  const pause = async (paused: boolean, position: number) => {
    await chromeUp(page);
    await page.keyboard.press('k');
    await publish(page, { state: paused ? 'paused' : 'playing', position });
  };
  try {
    await pin(page, screen);
    await expect.poll(() => rows(page)).toEqual(expected);
    // Paused, the cast strip stands where the card's foot would be: the card, still pinned, steps aside.
    await pause(true, 41);
    await expect(screen.getByTestId('player-paused-cast')).toBeVisible();
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    const cast = page.getByTestId('player-paused-cast');
    const bounds = await cast.boundingBox();
    await expect.poll(() => page.getByTestId('player-stats-close').count()).toBe(0);
    // Put a button directly behind the hidden heading to check real hit testing.
    const point = await page.getByTestId('player-stats-buffer').evaluate(cell => {
      const card = cell.closest<HTMLElement>('[aria-hidden="true"]')!;
      const button = document.createElement('button');
      button.style.cssText = card.style.cssText;
      Object.assign(button.style, { opacity: '1', width: '48px', height: '48px', pointerEvents: 'auto' });
      button.onclick = () => button.remove();
      button.id = 'behind-stats';
      card.before(button);
      const rect = card.getBoundingClientRect();
      return { x: rect.left + 32, y: rect.top + 24, opacity: getComputedStyle(card).opacity };
    });
    expect(point.opacity).toBe('0');
    await page.mouse.click(point.x, point.y);
    expect(await page.locator('#behind-stats').count()).toBe(0);
    await app.screenshot('phone-landscape-paused-cast');
    // Stepped aside, its Back step goes with it: Escape is not spent on unpinning a card nobody can see.
    await page.keyboard.press('Escape');
    await publish(page, { state: 'paused', position: 41, bufferAheadSeconds: null, droppedFrames: null });
    await page.clock.runFor(3000);
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    await expect.poll(() => rows(page)).toEqual([]);
    await expect(screen.getByTestId('player-stats-close')).toBeVisible();
    expect(await cast.boundingBox()).toEqual(bounds);
    await app.screenshot('phone-landscape-title-only');
    await publish(page, { state: 'paused', position: 41 });
    await page.clock.runFor(1000);
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    // Playing again, the strip goes and the card, still pinned, returns to its place.
    await pause(false, 42);
    await expect(screen.getByTestId('player-paused-cast')).toBeHidden();
    await expect(screen.getByTestId('player-stats')).toBeVisible();
  } finally {
    await restore();
  }
});

test('Escape cancels a live dial before unpinning stats', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1');
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await pin(page, screen);
    const channel = page.url();
    const dial = page.locator('[aria-label="Channels"] [role="button"]');
    // One press tunes at once; a second right after it dials instead (#228).
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.url()).not.toBe(channel);
    const tuned = page.url();
    await page.keyboard.press('ArrowDown');
    await dial.waitFor({ timeout: 45_000 });
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    await page.clock.runFor(1500);
    expect(await dial.count()).toBe(0);
    expect(page.url()).toBe(tuned);
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-stats')).toBeHidden();
  } finally {
    await restore();
  }
});

test('on a live web TV another Up on the X stays there without dialling', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 1920, height: 1080 }, true, true);
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await pin(page, screen);
    const channel = page.url();
    await page.keyboard.press('ArrowUp');
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(screen.getByTestId('player-stats-close')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.clock.runFor(1500);
    expect(page.url()).toBe(channel);
    await expect(screen.getByTestId('player-stats-close')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    // Up on the top bar must not jump down to the X.
    await tabTo(page, page.getByTestId('player-close'));
    await page.keyboard.press('ArrowUp');
    await page.clock.runFor(300);
    await expect(screen.getByTestId('player-close')).toBeFocused();
    await expect(screen.getByTestId('player-stats')).toBeVisible();
  } finally {
    await restore();
  }
});

test('phone More opens multiview on the first press with stats pinned', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'title-1-1', { width: 400, height: 844 });
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await page.getByTestId('player-title').waitFor();
    await pin(page, screen);
    await page.getByTestId('player-more-button').click();
    await page.getByTestId('player-multiview').click();
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/\/multiview$/);
  } finally {
    await restore();
  }
});

test('a wide card steps aside for Skip in a short frame and returns after the range', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'episode-1-3', { width: 320, height: 390 });
  try {
    await pin(page, screen);
    await publish(page, { position: 41, throughputBps: 987_600_000, droppedFrames: 1_234, totalFrames: 172_800 });
    await page.clock.runFor(1000);
    await expect(screen.getByTestId('player-skip')).toBeVisible();
    const card = (await page.getByTestId('player-stats').boundingBox())!;
    const skip = (await page.getByTestId('player-skip').boundingBox())!;
    expect(card.x + card.width).toBeGreaterThan(skip.x);
    // A preview raises Skip without changing the size of the button.
    await app.screenshot('before-skip');
    await expect(screen.getByTestId('player-stats')).toBeVisible();
    // Start in the short layout and wait for the track to receive pointer events before pressing.
    await page.getByTestId('player-scrub').hover();
    await page.mouse.down();
    try {
      await expect(screen.getByTestId('player-scrub-bubble')).toBeVisible();
      await expect(screen.getByTestId('player-skip')).toBeVisible();
      await expect(screen.getByTestId('player-stats')).toBeHidden();
      await app.screenshot('raised-skip');
    } finally {
      await page.mouse.up();
    }
    await page.setViewportSize({ width: 320, height: 340 });
    await expect(screen.getByTestId('player-stats')).toBeHidden();
    await expect(screen.getByTestId('player-skip')).toBeVisible();
    await publish(page, { position: 55 });
    await expect(screen.getByTestId('player-skip')).toBeHidden();
    await expect(screen.getByTestId('player-stats')).toBeVisible();
  } finally {
    await restore();
  }
});

test('stats yield to raised Skip above a bottom ticker', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, 'episode-1-3', { width: 320, height: 416 });
  const bootstrap = '**/vela/v0/bootstrap*';
  try {
    // Offer the bottom ticker on an episode with a recap marker.
    await page.route(bootstrap, async route => {
      const response = await route.fetch();
      const json = await response.json();
      const ticker = json.surfaces.find((item: { id: string }) => item.id === 'sports.ticker');
      ticker.when = { kind: 'title' };
      ticker.setting.enabled = true;
      await route.fulfill({ response, json });
    });
    await page.reload();
    await waitForLaunchDismissal(screen);
    await pin(page, screen);
    await publish(page, { position: 41, throughputBps: 987_600_000, droppedFrames: 1_234, totalFrames: 172_800 });
    await page.clock.runFor(1000);
    const band = page.getByTestId('player-overlay-bottom');
    await expect.poll(async () => (await band.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    const skip = page.getByTestId('player-skip');
    await skip.waitFor();
    const rest = (await skip.boundingBox())!;
    const card = (await page.getByTestId('player-stats').boundingBox())!;
    expect(card.x + card.width).toBeGreaterThan(rest.x);
    expect(card.y + card.height).toBeLessThan(rest.y);
    const track = page.getByTestId('player-scrub');
    await track.hover();
    await page.mouse.down();
    try {
      await page.getByTestId('player-scrub-bubble').waitFor();
      await expect.poll(async () => (await skip.boundingBox())!.y).toBeLessThan(rest.y);
      const raised = (await skip.boundingBox())!;
      expect(raised.y).toBeLessThan(card.y + card.height);
      expect(raised.x).toBeLessThan(card.x + card.width);
      await expect(screen.getByTestId('player-stats')).toBeHidden();
      await app.screenshot('raised-skip-over-ticker');
    } finally {
      await page.mouse.up();
    }
  } finally {
    await page.unroute(bootstrap);
    await restore();
  }
});

for (const { width, height } of [{ width: 844, height: 390 }, { width: 1440, height: 900 }]) {
  test(`dialogue clears pinned stats and the scrubber at ${width}x${height}`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const origin = new URL(await browser.url()).origin;
    const page = runningBrowserPage(origin);
    const sidecar = origin + '/__admin/sidecar';
    const watch = origin + '/__admin/download-watch/title-1-1';
    const savedSidecar = await (await fetch(sidecar)).json();
    const savedWatch = await (await fetch(watch)).json();
    const write = async (url: string, value: unknown, method = 'POST') => {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
      expect(response.status).toBe(200);
    };
    try {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const dialogue = width === 844 ? 'The last light over the mountain will guide us home before the storm.' : 'The last light will guide us home.';
      await page.route('**/subtitles.vtt*', route => route.fulfill({
        contentType: 'text/vtt', body: `WEBVTT\n\n00:00:00.000 --> 00:03:00.000\n${dialogue}\n`,
      }));
      await write(sidecar, { enabled: true, selected: true, pathId: 'direct', windowed: false });
      await app.open('/vela/watch/title-1-1?positionSeconds=20');
      await waitForVideoPlayback(browser, screen);
      await pin(page, screen);
      const canvas = page.locator('canvas[data-vela-subtitle]');
      await canvas.waitFor();
      await page.mouse.move(400, 220);
      await page.waitForTimeout(CAPTION_MOVE_MS + 200);
      await expect.poll(() => hiddenZones(page)).toBe(0);
      await app.screenshot(`dialogue-${width}`);
      const card = (await page.getByTestId('player-stats').boundingBox())!;
      const scrub = (await page.getByTestId('player-scrub').boundingBox())!;
      // Inspect the actual ink, including outlines, in viewport coordinates.
      const cue = await canvas.evaluate((surface: HTMLCanvasElement, { card, scrub }) => {
        const rect = surface.getBoundingClientRect();
        const { width, height } = surface;
        const pixels = surface.getContext('2d')!.getImageData(0, 0, width, height).data;
        let lines = 0, last = -2, covered = 0, firstX = Infinity, lastX = -Infinity;
        for (let y = 0; y < height; y++) {
          const top = rect.top + y * rect.height / height;
          for (let x = 0; x < width; x++) {
            if (!pixels[(y * width + x) * 4 + 3]) continue;
            if (last < y - 1) lines++;
            last = y;
            const left = rect.left + x * rect.width / width;
            firstX = Math.min(firstX, left);
            lastX = Math.max(lastX, left);
            if (top >= scrub.y || (top >= card.y && top < card.y + card.height &&
              left >= card.x && left < card.x + card.width)) covered++;
          }
        }
        return { lines, covered, center: (firstX + lastX) / 2 };
      }, { card, scrub });
      expect(cue.covered).toBe(0);
      if (width === 844) expect(cue.lines).toBe(2);
      else {
        expect(cue.lines).toBeGreaterThan(0);
        expect(Math.abs(cue.center - width / 2)).toBeLessThan(6);
      }
    } finally {
      await app.open('/vela/');
      await page.unroute('**/subtitles.vtt*');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await write(sidecar, savedSidecar);
      await write(watch, savedWatch, 'PUT');
    }
  });
}

test('an upper-left bitmap caption stays visible and clears pinned stats at 844x390', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const faults = origin + '/__admin/faults';
  const watch = origin + '/__admin/download-watch/title-1-1';
  const { imageSubtitleWindows } = await (await fetch(faults)).json();
  const savedWatch = await (await fetch(watch)).json();
  const write = async (url: string, value: unknown, method = 'POST') => {
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    expect(response.status).toBe(200);
  };
  const cue = (url: URL) => url.pathname.endsWith('/subtitles/7.pgs') && url.searchParams.get('window') === '0';
  // Authored in the upper left of the 1920x1080 canvas, where the stats card sits at this size.
  const body = Buffer.from(imageSubtitleWindow(true, { x: 24, y: 360 }));
  // Every painted pixel of the real cue in viewport coordinates, and how many fall inside the card.
  const ink = async () => {
    const card = await page.getByTestId('player-stats').isVisible() ? await page.getByTestId('player-stats').boundingBox() : null;
    return page.locator('canvas[data-vela-subtitle]').evaluate((surface: HTMLCanvasElement, card) => {
      const rect = surface.getBoundingClientRect();
      const { width, height } = surface;
      const pixels = surface.getContext('2d')!.getImageData(0, 0, width, height).data;
      let painted = 0, covered = 0;
      for (let y = 0; y < height; y++) {
        const top = rect.top + y * rect.height / height;
        for (let x = 0; x < width; x++) {
          if (!pixels[(y * width + x) * 4 + 3]) continue;
          painted++;
          const left = rect.left + x * rect.width / width;
          if (card && top >= card.y && top < card.y + card.height && left >= card.x && left < card.x + card.width) covered++;
        }
      }
      return { painted, covered, card: !!card };
    }, card);
  };
  try {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.route(cue, route => route.fulfill({ contentType: 'application/octet-stream', body }));
    await write(faults, { imageSubtitleWindows: true });
    await app.open('/vela/watch/title-1-1?positionSeconds=29');
    await waitForVideoPlayback(browser, screen);
    await page.locator('canvas[data-vela-subtitle]').waitFor();
    await expect.poll(async () => (await ink()).painted).toBeGreaterThan(0);
    const before = (await ink()).painted;
    await pin(page, screen);
    await chromeUp(page);
    await expect.poll(async () => {
      const now = await ink();
      return !now.card && now.painted > 0;
    }).toBe(true);
    await app.screenshot('bitmap-caption-chrome-up');
    const shown = await ink();
    // With the controls up a band below the card is too short for the cue, so the card yields.
    expect(shown.card).toBe(false);
    expect(shown.covered, JSON.stringify(shown)).toBe(0);
    expect(Math.abs(shown.painted - before), JSON.stringify({ before, shown })).toBeLessThanOrEqual(before * 0.2);
    // Once the controls rest, the card returns and the cue moves down into the band below it. Check every
    // painted frame while that happens: the card may only appear once the cue has left its area.
    const returning = await watchCardOverCue(page, PLAYER_CHROME_IDLE_MS + 6000);
    expect(returning.reveal, JSON.stringify(returning)).not.toBeNull();
    expect(returning.reveal!.painted, JSON.stringify(returning)).toBeGreaterThan(0);
    expect(returning.reveal!.covered, JSON.stringify(returning)).toBe(0);
    expect(returning.worst, JSON.stringify(returning)).toBe(0);
    await expect.poll(() => hiddenZones(page)).toBeGreaterThan(0);
    await app.screenshot('bitmap-caption-chrome-rested');
    const rested = await ink();
    expect(rested.card).toBe(true);
    expect(rested.covered, JSON.stringify(rested)).toBe(0);
    expect(Math.abs(rested.painted - before), JSON.stringify({ before, rested })).toBeLessThanOrEqual(before * 0.2);
    // Waking the controls takes the room away, so the card goes at once, then returns as they rest again.
    await chromeUp(page);
    expect((await ink()).card).toBe(false);
    const again = await watchCardOverCue(page, PLAYER_CHROME_IDLE_MS + 6000);
    expect(again.reveal, JSON.stringify(again)).not.toBeNull();
    expect(again.reveal!.painted, JSON.stringify(again)).toBeGreaterThan(0);
    expect(again.reveal!.covered, JSON.stringify(again)).toBe(0);
    expect(again.worst, JSON.stringify(again)).toBe(0);
    // A narrower window moves both the card's room and the cue. Only frames at the new size count, and the
    // card must be up over a painted cue at the end.
    const resizing = watchCardOverCue(page, PLAYER_CHROME_IDLE_MS + 6000, 780);
    await page.setViewportSize({ width: 780, height: 390 });
    const resized = await resizing;
    expect(resized.frames, JSON.stringify(resized)).toBeGreaterThan(0);
    expect(resized.last?.painted, JSON.stringify(resized)).toBeGreaterThan(0);
    expect(resized.reveal?.covered ?? 0, JSON.stringify(resized)).toBe(0);
    expect(resized.worst, JSON.stringify(resized)).toBe(0);
    // Switching from the plain text track, which can use a column beside the card, to the authored one,
    // which keeps its x: the card may only return once the cue is above or below it.
    const pick = async (name: RegExp) => {
      await chromeUp(page);
      await page.getByTestId('player-cc-button').click();
      const choice = page.getByRole('radio', { name });
      await choice.click();
      await expect.poll(() => choice.getAttribute('aria-checked')).toBe('true');
      await page.keyboard.press('Escape');
      await expect(screen.getByTestId('player-menu')).toBeHidden();
    };
    await pick(/WebVTT/i);
    await pick(/signs and songs/i);
    const switched = await watchCardOverCue(page, PLAYER_CHROME_IDLE_MS + 6000);
    expect(switched.last?.painted, JSON.stringify(switched)).toBeGreaterThan(0);
    expect(switched.reveal?.covered ?? 0, JSON.stringify(switched)).toBe(0);
    expect(switched.worst, JSON.stringify(switched)).toBe(0);
  } finally {
    await app.open('/vela/');
    await page.unroute(cue);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await write(faults, { imageSubtitleWindows });
    await write(watch, savedWatch, 'PUT');
  }
});
