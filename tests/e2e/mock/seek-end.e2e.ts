import { openPlayerPreferences } from './settings-controls';
import { expect } from 'e2e';
import type { JsonValue } from '@e2e-dev/core/engine';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';
import { videoState, waitForVideoPlayback } from './player-ready';

type TailProbe = Window & { terminalSeekLead?: number };

const watchPath = '/__admin/download-watch/episode-1-3';
const admin = (browser: Browser, path: string, method = 'GET', body: JsonValue = null) =>
  browser.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, {
      method,
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as JsonValue };
  }, { path, method, body });

test('a terminal seek before the first frame returns to the show with autoplay off', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const watch = await admin(browser, watchPath);
  expect(watch.status).toBe(200);
  const autoplay = screen.getByRole('radiogroup', 'Autoplay next episode');
  const settings = async () => {
    await app.open('/vela/settings');
    await expect(autoplay).toBeVisible();
    await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
  };
  try {
    await settings();
    const off = autoplay.getByRole('radio', 'Off');
    await off.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    expect((await admin(browser, '/__admin/faults', 'POST', { endVideoOnTerminalSeek: true, stallMs: 30_000 })).status).toBe(200);

    const page = runningBrowserPage(await browser.evaluate(() => location.origin));
    await app.open('/vela/watch/episode-1-3?positionSeconds=0');
    const scrubber = screen.getByTestId('player-scrub');
    await expect(scrubber).toBeEnabled();
    await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
    expect((await videoState(browser)).hasFrame).toBe(false);
    const seeking = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname.endsWith('/commands')
      && response.request().postDataJSON()?.kind === 'seek');
    await scrubber.press('End');
    const response = await seeking;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ state: 'ended', positionSeconds: 180 });
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/show-meridian');
    await expect(screen.getByRole('heading', 'Meridian Station')).toBeVisible();
    await expect(screen.getByTestId('watch-stage')).toBeHidden();
    await app.screenshot('terminal-seek-return');
  } finally {
    try {
      await settings();
      const on = autoplay.getByRole('radio', 'On');
      await on.press('Enter');
      await expect(on).toHaveAttribute('aria-checked', 'true');
    } finally {
      expect((await admin(browser, '/__admin/faults', 'POST', { endVideoOnTerminalSeek: false, stallMs: 0 })).status).toBe(200);
      expect((await admin(browser, watchPath, 'PUT', watch.data)).status).toBe(200);
    }
  }
});

test('seeking to the end of an episode with a language version returns to the show with autoplay off', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const episode = 'episode-1-3';
  const watch = await admin(browser, watchPath);
  expect(watch.status).toBe(200);
  const more = screen.getByTestId('player-more-button');
  const autoplay = screen.getByRole('radiogroup', 'Autoplay next episode');
  const on = autoplay.getByRole('radio', 'On');
  const off = autoplay.getByRole('radio', 'Off');
  let restoreAutoplay = false;
  try {
    expect((await admin(browser, '/__admin/faults', 'POST', { audioLanguageVersions: true })).status).toBe(200);
    const origin = await browser.evaluate(() => location.origin);
    const page = runningBrowserPage(origin);
    await page.addInitScript(() => {
      // The replacement stream must have frames left to play, on either the
      // absolute MSE clock or the local clock of a native HLS attachment.
      const currentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        ...currentTime,
        set(this: HTMLMediaElement, seconds: number) {
          const lead = this.duration - seconds;
          if (this instanceof HTMLVideoElement && seconds > 0 && Math.abs(lead) < 1)
            (window as TailProbe).terminalSeekLead = lead;
          currentTime.set!.call(this, seconds);
        },
      });
    });
    const starting = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/playback') && response.ok());
    await app.open('/vela/watch/' + episode + '?positionSeconds=0');
    const plan = await (await starting).json();
    expect(plan.selectedPathId).toBe('primary');
    expect(plan.selectedVersionId).toBe('ether-slot:v1:eyJrIjoiYXV0byJ9');
    expect(plan.versions[1]).toEqual({
      id: 'ether-slot:v1:eyJrIjoibGFuZ3VhZ2UiLCJsIjoiZW5nbGlzaCJ9',
      label: 'English version', availability: 'fetch', resolution: '4K', recommended: false,
    });
    await expect(screen.getByText('S1 · E3 · Pressure Drop', { exact: true })).toBeVisible({ timeout: 45_000 });
    await waitForVideoPlayback(browser, screen);
    await browser.mouse.move(720, 440);
    await openPlayerPreferences(screen);
    await expect(autoplay).toBeVisible();
    restoreAutoplay = await on.getAttribute('aria-checked') === 'true';
    if (restoreAutoplay) await off.press('Enter');
    await expect(off).toHaveAttribute('aria-checked', 'true');
    await screen.getByTestId('player-more-button').tap();

    const scrubber = screen.getByTestId('player-scrub');
    await expect(scrubber).toHaveAttribute('aria-valuemax', '180');
    const seeking = page.waitForResponse(response => {
      const request = response.request();
      return request.method() === 'POST' && new URL(response.url()).pathname.endsWith('/commands') &&
        request.postDataJSON()?.kind === 'seek' && response.ok();
    });
    const tail = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith('/seek-tail.m3u8') && response.ok());
    await scrubber.press('End');
    const seek = await (await seeking).json();
    expect(seek.positionSeconds).toBe(180);
    expect(seek.paths[0].timelineOriginSeconds).toBe(172);
    expect(seek.selectedVersionId).toBe(plan.selectedVersionId);
    const playlist = await (await tail).text();
    expect(playlist.match(/^#EXTINF:.*$/gm)).toEqual(['#EXTINF:4.000000,', '#EXTINF:3.98,']);
    expect(playlist.trimEnd().endsWith('#EXT-X-ENDLIST')).toBe(true);
    await expect(screen.getByRole('heading', 'Meridian Station')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByTestId('watch-stage')).toBeHidden();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/title/show-meridian');
    const lead = await browser.evaluate(() => (window as TailProbe).terminalSeekLead ?? 0);
    expect(lead).toBeGreaterThan(0.05);
    expect(lead).toBeLessThan(0.5);
  } finally {
    try {
      if (restoreAutoplay && await more.isVisible()) {
        if (!(await autoplay.isVisible())) await openPlayerPreferences(screen);
        if (await on.isVisible()) await on.press('Enter');
      }
      const close = screen.getByTestId('player-close');
      if (await close.isVisible()) await close.press('Enter');
    } finally {
      await app.open('/vela/title/' + episode);
      expect((await admin(browser, '/__admin/faults', 'POST', { audioLanguageVersions: false })).status).toBe(200);
      expect((await admin(browser, watchPath, 'PUT', watch.data)).status).toBe(200);
    }
  }
});
