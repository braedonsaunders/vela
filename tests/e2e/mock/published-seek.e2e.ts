import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { PlaybackPlan, PlayerObservation, SessionCommand, SessionSnapshot } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

type Seek = Extract<SessionCommand, { kind: 'seek' }>;

for (const evicted of [false, true]) {
  test(evicted ? 'an evicted published seek retries with a new key' : 'a published seek beyond the buffer retains the stream and observation clock', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const origin = new URL(await browser.url()).origin;
    const page = runningBrowserPage(origin);
    const title = 'title-1-1';
    const watch = origin + '/__admin/download-watch/' + title;
    const sidecar = origin + '/__admin/sidecar';
    const faults = origin + '/__admin/faults';
    const savedWatch = await (await fetch(watch)).text();
    const savedSidecar = await (await fetch(sidecar)).text();
    const saved = await (await fetch(faults)).json();
    const write = (url: string, body: string, method = 'POST') =>
      fetch(url, { method, body, headers: { 'Content-Type': 'application/json' } });
    const observations: PlayerObservation[] = [];
    const seeks: { command: Seek; status?: number; reply?: PlaybackPlan; watermark: number }[] = [];
    let snapshot: SessionSnapshot | undefined;
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/observations')) observations.push(request.postDataJSON());
      if (path.endsWith('/commands') && request.postDataJSON()?.kind === 'seek') {
        seeks.push({ command: request.postDataJSON(), watermark: Math.max(0, ...observations.map(o => o.sequence)) });
      }
    });
    page.on('response', async response => {
      const path = new URL(response.url()).pathname;
      const request = response.request();
      if (request.method() === 'GET' && response.ok() && /\/sessions\/[^/]+$/.test(path)) snapshot = await response.json();
      if (request.method() === 'POST' && path.endsWith('/commands') && request.postDataJSON()?.kind === 'seek') {
        const entry = seeks.find(seek => seek.command.idempotencyKey === request.postDataJSON().idempotencyKey);
        if (entry) {
          entry.status = response.status();
          if (response.ok()) entry.reply = await response.json();
        }
      }
    });
    try {
      expect((await write(faults, JSON.stringify({ publishedSeek: true, publishedSeekEvictsOnce: evicted }))).status).toBe(200);
      expect((await write(sidecar, JSON.stringify({ enabled: true, selected: false, pathId: 'remux' }))).status).toBe(200);
      await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
      await app.open('/vela/watch/' + title + '?positionSeconds=10');
      await waitForVideoPlayback(browser, screen);
      await expect.poll(() => snapshot?.plan.publishedSeek).toBe(true);
      await expect.poll(() => observations.length).toBeGreaterThan(0);
      const before = snapshot!.plan;
      const scrubber = page.getByTestId('player-scrub');
      const box = await scrubber.boundingBox();
      if (!box) throw new Error('Playback scrubber is unavailable');
      const target = 130;
      const duration = Number(await scrubber.getAttribute('aria-valuemax'));
      const video = page.locator('[data-testid="watch-stage"] video').first();
      const probe = await video.evaluateHandle((element, seekAt) => {
        const media = element as HTMLVideoElement;
        const sample = { media, src: media.currentSrc, reopens: 0, wasBuffered: false };
        sample.wasBuffered = Array.from({ length: media.buffered.length }, (_, i) => i)
          .some(i => seekAt >= media.buffered.start(i) && seekAt < media.buffered.end(i));
        media.addEventListener('loadstart', () => sample.reopens++);
        return sample;
      }, target);
      expect(await probe.evaluate(proof => proof.wasBuffered)).toBe(false);
      const stream = await probe.evaluate(proof => proof.src);
      await page.mouse.move(box.x + box.width * target / duration, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => seeks.at(-1)?.reply?.seekGeneration, { timeout: 45_000 })
        .toBe(before.seekGeneration + (evicted ? 1 : 0));
      expect(seeks).toHaveLength(evicted ? 2 : 1);
      expect(seeks[0]!.command.reusePublishedOutput).toEqual({ throughObservationSequence: seeks[0]!.watermark });
      if (evicted) {
        expect(seeks[0]!.status).toBe(409);
        expect(seeks[1]!.command.reusePublishedOutput).toBeUndefined();
        expect(seeks[1]!.command.idempotencyKey).not.toBe(seeks[0]!.command.idempotencyKey);
      } else {
        const after = seeks[0]!.reply!;
        expect(after).toMatchObject({ sessionId: before.sessionId, sourceGeneration: before.sourceGeneration,
          seekGeneration: before.seekGeneration, selectedPathId: before.selectedPathId });
        expect(after.paths.find(path => path.id === after.selectedPathId)?.url)
          .toBe(before.paths.find(path => path.id === before.selectedPathId)?.url);
      }
      await expect.poll(() => observations.some(o => o.sequence > seeks[0]!.watermark &&
        o.seekGeneration === seeks.at(-1)!.reply!.seekGeneration && o.positionSeconds > target - 2 &&
        o.positionSeconds < target + 8 && o.state === 'playing'), { timeout: 45_000 }).toBe(true);
      if (!evicted) {
        expect(observations.find(o => o.sequence > seeks[0]!.watermark &&
          o.positionSeconds === seeks[0]!.reply!.positionSeconds)).toMatchObject({ state: 'buffering' });
        expect(await probe.evaluate(proof => ({
          reopens: proof.reopens, src: proof.media.currentSrc, connected: proof.media.isConnected,
        }))).toEqual({ reopens: 0, src: stream, connected: true });
      }
    } finally {
      try { await app.open('/vela/'); } finally {
        expect((await write(faults, JSON.stringify({ publishedSeek: saved.publishedSeek,
          publishedSeekEvictsOnce: saved.publishedSeekEvictsOnce }))).status).toBe(200);
        expect((await write(sidecar, savedSidecar)).status).toBe(200);
        expect((await write(watch, savedWatch, 'PUT')).status).toBe(200);
      }
    }
  });
}
