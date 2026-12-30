import { afterEach, expect, test } from 'bun:test';
import { capabilitiesOf } from '../src/adapter/advertise';
import { EtherAdapter } from '../src/adapter/ether';
import { displayLimit } from '../src/display-limit';
import { Playback, initialPlayback } from '../src/store/playback';
import type { Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { ClientCapabilities, PlaybackPlan, PlaybackRequest } from '../src/wire';
import { device, FakeCredentials, restoreFetch, routeFetch, type Seen } from './helpers';

afterEach(restoreFetch);

const display = { width: 1920, height: 1080, hdrSupported: false, hdrActive: false, matchDynamicRange: false };
const plan: PlaybackPlan = {
  sessionId: 'media', revision: 1, sourceGeneration: 1, seekGeneration: 1, state: 'ready', positionSeconds: 0, titleId: 'movie',
  selectedPathId: 'primary', audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null,
  chapters: [], fallback: { state: 'unsupported' },
  paths: [{ id: 'primary', kind: 'remux', transport: 'hls', mimeType: 'application/x-mpegURL',
    readiness: 'ready', url: 'https://example.invalid/hls', qualities: [], boundaries: [],
    originalVideo: { width: 3840, height: 2160, colorTransfer: 'smpte2084' } }],
};

test('automatic playback caps an oversized HDR source on an SDR display', () => {
  expect(displayLimit(display, plan, false)).toEqual({ maxWidth: 1920, maxHeight: 1080, maxBitrate: 10_000_000 });
});

test('an HDR-capable display in SDR stays capped unless matching will enable HDR', () => {
  const capable = { ...display, hdrSupported: true };
  expect(displayLimit(capable, plan, false)?.maxHeight).toBe(1080);
  expect(displayLimit({ ...capable, matchDynamicRange: true }, plan, false)).toBeNull();
  expect(displayLimit({ ...capable, hdrActive: true }, plan, false)).toBeNull();
  expect(displayLimit({ ...display, matchDynamicRange: true }, plan, false)?.maxHeight).toBe(1080);
});

test('an explicit pick or a remembered pick gets no cap', () => {
  expect(displayLimit(display, plan, true)).toBeNull();
  expect(displayLimit(display, { ...plan, rememberedChoice: { scope: 'title', active: true, label: '4K' } }, false)).toBeNull();
});

test('missing output or source facts leave playback unchanged', () => {
  expect(displayLimit(undefined, plan, false)).toBeNull();
  expect(displayLimit({ ...display, width: 0 }, plan, false)).toBeNull();
  expect(displayLimit(display, { ...plan, paths: [{ ...plan.paths[0]!, originalVideo: undefined }] }, false)).toBeNull();
});

test('SDR and HDR already within the display box get no cap', () => {
  const withVideo = (originalVideo: typeof plan.paths[number]['originalVideo']): PlaybackPlan =>
    ({ ...plan, paths: [{ ...plan.paths[0]!, originalVideo }] });
  expect(displayLimit(display, withVideo({ width: 3840, height: 2160, colorTransfer: 'bt709' }), false)).toBeNull();
  expect(displayLimit(display, withVideo({ width: 1920, height: 800, colorTransfer: 'smpte2084' }), false)).toBeNull();
});

test('a remux can use the playing version facts when the server omits stream dimensions', () => {
  expect(displayLimit(display, {
    ...plan, playingVersionId: 'actual-release',
    paths: [{ ...plan.paths[0]!, originalVideo: undefined }],
    versions: [{ id: 'actual-release', label: 'UHD', recommended: true, resolution: '4K', dynamicRange: 'hdr10', availability: 'instant' }],
  }, false)?.maxHeight).toBe(1080);
});


const viewport = { maxWidth: 1920, maxHeight: 1080 };
const hdrClient: ClientCapabilities = {
  device, protocolVersions: [0], containers: ['mp4'], videoCodecs: ['hevc'], audioCodecs: ['aac'],
  subtitleFormats: [], hls: true, mse: false, hdr: ['hdr10', 'dv'], dolbyVisionProfiles: ['5'],
};

test.each([
  { name: 'supported SDR output sends the viewport on the first request', supported: true, output: display, firstViewport: viewport },
  { name: 'an unsupported server uses a provisional plan', supported: false, output: display, provisional: true },
  { name: 'a server omitting the feature uses a provisional plan', output: display, provisional: true },
  { name: 'an explicit version sends no viewport', supported: true, output: display, versionId: 'chosen' },
  { name: 'an explicit streaming quality sends no viewport', supported: true, output: display, maxBitrate: 10_000_000 },
  { name: 'active HDR output sends no viewport', supported: true, output: { ...display, hdrActive: true } },
  { name: 'matching into HDR sends no viewport', supported: true, output: { ...display, hdrSupported: true, matchDynamicRange: true } },
  { name: 'matching on an SDR-only screen still sends a viewport', supported: true, output: { ...display, matchDynamicRange: true }, firstViewport: viewport },
  { name: 'missing display facts send no viewport', supported: true, output: null },
  { name: 'a dimension under two pixels sends no viewport', supported: true, output: { ...display, width: 1 } },
])('Watch: $name', async ({ supported, output, firstViewport, provisional, versionId, maxBitrate }) => {
  const requests: PlaybackRequest[] = [];
  const stopped: string[] = [];
  const published: string[] = [];
  const replacement = { ...plan, sessionId: 'capped' };
  const features = supported === undefined ? {} : { sdrViewport: { available: supported } };
  routeFetch({
    'GET /vela/v0/capabilities': { features },
    'POST /vela/v0/playback': ({ body }: Seen) => {
      const request = body as PlaybackRequest;
      requests.push(request);
      return request.client.maxWidth || request.sdrViewport ? replacement : plan;
    },
    'POST /vela/v0/sessions/media/commands': ({ body }: Seen) => {
      if ((body as { kind: string }).kind === 'stop') stopped.push('media');
      return plan;
    },
    'POST /vela/v0/sessions/capped/commands': replacement,
  });
  const ether = new EtherAdapter('https://ether.example', new FakeCredentials(), device.id);
  const adapter = {
    startPlayback: ether.startPlayback.bind(ether),
    command: ether.command.bind(ether),
    sessionSnapshot: () => new Promise<never>(() => {}),
  };
  const session = {
    epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (plan: PlaybackPlan) => plan }),
    negotiate: async () => {}, client: { ...hdrClient, maxBitrate }, playbackDisplay: async () => output,
    async knowFeatures() { session.features = (await capabilitiesOf(ether)).features; },
  } as unknown as Session;
  const box = new StateBox({ playback: initialPlayback } as VelaState);
  const playback = new Playback(box, session, () => {}, () => {});
  const unsubscribe = box.subscribe(() => {
    const id = box.get().playback.plan?.sessionId;
    if (id) published.push(id);
  });
  try {
    await playback.start({ kind: 'title', id: 'movie', positionSeconds: 30, versionId });
    expect(requests.map(request => request.sdrViewport)).toEqual(provisional ? [undefined, undefined] : [firstViewport]);
    expect(requests.map(request => request.client.maxWidth)).toEqual(provisional ? [undefined, 1920] : [undefined]);
    expect(requests.map(request => request.positionSeconds)).toEqual(provisional ? [30, 30] : [30]);
    expect(requests[0]?.versionId).toBe(versionId);
    expect(requests[0]?.client.maxBitrate).toBe(maxBitrate);
    expect(requests[0]?.client.hdr).toEqual(firstViewport ? [] : hdrClient.hdr);
    expect(requests[0]?.client.dolbyVisionProfiles).toEqual(firstViewport ? [] : hdrClient.dolbyVisionProfiles);
    if (provisional) expect(requests[0]?.idempotencyKey).not.toBe(requests[1]?.idempotencyKey);
    expect(stopped).toEqual(provisional ? ['media'] : []);
    const limited = !!(provisional || firstViewport);
    const sessionId = limited ? 'capped' : 'media';
    expect([...new Set(published)]).toEqual([sessionId]);
    expect(box.get().playback.plan?.sessionId).toBe(sessionId);
    expect(playback.hasAutomaticDisplayLimit(sessionId)).toBe(limited);
  } finally {
    unsubscribe();
    await playback.stop();
  }
});

test.each(['automatic', 'adaptive MSE', 'explicit quality', 'remembered version', 'refreshed remembered version'])('dropped-frame restart respects %s', async choice => {
  const requests: PlaybackRequest[] = [];
  const notices: boolean[] = [];
  const rememberedChoice = { active: true, label: '4K', scope: 'title' as const };
  const original = {
    ...plan,
    paths: plan.paths.map(path => ({ ...path, adaptive: choice === 'adaptive MSE' })),
    versions: [{ id: 'uhd', label: '4K', availability: 'instant' as const, recommended: true }],
    ...(choice === 'remembered version' ? { rememberedChoice } : {}),
  };
  const replacement: PlaybackPlan = { ...original, sessionId: 'capped',
    paths: original.paths.map(path => ({ ...path, kind: 'transcode',
      quality: { width: viewport.maxWidth, height: viewport.maxHeight, bitrate: 10_000_000 } })) };
  const adapter = {
    startPlayback: async (request: PlaybackRequest) => {
      requests.push(request);
      return request.client.maxBitrate ? { ...replacement, positionSeconds: request.positionSeconds ?? 0 } : original;
    },
    command: async (id: string) => id === 'capped' ? replacement : original,
    sessionSnapshot: () => choice === 'refreshed remembered version'
      ? Promise.resolve({ plan: { ...original, rememberedChoice } })
      : new Promise<never>(() => {}),
  };
  const session = {
    epoch: 0, onReset() {}, ready: async () => ({ record: { origin: 'https://example.invalid' }, adapter, plan: (plan: PlaybackPlan) => plan }),
    negotiate: async () => {}, client: hdrClient, features: { sdrViewport: { available: true } },
    playbackDisplay: async () => display,
  } as unknown as Session;
  const box = new StateBox({ playback: initialPlayback, playerSettings: { metered: false } } as VelaState);
  const playback = new Playback(box, session, () => {}, () => {});
  function feedDrops(sessionId: string, at: number) {
    const clock = Date.now;
    const initial = clock();
    try {
      for (let second = 0; second <= 15; second++) {
        Date.now = () => initial + second * 1000;
        if (playback.snapshot({
          sessionId, state: 'playing', live: null, videoPresented: true, position: at + second,
          sourceGeneration: 1, seekGeneration: 1, video: { width: 3840, height: 2160 },
          backend: 'mse', droppedFrames: second * 14, totalFrames: second * 24,
        }, display)) notices.push(true);
      }
    } finally {
      Date.now = clock;
    }
  }
  try {
    await playback.start({ kind: 'title', id: 'movie', positionSeconds: 30 });
    expect(requests[0]?.sdrViewport).toEqual(viewport);
    if (choice === 'explicit quality') playback.markQualityChoice('media');
    if (choice === 'refreshed remembered version') await playback.refreshVersions('media');
    feedDrops('media', 30);
    if (choice !== 'automatic') {
      expect(notices).toEqual([]);
      expect(requests).toHaveLength(1);
      return;
    }
    expect(notices).toEqual([true]);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { unsubscribe(); reject(new Error('No capped replacement plan')); }, 60_000);
      const unsubscribe = box.subscribe(() => {
        if (box.get().playback.plan?.sessionId !== 'capped') return;
        clearTimeout(timer);
        unsubscribe();
        resolve();
      });
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ positionSeconds: 43, client: { ...viewport, maxBitrate: 10_000_000 } });
    expect(requests[1]?.sdrViewport).toBeUndefined();
    feedDrops('capped', 43);
    expect(notices).toEqual([true]);
    expect(requests).toHaveLength(2);
  } finally {
    await playback.stop();
  }
});
