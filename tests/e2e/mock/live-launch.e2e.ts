import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';
import { choiceIn, leaveSettings, openSettings } from './settings-controls';
import { waitForVideoPlayback } from './player-ready';
import { waitForLaunchDismissal } from './launch-controls';

const SETTINGS = 'vela.pref.launch-settings';
const ENTRY = 'vela.pref.live-tv-entry';
const PROMPT = 'vela.pref.viewer-prompt';
const CHANNEL_PREFIX = 'vela.pref.vela.live.channel.';

test('cold launch opens the Live TV guide or resumes a channel, with Home underneath', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const path = async () => new URL(await browser.url()).pathname;
  // Navigate to a fresh document at the app root, keeping this browser's device preferences.
  const coldLaunch = (entry = '/vela/') => page.goto(new URL(entry, origin).href);
  const guide = screen.getByRole('heading', 'Live TV');
  const player = screen.getByTestId('player-stage-input');
  const readChannelKey = () => browser.evaluate(prefix =>
    Object.keys(localStorage).find(key => key.startsWith(prefix)) ?? null, CHANNEL_PREFIX);
  const saved = await browser.evaluate(({ settings, prompt, prefix }) => Object.fromEntries(
    Object.keys(localStorage).filter(key => key === settings || key === prompt || key.startsWith(prefix))
      .map(key => [key, localStorage.getItem(key)])), { settings: SETTINGS, prompt: PROMPT, prefix: CHANNEL_PREFIX });

  try {
    await openSettings(screen);
    await expect(choiceIn(screen, 'On launch', 'Home')).toHaveAttribute('aria-checked', 'true');
    await expect(choiceIn(screen, 'Resume last channel', 'Off')).toHaveCount(0);
    await choiceIn(screen, 'On launch', 'Live TV').tap();
    await expect(choiceIn(screen, 'Resume last channel', 'Off')).toHaveAttribute('aria-checked', 'true');
    await app.screenshot('launch-settings');
    await leaveSettings(screen);

    // Some hosts enter through sign-in before restoring their selected viewer.
    await coldLaunch('/vela/sign-in');
    await expect(guide).toBeVisible();
    await expect.poll(path).toBe('/vela/live');
    const programme = page.getByTestId(/^guide-programme-[^|]+\|/).filter({ visible: true }).first();
    await programme.waitFor();
    await waitForLaunchDismissal(screen);
    await app.screenshot('launch-live-guide');
    // The initial layout can replace programme cells while the guide opens.
    await expect.poll(() => programme.evaluate(node => {
      (node as HTMLElement).focus();
      return document.activeElement === node;
    })).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(path).toBe('/vela/');

    await app.open('/vela/watch/channel-1?kind=channel');
    await waitForVideoPlayback(browser, screen);
    await expect.poll(readChannelKey).not.toBeNull();
    await browser.mouse.move(120, 120);
    await screen.getByTestId('player-close').tap();
    await expect.poll(path).toBe('/vela/');
    await openSettings(screen);
    await choiceIn(screen, 'Resume last channel', 'On').tap();
    await expect(choiceIn(screen, 'Resume last channel', 'On')).toHaveAttribute('aria-checked', 'true');
    await app.screenshot('launch-settings-resume');
    await leaveSettings(screen);

    await browser.evaluate(key => { localStorage.setItem(key, '{"onOpen":true}'); return null; }, PROMPT);
    await coldLaunch();
    const picker = screen.getByRole('dialog', "Who's watching?");
    await expect(picker).toBeVisible();
    await expect.poll(path).toBe('/vela/');
    await expect(player).toHaveCount(0);
    await screen.getByRole('button', 'Demo Viewer, Current').click();
    await expect.poll(path).toBe('/vela/watch/channel-1');
    await waitForVideoPlayback(browser, screen);
    await app.screenshot('launch-live-playback');
    await browser.mouse.move(120, 120);
    await screen.getByTestId('player-close').tap();
    await expect(player).toBeHidden();
    await expect.poll(path).toBe('/vela/');

    const key = await readChannelKey();
    if (!key) throw new Error('Expected a remembered channel after tuning');
    await browser.evaluate(prompt => { localStorage.removeItem(prompt); return null; }, PROMPT);
    const playback = '**/vela/v0/playback';
    await page.route(playback, route => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
      status: 409,
      json: { error: { class: 'source', code: 'not_available', message: 'Fixture has no source', retry: { allowed: false } } },
    }));
    try {
      await coldLaunch();
      await expect(guide).toBeVisible();
      await expect.poll(path).toBe('/vela/live');
      await page.goBack();
      await expect.poll(path).toBe('/vela/');
    } finally {
      await page.unroute(playback);
    }
    await browser.evaluate(key => { localStorage.setItem(key, 'removed-channel'); return null; }, key);
    await coldLaunch();
    await expect(guide).toBeVisible();
    await expect.poll(path).toBe('/vela/live');
    await expect(player).toHaveCount(0);
    await page.goBack();
    await expect.poll(path).toBe('/vela/');
  } finally {
    await browser.evaluate(({ settings, prompt, prefix, saved }) => {
      for (const key of Object.keys(localStorage)) {
        if (key === settings || key === prompt || key.startsWith(prefix)) localStorage.removeItem(key);
      }
      for (const [key, value] of Object.entries(saved)) {
        if (value !== null) localStorage.setItem(key, value);
      }
      return null;
    }, { settings: SETTINGS, prompt: PROMPT, prefix: CHANNEL_PREFIX, saved });
    await coldLaunch();
  }
});

test('choosing Live TV opens the last channel full screen, with the guide one Back away', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const path = async () => new URL(await browser.url()).pathname;
  const guide = screen.getByRole('heading', 'Live TV');
  const saved = await browser.evaluate(({ settings, entry, prompt, prefix }) => Object.fromEntries(
    Object.keys(localStorage).filter(key => key === settings || key === entry || key === prompt || key.startsWith(prefix))
      .map(key => [key, localStorage.getItem(key)])), { settings: SETTINGS, entry: ENTRY, prompt: PROMPT, prefix: CHANNEL_PREFIX });

  // The fixture's first channel has 45 minutes without a programme in every 385: put one on air.
  const listings = async (guideMidnightEpochMinute: number, guideFirstChannelGap = false) => expect(await browser.evaluate(async fixture => (await fetch('/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fixture),
  })).ok, { guideMidnightEpochMinute, guideFirstChannelGap })).toBe(true);

  try {
    await listings(Math.floor(Date.now() / 60_000) - 30);
    // Watch a channel first, so this device remembers it, then return Home.
    await app.open('/vela/watch/channel-1?kind=channel');
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(120, 120);
    await screen.getByTestId('player-close').tap();
    await expect.poll(path).toBe('/vela/');

    // The new choice defaults to the guide and is independent of the startup rows above it.
    await openSettings(screen);
    await expect(choiceIn(screen, 'When you open Live TV', 'Guide')).toHaveAttribute('aria-checked', 'true');
    await choiceIn(screen, 'When you open Live TV', 'Last channel').tap();
    await expect(choiceIn(screen, 'When you open Live TV', 'Last channel')).toHaveAttribute('aria-checked', 'true');
    await app.screenshot('live-tv-entry-settings');
    await leaveSettings(screen);

    // Choosing Live TV from the menu opens the remembered channel full screen at once.
    await page.getByRole('link', { name: 'Live TV', exact: true }).click();
    await expect.poll(path).toBe('/vela/watch/channel-1');
    await waitForVideoPlayback(browser, screen);
    await app.screenshot('live-tv-entry-playback');

    // Back from the channel shows the guide (not Home, and not the channel again).
    await browser.mouse.move(120, 120);
    await screen.getByTestId('player-close').tap();
    await expect.poll(path).toBe('/vela/live');
    await expect(guide).toBeVisible();

    // That guide opens as choosing Live TV would: on the channel, at the programme on air.
    const landed = () => page.evaluate(() => {
      const cell = document.activeElement?.closest('[data-testid^="guide-programme-"]');
      return { cell: cell?.getAttribute('data-testid') ?? '', left: cell?.getBoundingClientRect().left ?? -1 };
    });
    await expect.poll(async () => (await landed()).cell).toContain('channel-1');
    // The cell has the focus a moment before the guide has scrolled to it.
    await expect.poll(async () => (await landed()).left).toBeGreaterThan(0);
    await app.screenshot('live-tv-entry-guide');

    // The same for a channel without listings right now: the guide stays on what the viewer watched.
    await page.goto(new URL('/vela/', origin).href);
    await listings(Math.floor(Date.now() / 60_000) - 30, true);
    await page.getByRole('link', { name: 'Live TV', exact: true }).click();
    await expect.poll(path).toBe('/vela/watch/channel-1');
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(120, 120);
    await screen.getByTestId('player-close').tap();
    await expect.poll(path).toBe('/vela/live');
    await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? '')).toBe('guide-empty-channel-1');
    await app.screenshot('live-tv-entry-guide-without-listings');
    await listings(Math.floor(Date.now() / 60_000) - 30);

    // Re-choosing Live TV while the guide shows does not reopen the channel.
    await page.getByRole('link', { name: 'Live TV', exact: true }).click();
    await expect.poll(path).toBe('/vela/live');
    await expect(screen.getByTestId('player-stage-input')).toHaveCount(0);

    // Back from the guide then behaves as it does today, and the plain address shows the guide.
    await page.goBack();
    await expect.poll(path).toBe('/vela/');
    await app.open('/vela/live');
    await expect(guide).toBeVisible();
    await expect.poll(path).toBe('/vela/live');

    // With the choice back on the guide, choosing Live TV opens the guide.
    await page.goto(new URL('/vela/', origin).href);
    await openSettings(screen);
    await choiceIn(screen, 'When you open Live TV', 'Guide').tap();
    await leaveSettings(screen);
    await page.getByRole('link', { name: 'Live TV', exact: true }).click();
    await expect.poll(path).toBe('/vela/live');
    await expect(guide).toBeVisible();
  } finally {
    await listings(0);
    await browser.evaluate(({ settings, entry, prompt, prefix, saved }) => {
      for (const key of Object.keys(localStorage)) {
        if (key === settings || key === entry || key === prompt || key.startsWith(prefix)) localStorage.removeItem(key);
      }
      for (const [key, value] of Object.entries(saved)) {
        if (value !== null) localStorage.setItem(key, value);
      }
      return null;
    }, { settings: SETTINGS, entry: ENTRY, prompt: PROMPT, prefix: CHANNEL_PREFIX, saved });
    await page.goto(new URL('/vela/', origin).href);
  }
});
