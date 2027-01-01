import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const MINUTE = 60_000;

test('a marked programme asks before it starts, and only Watch opens its channel', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const clock = async (now: string | null) => {
    expect(await page.evaluate(async value => (await fetch('/__admin/reminders', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: value }),
    })).ok, now)).toBe(true);
  };
  const bell = screen.getByTestId('guide-reminder');
  const notice = screen.getByTestId('live-reminder-notice');
  /** A notice takes no press in its first second, so one meant for the page under it cannot answer it. */
  const answer = async (name: 'Watch' | 'Dismiss') => {
    await expect(notice).toBeVisible();
    await expect.poll(() => page.locator('[data-testid="live-reminder-notice"] [aria-disabled="true"]').count()).toBe(0);
    await notice.getByRole('button', name).tap();
  };
  /** Mark a programme on this channel which has not started, and answer with its start. */
  const mark = async (channel: string) => {
    // The cells run in time order and the window reaches past now, so the last one is still to come.
    const id = await page.locator('[data-testid^="guide-programme-' + channel + '|"]').last().getAttribute('data-testid');
    await screen.getByTestId(id!).tap();
    await expect(bell).toBeVisible();
    const marked = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/live/reminders/'));
    await bell.tap();
    const { mark: made } = await (await marked).json() as { mark: { startsAt: string } };
    await expect(bell).toHaveAttribute('aria-label', 'Reminder on');
    return Date.parse(made.startsAt);
  };

  await clock(null);
  try {
    await app.open('/vela/live');
    await waitForLaunchDismissal(screen);
    await page.locator('[data-testid^="guide-programme-channel-2|"]').first().waitFor({ timeout: 10_000 });

    const first = await mark('channel-2');
    await clock(new Date(first - 6 * MINUTE).toISOString());
    await expect(notice).toHaveCount(0);
    await clock(new Date(first - 4 * MINUTE).toISOString());
    await answer('Dismiss');
    await expect(notice).toHaveCount(0);
    expect(await page.evaluate(() => location.pathname)).toBe('/vela/live');
    await expect(bell).toHaveAttribute('aria-label', 'Remind me');

    await clock(null);
    const second = await mark('channel-3');
    await clock(new Date(second - 4 * MINUTE).toISOString());
    await answer('Watch');
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.pathname))).toContain('channel-3');
    await expect(notice).toHaveCount(0);
  } finally {
    await clock(null);
  }
});

test('on a TV the notice over the picture answers the remote, and Back dismisses it', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const url = new URL(await browser.url());
  const page = runningBrowserPage(url.origin);
  await page.addInitScript(() => Object.assign(window, { __VELA_WEB_APP_HOST__: {
    name: 'Test TV', pointer: true, tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false },
    externalAuthPopup: false, nativeVideoCodecs: [], exit() {},
  } }));
  await page.goto('about:blank');
  await app.open('/vela/');
  await screen.getByTestId('connect-address-open').tap();
  await screen.getByRole('textbox', 'Server address').fill(url.origin);
  await screen.getByTestId('connect-continue').tap();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  await expect(screen.getByTestId('hero-primary')).toBeVisible({ timeout: 45_000 });
  const clock = (now: string | null) => page.evaluate(async value => { await fetch('/__admin/reminders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: value }),
  }); }, now);
  /** A mark made on another device of the same viewer. */
  const mark = (channel: string) => page.evaluate(async channel => {
    const device = { id: 'reminder-remote', name: 'Reminder remote', platform: 'web', appVersion: '0.1' };
    const signedIn = await (await fetch('/vela/v0/auth/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'vela', device, idempotencyKey: crypto.randomUUID() }) })).json();
    const headers = { Authorization: `Bearer ${signedIn.accessToken}`, 'X-Vela-Device-Id': device.id, 'Content-Type': 'application/json' };
    const from = new Date().toISOString(), until = new Date(Date.now() + 6 * 3_600_000).toISOString();
    const guide = await (await fetch(`/vela/v0/live/guide?channelIds=${channel}&from=${from}&until=${until}`, { headers })).json();
    const next = guide.items.find((p: { channelId: string; start: string }) => p.channelId === channel && Date.parse(p.start) > Date.now());
    const made = await fetch(`/vela/v0/live/reminders/${encodeURIComponent(next.id)}`, { method: 'PUT', headers, body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }) });
    return made.ok ? Date.parse(next.start) : `refused ${made.status}`;
  }, channel);
  const notice = page.getByTestId('live-reminder-notice');
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  const chromeHidden = () => page.locator('[data-player-focus-zone][inert]').count();

  await clock(null);
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await waitForVideoPlayback(browser, screen);
    await expect.poll(chromeHidden, { timeout: 45_000 }).toBe(2);

    const first = await mark('channel-2');
    expect(first).toBeGreaterThan(0);
    await clock(new Date(Number(first) - 4 * MINUTE).toISOString());
    await expect.poll(focused).toBe('Watch');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('Dismiss');
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('Dismiss');
    expect(await chromeHidden()).toBe(2);
    await page.keyboard.press('Enter');
    await expect.poll(() => notice.count()).toBe(0);
    expect(await chromeHidden()).toBe(2);

    await clock(null);
    const second = await mark('channel-3');
    await clock(new Date(Number(second) - 4 * MINUTE).toISOString());
    await expect.poll(focused).toBe('Watch');
    await page.keyboard.press('Escape');
    await expect.poll(() => notice.count()).toBe(0);
    expect(new URL(page.url()).pathname).toBe('/vela/watch/channel-1');

    // It takes the remote from standing controls too, and keeps it as they go.
    await clock(null);
    const third = await mark('channel-3');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toBe('Pause');
    await clock(new Date(Number(third) - 4 * MINUTE).toISOString());
    await expect.poll(focused).toBe('Watch');
    await expect.poll(chromeHidden, { timeout: 20_000 }).toBe(2);
    expect(await focused()).toBe('Watch');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.pathname))).toContain('channel-3');
  } finally {
    await clock(null);
  }
});
