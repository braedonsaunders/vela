import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';
import { choiceIn, leaveSettings, openSettings, openPlayerPreferences } from './settings-controls';

test('recap and preview use their own skip choices and leave Up Next at final credits', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const episode = 'episode-1-3';
  const watchPath = '/__admin/download-watch/' + episode;
  const preferenceKey = 'vela.pref.player-settings.' + JSON.stringify(['ether', 'viewer-demo']);
  const { resume, preference } = await browser.evaluate(async ({ watchPath, preferenceKey }) => {
    const response = await fetch(watchPath);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return { resume: await response.json(), preference: localStorage.getItem(preferenceKey) };
  }, { watchPath, preferenceKey });
  const recap = screen.getByTestId('player-skip-recap');
  const preview = screen.getByTestId('player-skip-preview');
  const scrubber = screen.getByTestId('player-scrub');
  const toggle = screen.getByTestId('player-toggle');
  const pick = async (label: string, mode: string) => {
    const option = choiceIn(screen, label, mode);
    await option.press('Enter');
    await expect(option).toHaveAttribute('aria-checked', 'true');
  };
  const seek = async (seconds: number) => {
    await browser.mouse.move(720, 350 + seconds);
    const box = await scrubber.boundingBox();
    if (!box) throw new Error('No playback scrubber');
    await scrubber.tap({ position: { x: box.width * seconds / 180, y: box.height / 2 } });
  };
  const inRange = (from: number, to: number) => expect.poll(async () => {
    const video = await videoState(browser);
    return video.hasFrame && !video.seeking && video.position >= from && video.position < to;
  }, { timeout: 45_000 }).toBe(true);

  try {
    await openSettings(screen);
    await expect(choiceIn(screen, 'Skip recap', 'Button')).toHaveAttribute('aria-checked', 'true');
    await pick('Skip preview', 'Off');
    await leaveSettings(screen);

    await app.open('/vela/watch/' + episode + '?positionSeconds=34');
    await waitForVideoPlayback(browser, screen);
    await expect(recap).toHaveAttribute('aria-label', 'Skip recap');
    await recap.tap();
    await inRange(50, 57);

    await browser.mouse.move(720, 440);
    await openPlayerPreferences(screen);
    await expect(choiceIn(screen, 'Skip preview', 'Off')).toHaveAttribute('aria-checked', 'true');
    await pick('Skip recap', 'Automatic');
    await screen.getByTestId('player-more-button').tap();
    await seek(36);
    await inRange(50, 57);
    await seek(36);
    await inRange(35, 43);
    await expect(recap).toBeHidden();

    await seek(166);
    await expect(screen.getByTestId('player-up-next-title')).toHaveText('A Distant Light');
    await screen.getByRole('button', 'Keep watching').tap();
    await expect(screen.getByTestId('player-up-next')).toBeHidden();

    await browser.mouse.move(720, 440);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await seek(174);
    await inRange(173, 177);
    await expect(preview).toBeHidden();
    await openPlayerPreferences(screen);
    await pick('Skip preview', 'Button');
    await screen.getByTestId('player-more-button').tap();
    await expect(preview).toHaveAttribute('aria-label', 'Skip preview');
    await preview.tap();
    await inRange(178, 180);

    await app.open('/vela/');
    await openSettings(screen);
    await expect(choiceIn(screen, 'Skip recap', 'Automatic')).toHaveAttribute('aria-checked', 'true');
    await expect(choiceIn(screen, 'Skip preview', 'Button')).toHaveAttribute('aria-checked', 'true');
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
