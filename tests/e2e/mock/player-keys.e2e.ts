import { test } from '@e2e-dev/web';
import { expect, type Screen } from 'e2e';
import { PLAYER_CHROME_IDLE_MS } from '../../../packages/skin/src/widgets/player/idle-visibility';
import { runningBrowserPage } from '../muted-browser';
import { tabTo, videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('Tab wakes the sleeping chrome and a focused button renews its idle deadline', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watch = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), watch);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.clock.install();
  const hiddenZones = () => page.locator('[data-player-focus-zone][inert]').count();
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=0');
    await waitForVideoPlayback(browser, screen);
    await expect.poll(hiddenZones).toBe(2);
    await expect.poll(() => page.locator('[data-player-focus-zone]').evaluateAll(zones =>
      zones.map(zone => {
        const style = getComputedStyle(zone);
        return [style.opacity, style.transform];
      }))).toEqual([['0', 'none'], ['0', 'none']]);
    const active = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press('Tab');
    expect(await active.evaluate(element => element === document.activeElement)).toBe(true);
    await active.dispose();
    await expect.poll(hiddenZones).toBe(0);
    await page.evaluate(() => {
      document.addEventListener('keydown', event => {
        if (event.key === 'Tab' && !event.defaultPrevented) document.body.dataset.tabPassed = 'true';
      }, { once: true });
    });
    await page.keyboard.press('Tab');
    expect(await page.locator('body').getAttribute('data-tab-passed')).toBe('true');

    const close = page.getByTestId('player-close');
    await close.focus();
    // Keep the watch route open after proving the key reached the focused control.
    await close.evaluate(button => button.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.defaultPrevented) button.dataset.enterPassed = 'true';
      event.preventDefault();
      event.stopPropagation();
    }, { once: true }));
    await page.clock.fastForward(PLAYER_CHROME_IDLE_MS - 1000);
    await page.keyboard.press('Enter');
    expect(await close.getAttribute('data-enter-passed')).toBe('true');
    await page.clock.fastForward(1500);
    expect(await hiddenZones()).toBe(0);
    await app.screenshot('player-keyboard-wake');
    await page.clock.fastForward(PLAYER_CHROME_IDLE_MS);
    await expect.poll(hiddenZones).toBe(2);
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watch, saved })).toBe(200);
  }
});

test('Info owns idle and Escape', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watch = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), watch);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  const hiddenZones = () => page.locator('[data-player-focus-zone][inert]').count();
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=0');
    await waitForVideoPlayback(browser, screen);
    const info = page.getByTestId('player-info-button');
    const dialog = screen.getByRole('dialog', 'Playback info');
    await page.mouse.move(720, 700);
    await app.screenshot('desktop-controls');
    const play = page.getByTestId('player-toggle');
    await tabTo(page, play);
    await info.click();
    await expect(dialog).toBeVisible();
    expect(await page.getByRole('dialog', { name: 'Playback info' }).evaluate(el =>
      el.hasAttribute('aria-live') || !!el.querySelector('[aria-live]'))).toBe(false);
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    await page.mouse.move(730, 700);
    await expect.poll(hiddenZones).toBe(0);
    await info.click();
    await expect(dialog).toBeVisible();
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
      expect(await page.evaluate(modifier => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'Tab', bubbles: true, cancelable: true, [modifier]: true })), modifier)).toBe(true);
      await expect(screen.getByTestId('player-toggle')).toBeFocused();
    }
    await page.getByTestId('player-close').focus();
    await expect(screen.getByTestId('player-close')).toBeFocused();
    const openedDialog = await page.getByRole('dialog', { name: 'Playback info' }).elementHandle();
    await page.keyboard.press('Tab');
    expect(await openedDialog!.evaluate(el => el.isConnected && document.querySelectorAll('[role="dialog"]').length === 1)).toBe(true);
    await expect(screen.getByTestId('player-info-close')).toBeFocused();
    await page.clock.fastForward(4000);
    expect(await hiddenZones()).toBe(0);
    await app.screenshot('desktop-info');
    await page.mouse.click(8, 8);
    await expect(dialog).toBeHidden();
    await expect(screen.getByTestId('player-toggle')).toBeFocused();
    expect((await videoState(browser)).paused).toBe(false);
    await expect.poll(hiddenZones).toBe(2);
    await page.mouse.move(730, 700);
    await tabTo(page, info);
    await page.keyboard.press('Enter');
    await expect(screen.getByTestId('player-info-close')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screen.getByTestId('player-info-button')).toBeFocused();
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await page.getByTestId('player-fullscreen').click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await tabTo(page, info);
    await page.keyboard.press('Enter');
    await expect(screen.getByTestId('player-info-close')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screen.getByTestId('player-info-button')).toBeFocused();
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(await browser.evaluate(() => /Chrome/.test(navigator.userAgent)));
    await page.keyboard.press('i');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('i');
    await expect(dialog).toBeHidden();
    await page.getByTestId('player-quality-button').click();
    await expect(screen.getByTestId('player-menu')).toBeVisible();
    await page.keyboard.press('i');
    await expect(dialog).toBeVisible();
    await expect(screen.getByTestId('player-menu')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screen.getByTestId('player-quality-button')).toBeFocused();
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watch, saved })).toBe(200);
  }
});

function infoCase(name: string, run: (page: ReturnType<typeof runningBrowserPage>, screen: Screen) => Promise<void>, episode = false) {
  test(name, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const ids = episode ? ['episode-1-3', 'episode-1-4'] : ['title-1-1'];
    const saved = await browser.evaluate(async ids => Promise.all(ids.map(async id => {
      const path = '/__admin/download-watch/' + id;
      return { path, value: await (await fetch(path)).json() };
    })), ids);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    try {
      await app.open('/vela/watch/' + ids[0] + '?positionSeconds=' + (episode ? 162 : 0));
      if (!episode) {
        await waitForVideoPlayback(browser, screen);
        await page.mouse.move(720, 700);
      }
      await run(page, screen);
    } finally {
      await app.open('/vela/');
      for (const record of saved) {
        expect(await browser.evaluate(async ({ path, value }) => (await fetch(path, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
        })).status, record)).toBe(200);
      }
    }
  });
}

infoCase('Quality opens directly without a Back row or Info switch', async (page, screen) => {
  await page.getByTestId('player-quality-button').click();
  await expect(screen.getByTestId('player-menu')).toBeVisible();
  await expect(screen.getByTestId('player-info-toggle')).toHaveCount(0);
  await expect(screen.getByTestId('player-menu-back')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(screen.getByTestId('player-quality-button')).toBeFocused();
});

test('playback shortcuts work after clicking a player button', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watch = '/__admin/download-watch/title-1-1';
  const saved = await browser.evaluate(async path => (await (await fetch(path)).json()), watch);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  try {
    await app.open('/vela/watch/title-1-1?positionSeconds=0');
    await page.evaluate(() => Reflect.set(globalThis, Symbol.for('vela.e2e.reportMediaMute'), true));
    await waitForVideoPlayback(browser, screen);
    await page.mouse.move(720, 700);
    const mute = page.getByTestId('player-mute');
    const media = () => videoState(browser);
    const muted = (await media()).muted;
    await tabTo(page, mute);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await media()).muted).toBe(!muted);
    expect((await media()).paused).toBe(false);

    await mute.click();
    await expect.poll(async () => (await media()).muted).toBe(muted);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await media()).paused).toBe(true);
    expect((await media()).muted).toBe(muted);

    const position = Math.round((await media()).position);
    for (const [key, offset] of [['ArrowRight', 10], ['ArrowLeft', 0], ['l', 10], ['j', 0]] as const) {
      await page.keyboard.press(key);
      await expect.poll(async () => {
        const state = await media();
        return { position: Math.round(state.position), seeking: state.seeking };
      }).toEqual({ position: position + offset, seeking: false });
    }
    // The seeks can outlast the paused chrome's idle timer on a slow host, and the first key
    // after the chrome hides only wakes it. Wake it with the pointer so M is a shortcut.
    await page.mouse.move(730, 700);
    await expect.poll(() => page.locator('[data-player-focus-zone][inert]').count()).toBe(0);
    await page.keyboard.press('m');
    await expect.poll(async () => (await media()).muted).toBe(!muted);
    await page.keyboard.press('k');
    await expect.poll(async () => (await media()).paused).toBe(false);
    await page.keyboard.press('f');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watch, saved })).toBe(200);
  }
});

infoCase('Info sits at the trailing edge of the top bar', async (page, screen) => {
  const bar = page.getByTestId('player-top-bar');
  await expect(screen.getByTestId('player-info-button')).toBeVisible();
  expect(await bar.evaluate(element => {
    const button = element.querySelector('[data-testid="player-info-button"]')!.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return { trailingInset: Math.round(bounds.right - button.right), size: [button.width, button.height] };
  })).toEqual({ trailingInset: 40, size: [44, 44] });
});

infoCase('Up Next keeps its controls when I is pressed', async (page, screen) => {
  const next = screen.getByTestId('player-up-next-title');
  await expect(next).toHaveText('A Distant Light', { timeout: 45_000 });
  await page.keyboard.press('i');
  await expect(next).toBeVisible();
  await expect(screen.getByTestId('player-info-close')).toBeHidden();
}, true);

infoCase('Playback info has one named dialog', async (page, screen) => {
  await tabTo(page, page.getByTestId('player-info-button'));
  await page.keyboard.press('Enter');
  await expect(screen.getByTestId('player-info-close')).toBeFocused();
  expect(await page.getByRole('dialog').count()).toBe(1);
  await expect(screen.getByRole('dialog', 'Playback info')).toBeVisible();
});

infoCase('Enter focuses Playback info Close even when its click reports mouse input', async (page, screen) => {
  const info = page.getByTestId('player-info-button');
  await tabTo(page, info);
  await info.evaluate(node => node.addEventListener('click', event => {
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  }, { capture: true, once: true }));
  await page.keyboard.press('Enter');
  await expect(screen.getByTestId('player-info-close')).toBeFocused();
});

infoCase('Escape leaves focus on a background control after a pointer Info open', async (page, screen) => {
  await page.getByTestId('player-toggle').focus();
  await page.getByTestId('player-info-button').click();
  await page.getByTestId('player-close').focus();
  await expect(screen.getByTestId('player-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
  await expect(screen.getByTestId('player-close')).toBeFocused();
});

infoCase('A click during the Info exit keeps its focus', async (page, screen) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await tabTo(page, page.getByTestId('player-info-button'));
  await page.keyboard.press('Enter');
  await expect(screen.getByTestId('player-info-close')).toBeFocused();
  await page.clock.install();
  const bounds = (await page.getByTestId('player-toggle').boundingBox())!;
  await page.keyboard.press('Escape');
  expect(await page.getByTestId('player-info-close').count()).toBe(1);
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.clock.runFor(250);
  await expect(screen.getByTestId('player-toggle')).toBeFocused();
});

infoCase('Tab stays on the visible dialog controls', async (page, screen) => {
  const x = screen.getByTestId('player-info-close');
  const pin = screen.getByTestId('player-info-pin');
  await tabTo(page, page.getByTestId('player-info-button'));
  await page.keyboard.press('Enter');
  await expect(x).toBeFocused();
  for (const [key, target] of [['Tab', pin], ['Tab', x], ['Shift+Tab', pin], ['Shift+Tab', x]] as const) {
    await page.keyboard.press(key);
    await expect(target).toBeFocused();
  }
});

for (const [openerId, returnId] of [
  ['player-cc-button', 'player-cc-button'],
  ['player-sleep-button', 'player-info-button'],
] as const) {
  infoCase(`Pointer Info restores focus after resizing from ${openerId}`, async (page, screen) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(screen.getByTestId('player-sleep-button')).toBeVisible();
    const opener = page.getByTestId(openerId);
    await tabTo(page, opener);
    const wideButton = await opener.elementHandle();
    await page.getByTestId('player-info-button').click();
    expect(await wideButton!.evaluate(el => document.activeElement === el)).toBe(true);
    await page.keyboard.press('Tab');
    await expect(screen.getByTestId('player-info-close')).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(screen.getByTestId('player-sleep-button')).toHaveCount(0);
    expect(await wideButton!.evaluate(el => el.isConnected)).toBe(openerId === 'player-cc-button');
    await page.keyboard.press('Escape');
    await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
    await expect(screen.getByTestId(returnId)).toBeFocused();
    await wideButton!.dispose();
  });
}

for (const change of ['removed', 'disabled']) {
  infoCase(`Info restores the bar button when its opener is ${change}`, async (page, screen) => {
    const id = change === 'removed' ? 'player-fullscreen' : 'player-pip-button';
    const video = page.locator('[data-testid="watch-stage"] video');
    if (change === 'disabled') {
      // Model a PiP-capable browser, including on the Linux WebKit runner.
      await video.evaluate(element => {
        Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: true });
        HTMLVideoElement.prototype.requestPictureInPicture ??= () => Promise.reject(new Error('Unexpected PiP activation'));
        element.dispatchEvent(new Event('volumechange'));
      });
      await expect(screen.getByTestId(id)).toBeEnabled();
    }
    const opener = page.getByTestId(id);
    await tabTo(page, opener);
    await expect(screen.getByTestId(id)).toBeFocused();
    await page.keyboard.press('i');
    await expect(screen.getByTestId('player-info-close')).toBeFocused();
    if (change === 'removed') {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(screen.getByTestId('player-fullscreen')).toBeHidden();
    } else {
      await video.evaluate(element => {
        (element as HTMLVideoElement).disablePictureInPicture = true;
        element.dispatchEvent(new Event('volumechange'));
      });
      await expect(screen.getByTestId(id)).toBeDisabled();
    }
    await page.keyboard.press('Escape');
    await expect(screen.getByTestId('player-info-button')).toBeFocused();
  });
}

infoCase('page-delivered Escape dismisses Info before toggling the injected fullscreen adapter', async (page, screen) => {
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
  await page.getByTestId('player-fullscreen').click();
  const fullscreen = () => page.evaluate(() => window.__VELA_WINDOW_FULLSCREEN__!.getActive());
  await expect.poll(fullscreen).toBe(true);
  await page.keyboard.press('i');
  await expect(screen.getByTestId('player-info-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(screen.getByRole('dialog', 'Playback info')).toBeHidden();
  await expect(screen.getByTestId('player-fullscreen')).toBeFocused();
  expect(await fullscreen()).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(fullscreen).toBe(false);
});
