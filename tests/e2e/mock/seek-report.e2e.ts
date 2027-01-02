import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

type Report = { reason: string; fromSeconds: number; toSeconds: number };

test('a channel tells the server why its picture jumped, once for each jump', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const seeks: Report[] = [];
  const record = (request: { method(): string; url(): string; postDataJSON(): unknown }) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/observations')) return;
    const { seek } = request.postDataJSON() as { seek?: Report };
    if (seek) seeks.push(seek);
  };
  page.on('request', record);
  try {
    await app.open('/vela/watch/channel-1?kind=channel');
    await waitForVideoPlayback(browser, screen);
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await browser.mouse.move(120, 120);

    // The start of the rewind window, chosen on the timeline.
    await expect(screen.getByTestId('player-scrub')).toBeEnabled();
    await screen.getByTestId('player-scrub').press('Home');
    await expect.poll(() => seeks.length).toBe(1);
    expect(seeks[0]!.reason).toBe('timeline');
    expect(seeks[0]!.fromSeconds - seeks[0]!.toSeconds).toBeGreaterThan(600);

    await browser.mouse.move(140, 140);
    await screen.getByTestId('player-go-live').tap();
    await expect.poll(() => seeks.length).toBe(2);
    expect(seeks[1]!.reason).toBe('live');
    expect(seeks[1]!.toSeconds - seeks[1]!.fromSeconds).toBeGreaterThan(600);

    // Playing on is no jump.
    await page.waitForTimeout(4000);
    expect(seeks).toHaveLength(2);
  } finally {
    page.off('request', record);
  }
});
