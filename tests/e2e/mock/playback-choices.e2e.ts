import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';
import { runningBrowserPage } from '../muted-browser';
import { choiceIn, leaveSettings, openSettings, openPlayerPreferences } from './settings-controls';

test('the first key wakes hidden controls without activating them', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watchPath = '/__admin/download-watch/title-4-2';
  const savedWatch = await browser.evaluate(async path => (await fetch(path)).json(), watchPath);
  try {
    await app.open('/vela/watch/title-4-2?positionSeconds=0');
    await waitForVideoPlayback(browser, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const close = page.getByTestId('player-close');
    const visible = () => close.evaluate(button => {
      for (let parent = button.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).opacity === '0') return false;
      }
      return true;
    });
    await browser.mouse.move(720, 440);
    await expect.poll(visible).toBe(true);
    await close.focus();
    await expect(screen.getByTestId('player-close')).toBeFocused();
    await expect.poll(visible).toBe(false);
    // Desktop fullscreen and webOS Back both need the original Escape event.
    const escapeAllowed = await page.evaluate(() => window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
    ));
    expect(escapeAllowed).toBe(true);
    await page.keyboard.press('Shift');
    expect(await visible()).toBe(false);
    await page.keyboard.press('Enter');
    expect(new URL(await browser.url()).pathname).toBe('/vela/watch/title-4-2');
    await expect.poll(visible).toBe(true);
    expect((await videoState(browser)).paused).toBe(false);
    await expect(screen.getByTestId('player-close')).not.toBeFocused();
    await expect.poll(visible).toBe(false);
    await page.keyboard.press('i');
    await expect(screen.getByTestId('player-info')).toBeVisible();
    await page.keyboard.press('i');
    await expect(screen.getByTestId('player-info')).toBeHidden();

    await page.evaluate(() => document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'MediaPause', bubbles: true, cancelable: true }),
    ));
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
  } finally {
    await app.open('/vela/');
    expect(await browser.evaluate(async ({ path, saved }) => (await fetch(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(saved),
    })).status, { path: watchPath, saved: savedWatch })).toBe(200);
  }
});

test('viewer playback choices control seeking, skip ranges and the Up Next card', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const episode = 'episode-1-3';
  const watchPath = '/__admin/download-watch/' + episode;
  const resume = await browser.evaluate(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  }, watchPath);
  const preferenceKey = 'vela.pref.player-settings.' + JSON.stringify(['ether', 'viewer-demo']);
  const preference = await browser.evaluate(key => localStorage.getItem(key), preferenceKey);
  const scrubber = screen.getByTestId('player-scrub');
  const toggle = screen.getByTestId('player-toggle');
  const pick = async (row: string, label: string) => {
    const option = choiceIn(screen, row, label);
    await option.press('Enter');
    await expect(option).toHaveAttribute('aria-checked', 'true');
  };
  const seek = async (seconds: number) => {
    await browser.mouse.move(720, 350 + seconds);
    const box = await scrubber.boundingBox();
    expect(box).not.toBeNull();
    await scrubber.tap({ position: { x: box!.width * seconds / 180, y: box!.height / 2 } });
  };
  const inRange = (from: number, to: number) => expect.poll(async () => {
    const video = await videoState(browser);
    return video.hasFrame && !video.seeking && video.position >= from && video.position < to;
  }, { timeout: 45_000 }).toBe(true);

  const selections = [
    ['Skip intro', 'Automatic'],
    ['Skip credits', 'Off'],
    ['Back step', '15 s'],
    ['Forward step', '30 s'],
    ['Up Next countdown', '20 s'],
  ] as const;
  try {
    await openSettings(screen);
    for (const [row, value] of selections) await pick(row, value);
    await leaveSettings(screen);
    await app.open('/vela/watch/' + episode + '?positionSeconds=65');
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(720, 440);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await expect.poll(() => page.getByTestId('player-toggle').evaluate(button => !button.closest('[inert]'))).toBe(true);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await openPlayerPreferences(screen);
    for (const [row, value] of selections) {
      await expect(choiceIn(screen, row, value)).toHaveAttribute('aria-checked', 'true');
    }
    await screen.getByTestId('player-more-button').tap();

    const back = screen.getByTestId('player-back-10');
    const forward = screen.getByTestId('player-forward-10');
    await expect(back).toHaveAttribute('aria-label', 'Back 15 seconds');
    await expect(forward).toHaveAttribute('aria-label', 'Forward 30 seconds');
    const pausedAt = (await videoState(browser)).position;
    await back.tap();
    await inRange(pausedAt - 15.5, pausedAt - 14.5);
    await scrubber.press('ArrowRight');
    await inRange(pausedAt + 14.5, pausedAt + 15.5);

    await toggle.press('Enter');
    await seek(145);
    await inRange(143, 150);
    await expect(screen.getByTestId('player-skip-credits')).toBeHidden();

    await openPlayerPreferences(screen);
    await pick('Skip credits', 'Automatic');
    await screen.getByTestId('player-more-button').tap();
    await inRange(155, 161);

    await seek(10);
    await inRange(25, 32);
    await seek(10);
    await inRange(9, 16);
    await expect(screen.getByTestId('player-skip-intro')).toBeHidden();

    await seek(167);
    await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light', { timeout: 45_000 });
    await expect(screen.getByTestId('player-up-next-seconds')).toHaveText(/^Starts in (?:1[1-9]|20) s$/);
    await screen.getByRole('button', 'Keep watching').tap();
    await expect(screen.getByTestId('player-up-next')).toBeHidden();
    await app.open('/vela/');
    await openSettings(screen);
    await expect(choiceIn(screen, 'Skip credits', 'Automatic')).toHaveAttribute('aria-checked', 'true');
    await leaveSettings(screen);
  } finally {
    try {
      await app.open('/vela/');
    } finally {
      expect(await browser.evaluate(async ({ watchPath, resume, preferenceKey, preference }) => {
        if (preference === null) localStorage.removeItem(preferenceKey);
        else localStorage.setItem(preferenceKey, preference);
        return (await fetch(watchPath, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(resume),
        })).status;
      }, { watchPath, resume, preferenceKey, preference })).toBe(200);
    }
  }
});
