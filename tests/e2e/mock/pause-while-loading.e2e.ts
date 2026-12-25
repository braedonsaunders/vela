import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';
import { videoState, waitForVideoPlayback, waitForVideoReady } from './player-ready';

// While a title loaded, the button said Play and a press asked it to play once more: nobody could pause it.
test('a title can be paused while it still loads, and stays paused once its picture is there', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const title = 'title-1-1';
  const origin = new URL(await browser.url()).origin;
  const watch = origin + '/__admin/download-watch/' + title;
  const savedWatch = await (await fetch(watch)).text();
  const delay = (stallMs: number) => fetch(origin + '/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stallMs }),
  });
  const toggle = screen.getByTestId('player-toggle');
  try {
    expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'null' })).status).toBe(200);
    await app.open('/vela/title/' + title);
    await expect(screen.getByTestId('detail-play')).toBeEnabled();
    expect((await delay(8_000)).status).toBe(200);
    await screen.getByTestId('detail-play').tap();
    await expect(toggle).toBeEnabled({ timeout: 45_000 });
    await expect(toggle).toHaveAttribute('aria-label', 'Pause');
    expect((await videoState(browser)).hasFrame).toBe(false);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    expect((await delay(0)).status).toBe(200);

    await waitForVideoReady(browser, screen);
    const still = await videoState(browser);
    expect(still.paused).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect((await videoState(browser)).position).toBe(still.position);
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await waitForVideoPlayback(browser, screen);
  } finally {
    await app.open('/vela/');
    expect((await delay(0)).status).toBe(200);
    expect((await fetch(watch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: savedWatch })).status).toBe(200);
  }
});
