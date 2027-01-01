import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import type { PlaybackPlan } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { recoveryStart, videoState, waitForVideoPlayback, waitForVideoReady } from './player-ready';
import { signInMockViewer } from './sign-in';
import { tuneGuideIn } from './guide-preview';

const playbackRoute = /\/vela\/v0\/playback$/;

async function holdTune(page: ReturnType<typeof runningBrowserPage>, channel: string, checkStarting: () => Promise<void>) {
  const release = Promise.withResolvers<void>();
  const pending: Promise<void>[] = [];
  const intercept: Parameters<typeof page.route>[1] = route => {
    const request = route.request();
    if (request.method() !== 'POST' || request.postDataJSON()?.channelId !== channel) return route.fallback();
    const forwarded = release.promise.then(() => route.fallback());
    pending.push(forwarded);
    return forwarded;
  };
  await page.route(playbackRoute, intercept);
  try {
    await checkStarting();
  } finally {
    release.resolve();
    try {
      await Promise.all(pending);
    } finally {
      await page.unroute(playbackRoute, intercept);
    }
  }
}

async function guideFixture(page: ReturnType<typeof runningBrowserPage>, gap: boolean, handoff = false) {
  const programmeStartMinute = Math.floor(Date.now() / 60_000) - 30;
  const set = async (epoch: number, gap: boolean, liveHandoffFixture: boolean) => {
    const ok = await page.evaluate(async fixture => (await fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fixture),
    })).ok, { guideMidnightEpochMinute: epoch, guideFirstChannelGap: gap, liveHandoffFixture });
    expect(ok).toBe(true);
  };
  await set(programmeStartMinute, gap, handoff);
  return { programmeStart: programmeStartMinute * 60_000, reset: () => set(0, false, false) };
}

describe('Live TV catch-up release gate', () => {
  test('a muted guide preview plays through Watch live and Back on one session', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const starts: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/v0/playback')) return;
      const body = request.postDataJSON();
      if (typeof body?.channelId === 'string' && !recoveryStart(body)) starts.push(body.channelId);
    });
    const { reset } = await guideFixture(page, false);
    try {
      await app.open('/vela/live');
      await waitForLaunchDismissal(screen);
      await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/live');
      const picture = screen.getByTestId('live-preview-playing');
      await tuneGuideIn(page);
      await expect(picture).toBeVisible({ timeout: 45_000 });
      expect(starts).toEqual(['channel-1']);
      const previewMute = screen.getByRole('button', 'Unmute preview');
      await expect(previewMute).toBeVisible({ timeout: 45_000 });
      const watchBounds = await page.getByTestId('guide-tile').boundingBox();
      const muteBounds = await page.getByTestId('guide-preview-mute').boundingBox();
      expect(watchBounds).not.toBeNull();
      expect(muteBounds).not.toBeNull();
      expect(watchBounds!.x + watchBounds!.width).toBeLessThanOrEqual(muteBounds!.x + 1);
      await previewMute.tap();
      await screen.getByRole('button', 'Mute preview').tap();
      await expect(previewMute).toBeVisible();
      const firstMuteLabel = await page.evaluateHandle(() => ({ label: new Promise<string>(resolve => {
        const observer = new MutationObserver(() => {
          const label = document.querySelector('[data-testid="player-mute"]')?.getAttribute('aria-label');
          if (!label) return;
          observer.disconnect();
          resolve(label);
        });
        observer.observe(document.body, { subtree: true, attributes: true, childList: true });
      }) }));
      await screen.getByTestId('guide-tile').tap();
      const guideSection = screen.getByTestId('section-live:live');
      await expect(guideSection).toBeHidden();
      const mute = screen.getByTestId('player-mute');
      await expect(mute).toHaveAttribute('aria-label', 'Unmute');
      expect(starts).toEqual(['channel-1']);
      expect(await firstMuteLabel.evaluate(result => result.label)).toBe('Unmute');
      await firstMuteLabel.dispose();
      // Either the native video surface or the canvas renderer can present this
      // stream. The watch chrome reports the engine's position for both.
      const scrubber = page.getByTestId('player-scrub');
      await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Pause');
      await expect(screen.getByTestId('player-scrub')).toBeEnabled();
      const position = async () => Number(await scrubber.getAttribute('aria-valuenow'));
      // The scrubber's value is seconds from the rewind window's start. On a full,
      // sliding window that value stands still at the edge (the window moves with the
      // picture), so what proves a live-edge join is the distance to the window's end.
      const behindEdge = async () => Number(await scrubber.getAttribute('aria-valuemax')) - await position();
      await expect.poll(behindEdge, { timeout: 45_000 }).toBeLessThan(30);
      // Near the edge is not enough: a frozen picture sits there too. The picture must
      // move, on the video's absolute clock or as the window's end itself advances.
      const pictureAt = (await videoState(browser)).position;
      const edgeAt = Number(await scrubber.getAttribute('aria-valuemax'));
      await expect.poll(async () => (await videoState(browser)).position > pictureAt
        || Number(await scrubber.getAttribute('aria-valuemax')) > edgeAt, { timeout: 45_000 }).toBe(true);
      await browser.mouse.move(720, 440);
      await expect(mute).toHaveAttribute('aria-label', 'Unmute');
      await app.screenshot('guide-preview-muted-fullscreen');
      await screen.getByTestId('player-close').tap();
      await expect(screen.getByTestId('watch-stage')).toBeHidden();
      await expect(guideSection).toBeVisible();
      await expect(picture).toBeVisible({ timeout: 45_000 });
      await expect(previewMute).toBeVisible();
      expect(starts).toEqual(['channel-1']);
      await app.open('/vela/');
    } finally {
      await reset();
    }
  });

  test('a guide gap moves the hero and preview to the next airing channel', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const { reset } = await guideFixture(page, true);
    try {
      await app.open('/vela/live');
      const hero = page.getByRole('region', { name: 'Selected programme' });
      await expect.poll(() => hero.getByRole('heading').innerText()).toBe('Midnight programme 2');
      const tile = screen.getByTestId('guide-tile');
      await tuneGuideIn(page, 'Field & Forest');
      await expect(tile).toHaveAttribute('aria-label', 'Watch Field & Forest');
      await expect(screen.getByTestId('live-preview-playing')).toBeVisible();
      await screen.getByTestId('guide-watch').tap();
      await expect(screen.getByTestId('player-close')).toBeVisible();
      expect(new URL(await browser.url()).pathname).toBe('/vela/watch/channel-2');
      await screen.getByTestId('player-close').tap();
      await expect.poll(() => hero.getByRole('heading').innerText()).toBe('Midnight programme 2');
      await expect(tile).toHaveAttribute('aria-label', 'Watch Field & Forest');
    } finally {
      await app.open('/vela/');
      await reset();
    }
  });

  for (const [name, explicitMute] of [
    ['Watch live carries an explicit preview mute to another channel and Back restores focus', true],
    ['Watch live opens another channel unmuted from a default-muted preview', false],
  ] as const) {
    test(name, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      // Model a browser that presents the preview but still reports zero frame statistics.
      await page.addInitScript(() => {
        const quality = HTMLVideoElement.prototype.getVideoPlaybackQuality;
        HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
          const root = this.getRootNode();
          if (root instanceof ShadowRoot && root.host.closest('[data-testid="live-preview-picture"]')) {
            return { creationTime: performance.now(), corruptedVideoFrames: 0, droppedVideoFrames: 0, totalVideoFrames: 0 };
          }
          return quality.call(this);
        };
      });
      const starts: string[] = [];
      page.on('request', request => {
        if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/v0/playback')) return;
        const body = request.postDataJSON();
        if (typeof body?.channelId === 'string' && !recoveryStart(body)) starts.push(body.channelId);
      });
      // Both channels need an airing programme throughout the preview and tune.
      const { programmeStart, reset } = await guideFixture(page, false, true);
      try {
        await app.open('/vela/live');
        await waitForLaunchDismissal(screen);
        await expect.poll(() => new URL(page.url()).pathname).toBe('/vela/live');
        await tuneGuideIn(page);
        await expect(screen.getByTestId('live-preview-playing')).toBeVisible({ timeout: 45_000 });
        await expect(screen.getByRole('button', 'Unmute preview')).toBeVisible();
        if (explicitMute) {
          await screen.getByRole('button', 'Unmute preview').tap();
          await screen.getByRole('button', 'Mute preview').tap();
          await expect(screen.getByRole('button', 'Unmute preview')).toBeVisible();
        }
        // The previous on-demand watch left the browser's sound preference muted.
        await page.evaluate(() => {
          localStorage.setItem('vela.player.muted', 'true');
          localStorage.setItem('vela.player.volume', '0');
          Reflect.set(globalThis, Symbol.for('vela.e2e.reportMediaMute'), true);
        });
        expect(starts).toEqual(['channel-1']);
        const channel = 'channel-2';
        const programmeId = `${channel}:${programmeStart}`;
        const cell = page.getByTestId(`guide-programme-${channel}|${encodeURIComponent(programmeId)}`);
        const mute = screen.getByTestId('player-mute');
        const label = explicitMute ? 'Unmute' : 'Mute';
        // The highlight alone leaves the picture where it is.
        await cell.focus();
        await expect.poll(() => page.getByRole('region', { name: 'Selected programme' }).getByRole('heading').innerText())
          .toBe('Midnight programme 2');
        expect(starts).toEqual(['channel-1']);
        await holdTune(page, channel, async () => {
          await screen.getByTestId('guide-watch').tap();
          await expect.poll(() => starts).toEqual(['channel-1', channel]);
          await expect(screen.getByTestId('player-delivery')).toHaveCount(0);
          await expect(mute).toHaveAttribute('aria-label', label);
          await app.screenshot(explicitMute ? 'guide-other-channel-muted-starting' : 'guide-other-channel-unmuted-starting');
        });
        await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Pause');
        await expect(screen.getByTestId('player-scrub')).toBeEnabled();
        await expect.poll(async () => (await videoState(browser)).hasFrame).toBe(true);
        const start = (await videoState(browser)).position;
        await expect.poll(async () => (await videoState(browser)).position, { timeout: 45_000 }).toBeGreaterThan(start);
        await expect.poll(async () => (await videoState(browser)).muted).toBe(explicitMute);
        expect((await videoState(browser)).volume).toBe(1);
        await browser.mouse.move(720, 440);
        await expect(mute).toHaveAttribute('aria-label', label);
        expect(await page.evaluate(() => localStorage.getItem('vela.player.muted'))).toBe('true');
        expect(await page.evaluate(() => localStorage.getItem('vela.player.volume'))).toBe('0');
        await screen.getByTestId('player-close').tap();
        await expect(screen.getByTestId('watch-stage')).toBeHidden();
        const heading = page.getByRole('region', { name: 'Selected programme' }).getByRole('heading');
        await expect.poll(() => heading.innerText()).toBe('Midnight programme 2');
        await expect.poll(() => cell.evaluate(node => node === document.activeElement)).toBe(true);
        expect(starts).toEqual(['channel-1', channel]);
      } finally {
        try { await app.open('/vela/'); }
        finally { await reset(); }
      }
    });
  }

  test('mute stays visible while Next and Previous channel are starting', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/watch/channel-1?kind=channel');
    await waitForVideoPlayback(browser, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const mute = screen.getByTestId('player-mute');
    const status = screen.getByTestId('player-status');
    await browser.mouse.move(720, 440);
    // The muted browser fixture starts muted without a viewer command.
    await expect(mute).toHaveAttribute('aria-label', 'Unmute');
    try {
      for (const [button, channel, name] of [
        ['player-channel-down', 'channel-2', 'next'],
        ['player-channel-up', 'channel-1', 'previous'],
      ] as const) {
        await mute.tap();
        await expect(mute).toHaveAttribute('aria-label', 'Mute');
        if (name === 'next') await mute.tap();
        const label = name === 'next' ? 'Unmute' : 'Mute';
        await expect(mute).toHaveAttribute('aria-label', label);
        await holdTune(page, channel, async () => {
          const starting = page.waitForRequest(request => playbackRoute.test(new URL(request.url()).pathname)
            && request.method() === 'POST' && request.postDataJSON().channelId === channel);
          await browser.mouse.move(730, 450);
          await screen.getByTestId(button).tap();
          await starting;
          await expect(status).toBeVisible();
          await expect(screen.getByTestId('player-delivery')).toHaveCount(0);
          await expect(mute).toHaveAttribute('aria-label', label);
          await app.screenshot(`live-mute-${name}-starting`);
        });
        await waitForVideoPlayback(browser, screen);
        await browser.mouse.move(720, 440);
        await expect(mute).toHaveAttribute('aria-label', label);
      }
    } finally {
      await app.open('/vela/');
    }
  });

  test('Go live keeps the retuned session when a retiring archive observation returns 404', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const setFixture = (enabled: boolean) => browser.evaluate(value => fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ catchUpFixture: value }),
    }).then(reply => reply.ok), enabled);
    expect(await setFixture(true)).toBe(true);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const observations = /\/vela\/v0\/sessions\/[^/]+\/observations$/;
    const commands = /\/vela\/v0\/sessions\/[^/]+\/commands$/;
    const oldObservation = Promise.withResolvers<void>();
    const retireArchive = Promise.withResolvers<void>();
    const archiveRetired = Promise.withResolvers<void>();
    const seen: { kind: string; sourceGeneration: number; seekGeneration: number }[] = [];
    let heldObservation = false;
    try {
      const programme = await browser.evaluate(async () => {
        const guide = await fetch('/__admin/catch-up-fixture').then(reply => reply.json()) as { id: string }[];
        return guide[1]!.id;
      });
      await app.open(`/vela/watch/${encodeURIComponent(programme)}?kind=programme&channelId=channel-1&from=start`);
      await waitForVideoPlayback(browser, screen);
      await page.route(observations, async route => {
        if (heldObservation) return route.continue();
        heldObservation = true;
        oldObservation.resolve();
        await retireArchive.promise;
        try {
          await route.fulfill({ status: 404, json: {
            error: { class: 'not-found', code: 'not_found', message: 'Archive tune replaced', retry: { allowed: false } },
          } });
        } finally {
          archiveRetired.resolve();
        }
      });
      await page.route(commands, async route => {
        const command = route.request().postDataJSON() as typeof seen[number];
        seen.push(command);
        if (command.kind === 'goLive') {
          retireArchive.resolve();
          await archiveRetired.promise;
        }
        await route.continue();
      });
      await oldObservation.promise;
      await browser.mouse.move(720, 440);
      const reply = page.waitForResponse(response => commands.test(new URL(response.url()).pathname)
        && response.request().postDataJSON().kind === 'goLive');
      await screen.getByTestId('player-go-live').tap();
      const response = await reply;
      expect(response.status()).toBe(200);
      const live = await response.json() as PlaybackPlan;
      expect(live.positionSeconds).toBe(live.live?.liveEdgeSeconds!);
      expect(live.catchUp).toBeUndefined();
      await expect(screen.getByTestId('player-live-mark')).toBeVisible();
      await waitForVideoPlayback(browser, screen);
      const toggle = screen.getByTestId('player-toggle');
      await browser.mouse.move(730, 450);
      await toggle.tap();
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      expect(seen).toMatchObject([
        { kind: 'goLive', sourceGeneration: live.sourceGeneration - 1, seekGeneration: live.seekGeneration - 1 },
        { kind: 'pause', sourceGeneration: live.sourceGeneration, seekGeneration: live.seekGeneration },
      ]);
    } finally {
      retireArchive.resolve();
      await page.unrouteAll({ behavior: 'wait' });
      await app.open('/vela/');
      expect(await setFixture(false)).toBe(true);
    }
  });

  test('the guide replays an archive and Start over can pause, rewind and return live', async ({ app, browser, screen }) => {
    // Full navigations rotate the grant. Give each repetition its own grant.
    await signInMockViewer(app, screen);
    const guide = await browser.evaluate(async () => {
      const flags = await fetch('/__admin/faults', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ catchUpFixture: true }),
      }).then(reply => reply.json()) as { catchUpFixture: boolean };
      const programmes = await fetch('/__admin/catch-up-fixture').then(reply => reply.json()) as { id: string; start: string; end: string }[];
      return { ...flags, programmes };
    });
    const commands: string[] = [];
    const starts: string[] = [];
    const seekPositions: number[] = [];
    const recoveryStarts: { channelId?: string; programmeId?: string; startAt?: string; durationSeconds?: number; from?: string }[] = [];
    const seeksBySession = new Map<string, number[]>();
    const firstPlaying = new Map<string, number>();
    let observedSession = '';
    let observedPosition = 0;
    const playbackRoute = /\/vela\/v0\/playback$/;
    await browser.route(playbackRoute, route => {
      const body = JSON.parse(route.request.postData ?? '{}') as typeof recoveryStarts[number];
      recoveryStarts.push(body);
      if (body.from) starts.push(body.from);
      return route.continue();
    });
    let pausedReports = 0;
    const sessionRoute = /\/vela\/v0\/sessions\/[^/]+\/(commands|observations)$/;
    await browser.route(sessionRoute, route => {
      const body = JSON.parse(route.request.postData ?? '{}') as { kind?: string; state?: string; positionSeconds?: number; sourceGeneration?: number; seekGeneration?: number };
      if (body.kind) commands.push(body.kind);
      const sessionId = new URL(route.request.url).pathname.split('/').at(-2)!;
      if (body.kind === 'seek' && body.positionSeconds !== undefined) {
        seekPositions.push(body.positionSeconds);
        seeksBySession.set(sessionId, [...(seeksBySession.get(sessionId) ?? []), body.positionSeconds]);
      }
      if (body.state === 'playing' || body.state === 'paused') {
        observedSession = sessionId;
        observedPosition = body.positionSeconds ?? 0;
      }
      if (body.state === 'playing' && body.positionSeconds !== undefined) {
        const generation = `${sessionId}/${body.sourceGeneration}/${body.seekGeneration}`;
        if (!firstPlaying.has(generation)) firstPlaying.set(generation, body.positionSeconds);
      }
      if (body.state === 'paused') pausedReports++;
      return route.continue();
    });
    const follows = new Map<string, number>();
    const eventsRoute = /\/vela\/v0\/sessions\/[^/]+\/events(?:\?|$)/;
    await browser.route(eventsRoute, route => {
      const id = new URL(route.request.url).pathname.split('/').at(-2)!;
      follows.set(id, (follows.get(id) ?? 0) + 1);
      return route.continue();
    });
    const openProgramme = async (programme: { id: string; start: string }) => {
      const at = new Date(Date.parse(programme.start) + 5 * 60_000).toISOString();
      await app.open('/vela/live?' + new URLSearchParams({ ch: 'channel-1', prog: programme.id, at }));
    };
    const stage = screen.getByTestId('player-stage-input');
    const close = screen.getByTestId('player-close');
    const toggle = screen.getByTestId('player-toggle');
    const timeline = screen.getByTestId('player-live-timeline');
    const goLive = screen.getByTestId('player-go-live');
    const openLiveAtEdge = async () => {
      observedSession = '';
      observedPosition = 0;
      await app.open('/vela/watch/channel-1?kind=channel');
      await waitForVideoPlayback(browser, screen);
      await expect.poll(async () => (await videoState(browser)).position > 1100 || await goLive.isVisible()).toBe(true);
      if ((await videoState(browser)).position <= 1100) await goLive.tap();
      await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(1100);
    };
    /** Whether a playing picture is `ahead` of where it was at `since` only by what it can have played. */
    const near = (ahead: number, since: number, tolerance: number) =>
      ahead > -tolerance && ahead < tolerance + (Date.now() - since) / 1000;
    const rewindForRecovery = async () => {
      const previousSeeks = seekPositions.length;
      const at = Date.now();
      await screen.getByTestId('player-scrub').press('PageDown');
      await expect.poll(() => seekPositions.length).toBe(previousSeeks + 1);
      const position = seekPositions.at(-1)!;
      await expect.poll(() => near(observedPosition - position, at, 2)).toBe(true);
      return { position, at };
    };
    const pause = async () => {
      await waitForVideoReady(browser, screen);
      await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
      await stage.press('k');
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
    };
    const setRewindSegments = (rewindSegments: number) => browser.evaluate(async count => {
      const response = await fetch('/__admin/live-faults', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rewindSegments: count }),
      });
      return (await response.json()).rewindSegments;
    }, rewindSegments);
    const recoverWatch = async (seek: boolean, notice?: string, captureFrame = false) => {
      await expect.poll(() => observedSession).not.toBe('');
      const previous = observedSession;
      const lostAt = Date.now();
      const startsBefore = recoveryStarts.length;
      const expired = await browser.evaluate(async ({ id, captureFrame }) => {
        if (captureFrame) {
          const stage = () => document.querySelector<HTMLElement>('[data-testid="watch-stage"]');
          const findVideo = () => Array.from(stage()?.querySelectorAll('*') ?? [])
            .map(element => element.shadowRoot?.querySelector('video')).find(video => !!video);
          const previousVideo = findVideo();
          const previousSource = previousVideo?.src;
          const armed = new Set<string>();
          const arm = () => {
            const video = findVideo();
            const source = video?.src;
            if (!video || !source || source === previousSource || armed.has(source)) return;
            armed.add(source);
            // A recovery can replace the stage or retire an empty player before it presents.
            // Keep watching until the current source presents a frame.
            video.requestVideoFrameCallback((_now, frame) => {
              const currentStage = stage();
              if (!currentStage || video !== findVideo() || video.src !== source) return;
              currentStage.dataset.recoveredFrame = String(frame.mediaTime);
              observer.disconnect();
              cancelAnimationFrame(frameScan);
            });
          };
          const observer = new MutationObserver(arm);
          observer.observe(document.body, { childList: true, subtree: true });
          // The host attaches its source inside a shadow root, outside the document observer.
          const until = performance.now() + 25_000;
          let frameScan = requestAnimationFrame(function scan() {
            arm();
            if (performance.now() < until) frameScan = requestAnimationFrame(scan);
            else observer.disconnect();
          });
        }
        const response = await fetch(`/__admin/sessions/${id}/expire`, { method: 'POST' });
        return (await response.json()).expired;
      }, { id: previous, captureFrame });
      expect(expired).toBe(true);
      if (notice) await expect(screen.getByText(notice, { exact: true })).toBeVisible();
      try {
        await expect.poll(() => observedSession, { timeout: 45_000 }).not.toBe(previous);
        await waitForVideoReady(browser, screen);
      } catch (error) {
        console.info('Recovery watch state', { previous, observedSession, starts: recoveryStarts.length - startsBefore, video: await videoState(browser) });
        await app.screenshot('live-recovery-diagnostic');
        throw error;
      }
      const positions = [...new Set(seeksBySession.get(observedSession))];
      expect(positions).toHaveLength(seek ? 1 : 0);
      const [position] = positions;
      if (seek) {
        expect(position).toBeDefined();
        await expect.poll(async () => {
          const video = await videoState(browser);
          return video.hasFrame && !video.seeking && near(video.position - position!, lostAt, 5);
        }).toBe(true);
      } else expect(position).toBeUndefined();
      expect(recoveryStarts.slice(startsBefore)).toHaveLength(1);
      return { position, start: recoveryStarts.at(-1)! };
    };
    const closeWatch = async () => {
      if (!await stage.isVisible()) return;
      await browser.mouse.move(120, 120);
      await close.tap();
      await expect(stage).toBeHidden();
    };
    try {
      expect(guide.catchUpFixture).toBe(true);
      expect(guide.programmes).toHaveLength(2);
      await openProgramme(guide.programmes[0]!);
      await expect(screen.getByTestId('guide-replay')).toBeVisible({ timeout: 45_000 });
      await app.screenshot('guide-catch-up');
      await screen.getByTestId('guide-replay').tap();
      await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
      await expect(screen.getByTestId('player-scrub')).toBeVisible();
      await expect(timeline).toBeHidden();
      await pause();
      await screen.getByTestId('player-scrub').press('PageUp');
      await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(55);
      for (let step = 0; step < 3; step++) {
        const before = (await videoState(browser)).position;
        await stage.press('ArrowRight');
        await expect.poll(async () => Math.abs((await videoState(browser)).position - before - 10)).toBeLessThan(1);
      }
      const archivePosition = (await videoState(browser)).position;
      expect(Math.abs(archivePosition - 90)).toBeLessThan(5);
      await expect.poll(() => Math.abs(observedPosition - archivePosition)).toBeLessThan(1);
      const archiveSession = observedSession;
      await expect.poll(() => follows.get(archiveSession) ?? 0).toBeGreaterThan(0);
      const archiveFollows = follows.get(archiveSession)!;
      const archiveStarts = recoveryStarts.length;
      await expect.poll(() => browser.evaluate(async id => {
        const response = await fetch(`/__admin/sessions/${id}/drop-events`, { method: 'POST' });
        return (await response.json()).dropped;
      }, archiveSession)).toBe(1);
      await expect.poll(() => follows.get(archiveSession)).toBe(archiveFollows + 1);
      const reportsAfterRefollow = pausedReports;
      await expect.poll(() => pausedReports).toBeGreaterThan(reportsAfterRefollow);
      expect(observedSession).toBe(archiveSession);
      expect(Math.abs(observedPosition - archivePosition)).toBeLessThan(1);
      const held = await videoState(browser);
      expect(held.paused).toBe(true);
      expect(Math.abs(held.position - archivePosition)).toBeLessThan(1);
      expect(recoveryStarts).toHaveLength(archiveStarts);

      await stage.press('k');
      await waitForVideoPlayback(browser, screen);
      // Expire during playback, after the picture has moved beyond the last seek target.
      await expect.poll(async () => {
        const video = await videoState(browser);
        return video.hasFrame && !video.paused && !video.seeking && video.position >= archivePosition + 2;
      }).toBe(true);
      const playingAt = Date.now();
      const playingArchivePosition = (await videoState(browser)).position;
      const archiveSeek = await recoverWatch(true, undefined, true);
      const firstFrame = () => browser.evaluate(() => Number(document.querySelector<HTMLElement>('[data-testid="watch-stage"]')?.dataset.recoveredFrame ?? 0));
      await expect.poll(firstFrame).toBeGreaterThan(0);
      // The archive kept playing while the session was lost and reopened, so the recovered frame may
      // be a little ahead of the position read at the failure, never behind it.
      expect(near(await firstFrame() - playingArchivePosition, playingAt, 1)).toBe(true);
      expect(near(archiveSeek.position! - playingArchivePosition, playingAt, 1)).toBe(true);
      expect(archiveSeek.start.channelId).toBe('channel-1');
      expect(archiveSeek.start.startAt).toBe(guide.programmes[0]!.start);
      expect(archiveSeek.start.durationSeconds).toBe((Date.parse(guide.programmes[0]!.end) - Date.parse(guide.programmes[0]!.start)) / 1000);
      expect(archiveSeek.start.programmeId).toBeUndefined();
      await closeWatch();
      observedSession = '';

      await openProgramme(guide.programmes[1]!);
      await expect(screen.getByTestId('guide-start-over')).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => browser.evaluate(() => [2, 3, 5].every(channel =>
        Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="guide-programme-channel-${channel}|"]`))
          .some(cell => {
            const box = cell.getBoundingClientRect();
            return box.width > 12 && box.right > 310 && box.left < window.innerWidth && box.top < window.innerHeight;
          })))).toBe(true);
      await app.screenshot('guide-start-over');
      await screen.getByTestId('guide-start-over').tap();
      await expect(timeline).toBeVisible({ timeout: 45_000 });
      await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
      await pause();
      await expect.poll(() => pausedReports).toBeGreaterThanOrEqual(2);
      const startOverSeeks = seekPositions.length;
      await screen.getByTestId('player-scrub').press('PageUp');
      await expect.poll(() => seekPositions.length).toBe(startOverSeeks + 1);
      const startOverPosition = seekPositions.at(-1)!;
      await expect.poll(async () => Math.abs((await videoState(browser)).position - startOverPosition)).toBeLessThan(1);
      await expect.poll(() => Math.abs(observedPosition - startOverPosition)).toBeLessThan(1);
      const recoveredStartOver = await recoverWatch(true);
      expect(Math.abs(recoveredStartOver.position! - startOverPosition)).toBeLessThan(3);
      expect(recoveredStartOver.start.from).toBe('start');
      expect(recoveredStartOver.start.programmeId).toBe(guide.programmes[1]!.id);

      await recoverWatch(true);
      await expect(goLive).toHaveAttribute('aria-label', 'Go live');
      const startOverSession = observedSession;
      const startsBeforeGoLive = recoveryStarts.length;
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      const [goLiveResponse] = await Promise.all([
        page.waitForResponse(response => {
          const request = response.request();
          return new URL(response.url()).pathname === `/vela/v0/sessions/${startOverSession}/commands`
            && request.method() === 'POST' && request.postDataJSON().kind === 'goLive';
        }),
        goLive.tap(),
      ]);
      expect(goLiveResponse.status()).toBe(200);
      const livePlan = await goLiveResponse.json() as PlaybackPlan;
      expect(livePlan.channelId).toBe('channel-1');
      expect(livePlan.live?.liveEdgeSeconds).toBeDefined();
      const liveGeneration = `${startOverSession}/${livePlan.sourceGeneration}/${livePlan.seekGeneration}`;
      await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
      await expect(screen.getByTestId('player-live-mark')).toBeVisible();
      await waitForVideoPlayback(browser, screen);
      // Verify the retune plays already published media in this session, before any recovery.
      await expect.poll(() => firstPlaying.get(liveGeneration) ?? 0).toBeGreaterThan(1100);
      expect(firstPlaying.get(liveGeneration)!).toBeLessThan(livePlan.live!.liveEdgeSeconds!);
      expect(recoveryStarts).toHaveLength(startsBeforeGoLive);
      expect(observedSession).toBe(startOverSession);
      const recoveredLive = await recoverWatch(false);
      expect(recoveredLive.start.channelId).toBe('channel-1');
      expect(recoveredLive.start.programmeId).toBeUndefined();
      await expect(screen.getByTestId('player-live-mark')).toBeVisible();
      await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(1100);
      await browser.mouse.move(720, 440);
      const fromPlayer = screen.getByTestId('player-start-over');
      await expect(fromPlayer).toBeVisible();
      const previousStarts = starts.length;
      await fromPlayer.tap();
      await expect.poll(() => starts.slice(previousStarts)).toEqual(['start']);
      await waitForVideoReady(browser, screen);
      await expect(timeline).toHaveText(/Start over/);
      await expect(goLive).toBeVisible();
      await closeWatch();

      // A live channel has its own watch and restart budget.
      await openLiveAtEdge();
      await pause();
      const positionBeforeRewind = (await videoState(browser)).position;
      const sliderBeforeRewind = Number(await screen.getByTestId('player-scrub').getAttribute('aria-valuenow'));
      const seeks = commands.filter(kind => kind === 'seek').length;
      await screen.getByTestId('player-scrub').press('PageDown');
      await expect.poll(() => commands.filter(kind => kind === 'seek').length).toBe(seeks + 1);
      const requested = seekPositions.at(-1) ?? NaN;
      // The slider counts from the window's start, seek commands on the broadcast
      // clock: the window's start is the gap between the video's absolute position
      // and the slider's, both read before the rewind.
      const windowStart = positionBeforeRewind - sliderBeforeRewind;
      expect(Math.abs(sliderBeforeRewind + windowStart - requested - 60)).toBeLessThan(2);
      await expect(screen.getByTestId('player-live-edge-time')).toHaveText(/^\d{1,2}:[0-5]\d [AP]M · LIVE$/, { timeout: 45_000 });
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await expect(screen.getByTestId('player-live-status')).toHaveText(/^\d+:\d+ behind live$/);
      await expect(screen.getByTestId('player-live-mark')).toBeHidden();
      await expect(screen.getByTestId('player-start-over')).toBeHidden();
      await expect(screen.getByTestId('player-status')).toBeHidden();
      const progress = async () => {
        const video = await videoState(browser);
        return { ...video, rewind: positionBeforeRewind - video.position };
      };
      try {
        await expect.poll(async () => {
          const video = await progress();
          return video.hasFrame && video.paused && !video.seeking && Math.abs(video.position - requested) < 0.5;
        }, { timeout: 45_000 }).toBe(true);
      } catch (error) {
        console.info('Rewind picture state', { before: positionBeforeRewind, requested, ...(await progress()) });
        await app.screenshot('paused-live-rewind-diagnostic');
        throw error;
      }
      await app.screenshot('paused-live-rewind');
      await browser.setViewport({ width: 390, height: 844 });
      await expect(goLive).toBeVisible();
      await expect.poll(() => browser.evaluate(() => {
        const status = document.querySelector('[data-testid="player-live-status"]')?.getBoundingClientRect();
        const chip = document.querySelector('[data-testid="player-go-live"]');
        const scrubber = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
        const button = chip?.getBoundingClientRect();
        return !!(status && button && scrubber && button.bottom <= scrubber.top
          && button.left >= status.right && button.top <= status.top && button.bottom >= status.bottom);
      })).toBe(true);
      await app.screenshot('compact-go-live');
      const goLivesBefore = commands.filter(kind => kind === 'goLive').length;
      await goLive.tap();
      await expect(screen.getByTestId('player-status')).toBeHidden();
      await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
      await expect.poll(() => commands.filter(kind => kind === 'goLive').length).toBe(goLivesBefore + 1);
      await browser.setViewport({ width: 1440, height: 900 });

      await waitForVideoPlayback(browser, screen);
      const rewound = await rewindForRecovery();
      const recoveredTimeshift = await recoverWatch(true);
      expect(near(recoveredTimeshift.position! - rewound.position, rewound.at, 3)).toBe(true);
      expect(recoveredTimeshift.start.channelId).toBe('channel-1');
      expect(recoveredTimeshift.start.from).toBeUndefined();
      await closeWatch();
      await openLiveAtEdge();
      await rewindForRecovery();
      expect(await setRewindSegments(10)).toBe(10);
      await recoverWatch(false, 'Your position left the rewind window. You’re watching live.');
      await expect(screen.getByTestId('player-live-mark')).toBeVisible();
      expect(await setRewindSegments(0)).toBe(0);
    } finally {
      try { await closeWatch(); }
      finally {
        await browser.unroute(eventsRoute);
        await browser.unroute(sessionRoute);
        await browser.unroute(playbackRoute);
        await setRewindSegments(0);
        await browser.evaluate(async () => {
          await fetch('/__admin/faults', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ catchUpFixture: false }),
          });
          return null;
        });
      }
    }
  });
});
