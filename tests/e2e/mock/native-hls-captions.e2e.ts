import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

test('native HLS caption choices start Off and control the browser text track', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  test.skip(!await browser.evaluate(() => !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl')),
    'Requires a browser with native HLS');
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const sidecar = origin + '/__admin/sidecar';
  const faults = origin + '/__admin/faults';
  const watch = origin + '/__admin/download-watch/title-1-1';
  const savedSidecar = await (await fetch(sidecar)).json();
  const { imageSubtitleWindows } = await (await fetch(faults)).json();
  const savedWatch = await (await fetch(watch)).json();
  const write = async (url: string, value: unknown, method = 'POST') => {
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    expect(response.status).toBe(200);
  };
  await page.addInitScript(() => {
    for (const name of ['VideoDecoder', 'MediaSource', 'ManagedMediaSource'])
      Object.defineProperty(window, name, { value: undefined, configurable: true });
  });
  try {
    await write(faults, { imageSubtitleWindows: true });
    await write(sidecar, { enabled: true, selected: false, pathId: 'transcode', windowed: false });
    await app.open('/vela/watch/title-1-1?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    // Inject at the native TextTrack boundary rather than depending on the WebKit runner's CEA decoder.
    const video = page.getByTestId('watch-stage').locator('video');
    await video.evaluate((element: HTMLVideoElement) => {
      const track = element.addTextTrack('captions', 'CC1', 'en');
      track.mode = 'showing';
      track.addCue(new VTTCue(0, 1000, 'Native HLS caption fixture'));
      const text = element.addTextTrack('subtitles', 'HLS text', 'es');
      text.mode = 'showing';
      text.addCue(new VTTCue(0, 1000, 'Native HLS WebVTT fixture'));
    });
    const read = (label = 'CC1') => video.evaluate((element: HTMLVideoElement, label) => {
      const track = Array.from(element.textTracks).find(candidate => candidate.label === label);
      return { mode: track?.mode, active: track?.activeCues?.length ?? 0 };
    }, label);
    const button = screen.getByTestId('player-cc-button');
    const off = screen.getByTestId('player-cc-off');
    const caption = screen.getByRole('radio', 'English, CC', { exact: true });
    await button.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    await expect.poll(read).toEqual({ mode: 'disabled', active: 0 });
    await expect(screen.getByRole('radio', 'sidecar, English · WebVTT', { exact: true })).toBeVisible();
    await expect.poll(() => page.getByRole('radio', { name: /signs and songs/i }).isVisible()).toBe(true);
    await caption.press('Enter');
    await expect(caption).toHaveAttribute('aria-checked', 'true');
    await expect.poll(read).toEqual({ mode: 'showing', active: 1 });
    await app.screenshot('native-hls-caption-selected');
    const nativeText = page.getByRole('radio', { name: /HLS text/ });
    await expect.poll(() => read('HLS text')).toEqual({ mode: 'disabled', active: 0 });
    await nativeText.press('Enter');
    await expect.poll(() => nativeText.getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => read('HLS text')).toEqual({ mode: 'showing', active: 1 });
    await expect.poll(() => page.getByRole('radiogroup', { name: /^Subtitle delay/ }).count()).toBe(0);
    await off.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => read('HLS text')).toEqual({ mode: 'disabled', active: 0 });
    await expect.poll(read).toEqual({ mode: 'disabled', active: 0 });
  } finally {
    await app.open('/vela/');
    await write(faults, { imageSubtitleWindows });
    await write(sidecar, savedSidecar);
    await write(watch, savedWatch, 'PUT');
  }
});
