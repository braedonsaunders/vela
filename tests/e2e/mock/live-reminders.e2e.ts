import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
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
