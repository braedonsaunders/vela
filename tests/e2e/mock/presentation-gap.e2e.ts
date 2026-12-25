import { expect } from 'e2e';
import type { JsonValue } from '@e2e-dev/core/engine';
import { test } from '@e2e-dev/web';
import { signInMockViewer } from './sign-in';

interface PresentationProbe {
  stallUntil: number;
  frames: { wall: number; media: number }[];
  visibilityChanges: number;
  videoConfigurations: number;
  restore(): void;
}

type ProbeWindow = Window & { presentationProbe: PresentationProbe };

test('original film resumes on the media clock after a visible presentation gap', async ({ app, browser, screen }) => {
  test.skip(!process.env.VELA_E2E_WEBGPU_CDP, 'Requires a WebGPU Chrome CDP session and the player asset payload');
  await signInMockViewer(app, screen);
  const title = 'title-1-1';
  const watchPath = '/__admin/download-watch/' + title;
  const admin = (path: string, method = 'GET', body: JsonValue = null) => browser.evaluate(async ({ path, body, method }) => {
    const response = await fetch(path, {
      method,
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as JsonValue };
  }, { path, body, method });
  const watch = await admin(watchPath);
  const sidecar = await admin('/__admin/sidecar');
  expect(watch.status).toBe(200);
  expect(sidecar.status).toBe(200);
  try {
    expect((await admin('/__admin/sidecar', 'POST', { enabled: true, selected: false, pathId: 'direct' })).status).toBe(200);
    await app.open('/vela/watch/' + title + '?positionSeconds=0');
    await expect(screen.getByRole('button', 'Close player')).toBeVisible({ timeout: 45_000 });
    await browser.evaluate(() => {
      const state = window as unknown as ProbeWindow;
      const requestFrame = window.requestAnimationFrame;
      const cancelFrame = window.cancelAnimationFrame;
      const importTexture = GPUDevice.prototype.importExternalTexture;
      const configureVideo = VideoDecoder.prototype.configure;
      const pending = new Map<number, number>();
      const visibility = () => probe.visibilityChanges++;
      const probe: PresentationProbe = state.presentationProbe = {
        stallUntil: 0,
        frames: [],
        visibilityChanges: 0,
        videoConfigurations: 0,
        restore() {
          window.requestAnimationFrame = requestFrame;
          window.cancelAnimationFrame = cancelFrame;
          GPUDevice.prototype.importExternalTexture = importTexture;
          VideoDecoder.prototype.configure = configureVideo;
          document.removeEventListener('visibilitychange', visibility);
        },
      };
      document.addEventListener('visibilitychange', visibility);
      VideoDecoder.prototype.configure = function (config) {
        configureVideo.call(this, config);
        probe.videoConfigurations++;
      };
      // Observe textures imported by the presenter, excluding the decoder's GPU fence.
      GPUDevice.prototype.importExternalTexture = function (descriptor) {
        const texture = importTexture.call(this, descriptor);
        if (descriptor.colorSpace && descriptor.source instanceof VideoFrame)
          probe.frames.push({ wall: performance.now(), media: descriptor.source.timestamp / 1e6 });
        return texture;
      };
      window.requestAnimationFrame = callback => {
        const tick: FrameRequestCallback = time => {
          if (time < probe.stallUntil) pending.set(id, requestFrame.call(window, tick));
          else {
            pending.delete(id);
            callback(time);
          }
        };
        const id = requestFrame.call(window, tick);
        pending.set(id, id);
        return id;
      };
      window.cancelAnimationFrame = id => {
        if (id == null) return;
        cancelFrame.call(window, pending.get(id) ?? id);
        pending.delete(id);
      };
      return null;
    });
    await expect.poll(() => browser.evaluate(() => (window as unknown as ProbeWindow).presentationProbe.frames.length),
      { timeout: 45_000 }).toBeGreaterThan(20);
    const before = await browser.evaluate(() => {
      const probe = (window as unknown as ProbeWindow).presentationProbe;
      probe.stallUntil = performance.now() + 10_000;
      return {
        frame: probe.frames.at(-1)!, resume: probe.stallUntil, hidden: document.hidden,
        videoConfigurations: probe.videoConfigurations,
      };
    });
    expect(before.hidden).toBe(false);
    await expect.poll(() => browser.evaluate(() => {
      const { frames, stallUntil } = (window as unknown as ProbeWindow).presentationProbe;
      return (frames.at(-1)?.wall ?? 0) - stallUntil;
    }), { timeout: 45_000 }).toBeGreaterThan(2_000);
    const result = await browser.evaluate(({ frame, resume, videoConfigurations }) => {
      const probe = (window as unknown as ProbeWindow).presentationProbe;
      const { frames, visibilityChanges } = probe;
      const resumed = frames.filter(sample => sample.wall >= resume);
      const first = resumed[0];
      const last = resumed.find(sample => sample.wall >= resume + 2_000)!;
      return {
        visibilityChanges,
        videoRestarts: probe.videoConfigurations - videoConfigurations,
        framesDuringStall: frames.filter(sample => sample.wall > frame.wall && sample.wall < resume).length,
        resumeDelay: first.wall - resume,
        maxClockError: Math.max(...resumed.map(sample =>
          Math.abs(sample.media - frame.media - (sample.wall - frame.wall) / 1e3))),
        rate: (last.media - first.media) / ((last.wall - first.wall) / 1e3),
      };
    }, before);
    expect(result.visibilityChanges).toBe(0);
    expect(result.framesDuringStall).toBe(0);
    expect(result.resumeDelay).toBeLessThan(750);
    expect(result.maxClockError).toBeLessThan(0.25);
    expect(result.videoRestarts).toBe(1);
    expect(result.rate).toBeGreaterThan(0.9);
    expect(result.rate).toBeLessThan(1.1);
  } finally {
    try {
      await browser.evaluate(() => { (window as unknown as ProbeWindow).presentationProbe?.restore(); return null; });
      await screen.getByRole('button', 'Close player').press('Enter');
      await expect(screen.getByRole('button', 'Close player')).toBeHidden();
    } finally {
      expect((await admin('/__admin/sidecar', 'POST', sidecar.data)).status).toBe(200);
      expect((await admin(watchPath, 'PUT', watch.data)).status).toBe(200);
    }
  }
});
