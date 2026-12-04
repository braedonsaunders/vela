import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('Interactive plugin apps', () => {
  test('a failed launch backs out through the originating title and plugin screen', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter?refuseLaunch=1&source=warmup', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      await app.open('/vela/screen/counter');
      await screen.getByRole('button', 'Open counter title').tap();
      await screen.getByTestId('detail-play').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('The selected file could not be read. Choose another source.');
      await screen.getByRole('button', 'Back').tap();
      await expect(screen.getByTestId('detail-play')).toBeVisible();
      expect(new URL(await browser.url()).pathname).toBe('/vela/title/mock-interactive-counter');
      await runningBrowserPage(origin).keyboard.press('Escape');
      await expect.poll(async () => new URL(await browser.url()).pathname).toBe('/vela/screen/counter');
      await expect(screen.getByRole('button', 'Open counter title')).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('a preparing launch waits for Retry-After then starts without another press', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter?prepareLaunch=1', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const attempts: number[] = [];
      const page = runningBrowserPage(origin);
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/titles/mock-interactive-counter/launch')) attempts.push(Date.now());
      });
      await app.open('/vela/screen/counter');
      await screen.getByRole('button', 'Play counter directly').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Preparing the app…');
      await expect(screen.getByRole('button', 'App menu')).toBeVisible();
      expect(attempts).toHaveLength(2);
      expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(1950);
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('a refused launch gives its reason and can retry in place', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter?refuseLaunch=1', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      await app.open('/vela/screen/counter');
      await screen.getByRole('button', 'Play counter directly').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('The selected file could not be read. Choose another source.');
      await expect(screen.getByRole('button', 'Back')).toBeVisible();
      await screen.getByRole('button', 'Retry').tap();
      await expect(screen.getByRole('button', 'App menu')).toBeVisible();
      expect(new URL(await browser.url()).pathname).toBe('/vela/play/app/mock-interactive-counter');
      await screen.getByRole('button', 'App menu').tap();
      await screen.getByRole('button', 'Quit app').tap();
      await expect(screen.getByRole('button', 'Play counter directly')).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  for (const source of ['warmup', 'raced'] as const) {
    test(`opens a ${source} app with a fresh Play ticket`, async ({ app, browser, screen }) => {
      await app.open('/vela/');
      const origin = new URL(await browser.url()).origin;
      const fixture = new URL('/__admin/counter?source=' + source, origin);
      expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
      try {
        await signInMockViewer(app, screen);
        const page = runningBrowserPage(origin);
        const intents: string[] = [];
        let blocked = 0;
        page.on('request', request => {
          if (request.method() === 'POST' && request.url().endsWith('/titles/mock-interactive-counter/launch')) {
            intents.push(request.postDataJSON()?.intent);
          }
        });
        page.on('response', response => {
          if (response.url().endsWith('/counter-source') && response.status() === 409) blocked++;
        });
        await app.open('/vela/title/mock-interactive-counter');
        await expect.poll(() => intents.join(',')).toBe('prefetch');
        await screen.getByTestId('detail-play').tap();
        await expect(screen.getByRole('button', 'App menu')).toBeVisible();
        expect(intents).toEqual(['prefetch', 'play']);
        expect(blocked).toBe(source === 'raced' ? 1 : 0);
        await expect(screen.getByRole('button', 'Retry')).toHaveCount(0);
      } finally {
        await fetch(fixture, { method: 'DELETE' });
      }
    });
  }

  test('saves and loads with a renewed ticket after the server revokes the original', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      let grants = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/titles/mock-interactive-counter/launch')) grants++;
      });
      const writes: string[] = [];
      await page.route('**/counter-manual-state', async route => {
        if (route.request().method() !== 'POST') { await route.continue(); return; }
        writes.push(route.request().url());
        if (writes.length !== 1) { await route.continue(); return; }
        await route.fulfill({ status: 404, json: { code: 'ticket_expired' },
          headers: { 'Access-Control-Allow-Origin': 'null' } });
      });
      await app.open('/vela/title/mock-interactive-counter');
      await screen.getByTestId('detail-play').tap();
      const menu = screen.getByRole('button', 'App menu');
      await expect(menu).toBeVisible();
      const count = page.getByTestId('interactive-display-frame').contentFrame().locator('#total');
      await page.keyboard.press('Space');
      await expect.poll(() => count.textContent()).toBe('1');
      const originalGrants = grants;
      await menu.tap();
      const save = screen.getByRole('button', 'Save counter');
      await save.tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Session refreshed. Try the action again.');
      expect(grants).toBe(originalGrants + 1);
      expect(writes).toHaveLength(1);
      await save.tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Counter saved.');
      expect(writes).toHaveLength(2);
      expect(writes[0]).not.toBe(writes[1]);
      await screen.getByRole('button', 'Reset counter').tap();
      await expect.poll(() => count.textContent()).toBe('0');
      await screen.getByRole('button', 'Load counter').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Counter loaded.');
      await expect.poll(() => count.textContent()).toBe('1');
      await screen.getByRole('button', 'Quit app').tap();
      await expect(screen.getByTestId('detail-play')).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('suspends a plugin app and restores its checkpoint with a confirmed restart option', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter?resume=1', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/title/mock-interactive-counter');
      const play = screen.getByTestId('detail-play');
      const menu = screen.getByRole('button', 'App menu');
      const player = page.getByTestId('interactive-display-frame').contentFrame();
      const count = player.locator('#total');
      const mode = player.locator('#mode');
      await play.tap();
      await expect(menu).toBeVisible();
      await page.keyboard.press('Space');
      await expect.poll(() => count.textContent()).toBe('1');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect.poll(() => mode.getAttribute('data-suspend-reason')).toBe('hidden');
      await expect.poll(() => mode.textContent()).toBe('Paused');
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
      });
      await expect.poll(() => mode.getAttribute('data-suspend-reason')).toBe('pagehide');
      await screen.getByRole('button', 'Quit app').tap();
      const resume = page.getByRole('link', { name: 'Resume', exact: true });
      await resume.waitFor();
      await expect(screen.getByText(/Saved .* on Web/)).toBeVisible();
      await play.tap();
      await expect(menu).toBeVisible();
      expect(await count.textContent()).toBe('1');
      await page.goBack();
      await resume.waitFor();

      const restart = page.getByTestId('detail-client-restart');
      const question = await page.evaluateHandle(() => {
        const decision = { confirmed: false, asked: 0 };
        window.confirm = () => { decision.asked++; return decision.confirmed; };
        return decision;
      });
      await restart.click();
      await expect(play).toBeVisible();
      expect(await question.evaluate(decision => decision.asked)).toBe(1);
      await question.evaluate(decision => { decision.confirmed = true; });
      await restart.click();
      await expect(menu).toBeVisible();
      expect(await count.textContent()).toBe('0');
      await menu.tap();
      await screen.getByRole('button', 'Quit app').tap();
      await resume.waitFor();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('Escape keeps the host exit reachable when a running player stops responding', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/title/mock-interactive-counter');
      const play = screen.getByTestId('detail-play');
      await play.tap();
      await expect(screen.getByRole('button', 'App menu')).toBeVisible();
      const display = page.getByTestId('interactive-display-frame');
      const player = display.contentFrame().locator('#total');
      await page.keyboard.press('Space');
      await expect.poll(() => player.textContent()).toBe('1');
      expect(await display.getAttribute('allow')).toContain("fullscreen 'none'");
      await player.evaluate(element => {
        // Simulate a player that can still paint but stops processing bridge commands.
        element.ownerDocument.documentElement.style.background = 'black';
        element.ownerDocument.documentElement.dataset.stalled = 'true';
        element.ownerDocument.body.hidden = true;
      });
      await page.keyboard.press('Escape');
      const quit = page.getByRole('button', { name: 'Quit app', exact: true });
      await quit.waitFor();
      expect(await quit.evaluate(element => element === document.activeElement)).toBe(true);
      await quit.click();
      await page.getByRole('button', { name: 'Leave app', exact: true }).click();
      await expect(play).toBeVisible();

      await play.tap();
      await expect(screen.getByRole('button', 'App menu')).toBeVisible();
      await display.contentFrame().locator('#total').evaluate(element => {
        element.ownerDocument.documentElement.dataset.stalled = 'true';
      });
      await page.goBack();
      await expect(play).toBeVisible();
      await expect(screen.getByTestId('interactive-display')).toHaveCount(0);
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('an app receives the reserved toolbar and updated frame measurements', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/title/mock-interactive-counter');
      await screen.getByTestId('detail-play').tap();
      const menu = page.getByRole('button', { name: 'App menu', exact: true });
      await menu.waitFor();
      const player = page.getByTestId('interactive-display-frame');
      const frame = player.contentFrame();
      expect(Array.isArray(JSON.parse((await frame.locator('#initial-layout').textContent())!))).toBe(true);
      const layout = async () => JSON.parse((await frame.locator('#layout').textContent()) || '{}') as {
        count?: number; reserved?: { x: number; y: number; width: number; height: number }[];
      };
      const coversToolbar = async () => {
        const button = await menu.boundingBox();
        const slot = await player.boundingBox();
        if (!button || !slot) return false;
        const x = button.x - slot.x;
        const y = button.y - slot.y;
        return !!(await layout()).reserved?.some(rect => rect.x <= x && rect.y <= y &&
          rect.x + rect.width >= x + button.width && rect.y + rect.height >= y + button.height);
      };
      await expect.poll(coversToolbar).toBe(true);
      const initialCount = (await layout()).count!;
      await page.setViewportSize({ width: 600, height: 900 });
      await expect.poll(async () => (await layout()).count ?? 0).toBeGreaterThan(initialCount);
      await expect.poll(coversToolbar).toBe(true);
      await menu.click();
      await page.getByRole('button', { name: 'Quit app', exact: true }).click();
      await expect(screen.getByTestId('detail-play')).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('loading a desktop companion bundle does not replay the previous Reset', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      await app.open('/vela/title/mock-interactive-counter');
      await page.evaluate(() => Object.assign(window, {
        __VELA_COMPANION_CONTROLLERS__: {
          canListen: true,
          call: async () => null,
          subscribe: () => () => {},
        },
      }));
      const play = screen.getByTestId('detail-play');
      await play.tap();
      const menu = screen.getByRole('button', 'App menu');
      const total = page.getByTestId('interactive-display-frame').contentFrame().locator('#total');
      await menu.tap();
      await screen.getByRole('button', 'Reset counter').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Counter reset.');
      await screen.getByRole('button', 'Close menu').tap();
      await page.keyboard.press('Space');
      await expect.poll(() => total.textContent()).toBe('1');

      await menu.tap();
      const asset = page.waitForResponse(response => response.url().endsWith('/companion/counter.js'));
      await screen.getByRole('button', 'Companions').tap();
      expect((await asset).status()).toBe(200);
      await page.getByRole('button', { name: 'Pair companion 2', exact: true }).click({ trial: true });
      expect(await total.evaluate(async element => {
        await new Promise(requestAnimationFrame);
        return element.textContent;
      })).toBe('1');
      await screen.getByRole('button', 'Quit app').tap();
      await expect(play).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('a counter receives controller input and a companion signal through the shared host', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      let launches = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/titles/mock-interactive-counter/launch')) launches++;
      });
      await app.open('/vela/title/mock-interactive-counter');
      const play = screen.getByTestId('detail-play');
      await expect(play).toHaveAttribute('href', '/vela/play/app/mock-interactive-counter');
      await expect.poll(() => launches).toBe(1);
      await page.clock.install();
      await play.tap();
      const menu = screen.getByRole('button', 'App menu');
      await expect(menu).toBeVisible({ timeout: 30_000 });
      expect(launches).toBe(1);
      await page.clock.fastForward(25_000);
      await expect(screen.getByTestId('interactive-status')).toHaveCount(0);
      const frame = page.getByTestId('interactive-display-frame').contentFrame();
      const total = frame.locator('#total');
      expect(await total.textContent()).toBe('0');
      await page.keyboard.press('Space');
      await expect.poll(() => total.textContent()).toBe('1');
      const panel = screen.getByTestId('interactive-menu');
      await page.keyboard.press('Escape');
      await expect(panel).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await menu.tap();
      await screen.getByRole('button', 'Keyboard controls').tap();
      await expect(screen.getByTestId('interactive-keyboard')).toHaveText('Space · Increment');
      await screen.getByRole('button', 'Close menu').tap();
      await page.keyboard.press('Space');
      await expect.poll(() => total.textContent()).toBe('2');
      await menu.tap();
      await screen.getByRole('button', 'Pause').tap();
      await expect.poll(() => frame.locator('#mode').textContent()).toBe('Paused');
      await screen.getByRole('button', 'Reset counter').tap();
      await expect(screen.getByTestId('interactive-status')).toHaveText('Counter reset.');
      await expect.poll(() => total.textContent()).toBe('0');
      await screen.getByRole('button', 'Resume').tap();
      await screen.getByRole('button', 'Companions').tap();
      await screen.getByRole('button', 'Pair companion 2').tap();
      const link = page.getByText(/^http:\/\/.*\/vela\/v0\/companion\//).first();
      const url = await link.textContent({ timeout: 10_000 });
      expect(url?.startsWith(origin + '/vela/v0/companion/')).toBe(true);
      const companion = await page.context().newPage();
      try {
        await companion.goto(url!);
        await companion.getByRole('button', { name: 'Increment' }).click();
        await expect.poll(() => companion.locator('#status').textContent()).toBe('Sent');
      } finally {
        await companion.close();
      }
      await page.bringToFront();
      if (await page.getByRole("button", { name: "Resume", exact: true }).isVisible()) await screen.getByRole("button", "Resume").tap();
      await expect.poll(() => total.textContent()).toBe('1');
      await screen.getByRole('button', 'Quit app').tap();
      await expect(play).toBeVisible();
      await page.clock.fastForward(600);
      expect(launches).toBe(1);
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });

  test('a plugin screen can navigate to the title and launch an item directly', async ({ app, browser, screen }) => {
    await app.open('/vela/');
    const origin = new URL(await browser.url()).origin;
    const fixture = new URL('/__admin/counter', origin);
    expect((await fetch(fixture, { method: 'POST' })).status).toBe(204);
    try {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(origin);
      let launches = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/titles/mock-interactive-counter/launch')) launches++;
      });
      await app.open('/vela/screen/counter');
      await expect(screen.getByTestId('nav-Counter')).toHaveAttribute('href', '/vela/screen/counter');
      await expect(screen.getByTestId('nav-Our Living World')).toHaveCount(0);
      const open = screen.getByRole('button', 'Open counter title');
      await expect(open).toBeVisible();
      await page.clock.install();
      await page.getByRole('button', { name: 'Open counter title' }).focus();
      await page.getByRole('button', { name: 'Play counter directly' }).focus();
      await page.clock.fastForward(600);
      expect(launches).toBe(0);
      await open.tap();
      await expect(screen.getByTestId('detail-play')).toHaveAttribute('href', '/vela/play/app/mock-interactive-counter');
      await expect.poll(() => launches).toBe(1);
      await page.keyboard.press('Escape');
      await expect.poll(async () => new URL(await browser.url()).pathname).toBe('/vela/screen/counter');
      await expect(open).toBeVisible();
      await screen.getByRole('button', 'Play counter directly').tap();
      await expect(screen.getByRole('button', 'App menu')).toBeVisible();
      expect(launches).toBe(2);
      expect(new URL(await browser.url()).pathname).toBe('/vela/play/app/mock-interactive-counter');
      await screen.getByRole('button', 'App menu').tap();
      await screen.getByRole('button', 'Quit app').tap();
      await expect.poll(async () => new URL(await browser.url()).pathname).toBe('/vela/screen/counter');
      await expect(open).toBeVisible();
    } finally {
      await fetch(fixture, { method: 'DELETE' });
    }
  });
});
