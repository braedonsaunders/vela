import { expect, test } from 'bun:test';
import { Live, initialLive } from '../src/store/live';
import { Session } from '../src/store/session';
import { Playback, initialPlayback } from '../src/store/playback';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type { MediaCapabilities } from '../src/store/platform';
import type { PlaybackRequest } from '../src/wire';
import { MemoryStore } from './helpers';

test('a guide tune declares the embedded engine while standalone Watch declares its own engine', async () => {
  const browser: MediaCapabilities = {
    containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: ['webvtt'], hls: false, mse: true,
  };
  const watch: MediaCapabilities = {
    ...browser, videoCodecs: ['h264', 'hevc'], audioCodecs: ['aac', 'ac3'], hls: true, mse: false,
    hdr: ['hdr10'], dolbyVisionReshape: ['5', '8.1'],
  };
  const session = new Session({
    secrets: new MemoryStore(), device: { name: 'Desktop', platform: 'windows' }, appVersion: '1', artWidth: 1920,
    media: watch, embeddedMedia: async () => browser,
  });
  const requests: PlaybackRequest[] = [];
  const adapter = {
    channels() {}, guide() {},
    viewerLiveFeatures: async () => ({ liveTV: { available: true } }),
    async startPlayback(request: PlaybackRequest) { requests.push(request); throw new Error('test stops at the request'); },
  };
  session.ready = async () => ({ record: { id: 'server' }, adapter, images: async () => ({}) }) as never;
  session.negotiate = async () => {};
  session.tokens = async () => null;
  const state = new StateBox({ live: initialLive, playback: initialPlayback } as VelaState);
  const playback = new Playback(state, session, () => {}, () => {});
  const guide = await new Live(state, session, playback).access();
  expect(guide).not.toBeNull();
  const limit = { maxWidth: 1280, maxHeight: 720, maxBitrate: 4_000_000 };
  session.setStreamingLimit(limit);
  const cappedGuide = (await new Live(state, session, playback).access())!;
  await expect(cappedGuide.api.startPlayback({ channelId: 'one', client: cappedGuide.client, idempotencyKey: 'tune' })).rejects.toThrow('test stops at the request');
  await playback.start({ kind: 'title', id: 'film' });
  const identity = { device: session.device, protocolVersions: [0] };
  expect(guide?.client).toEqual({ ...identity, ...browser });
  expect(requests.map(request => request.client)).toEqual([
    { ...identity, ...browser, ...limit },
    { ...identity, ...watch, ...limit },
  ]);
});

test.each([true, false])('unavailable Live TV creates no controller (bootstrap loaded: %s)', async bootstrapped => {
  let reads = 0;
  const features = { liveTV: { available: false, reason: 'No accessible Plex DVR' } };
  const adapter = { channels() { reads++; }, guide() { reads++; }, describe: async () => ({ features }) };
  const session = {
    onReset() {}, ready: async () => ({ adapter }),
    features: bootstrapped ? features : undefined,
    tokens: async () => { throw new Error('Unavailable Live TV must not request tokens'); },
  };
  const box = new StateBox({ live: initialLive } as unknown as VelaState);
  const live = new Live(box, session as unknown as Session, {} as Playback);
  expect(await live.access()).toBeNull();
  expect(reads).toBe(0);
});

test('controller access forwards optional complete-window reads with the adapter receiver', async () => {
  const query = { channelIds: ['one'], from: '2026-11-18T12:00:00Z', until: '2026-11-18T15:00:00Z' };
  const adapter = {
    channels: async () => ({ items: [], continuation: 'exhausted' }), guide: async () => ({}),
    guideWindow: async function (request: typeof query) {
      expect(this).toBe(adapter);
      return { ...request, revision: 'revision', validUntil: '2026-11-18T16:00:00Z', channels: [] };
    },
  };
  const connection = { record: { id: 'server' }, adapter, images: async () => ({}) };
  const session = {
    onReset() {}, ready: async () => connection, features: { liveTV: { available: true } },
    tokens: async () => null, declared: async () => ({}),
  };
  const live = new Live(new StateBox({ live: initialLive } as unknown as VelaState), session as unknown as Session, { server: {} } as unknown as Playback);
  const access = await live.access();
  expect((await access?.api.guideWindow?.(query))?.revision).toBe('revision');
});

test('a cold guide reads the signed-in viewer’s archive capability', async () => {
  const adapter = {
    channels() {}, guide() {},
    describe: async () => { throw new Error('Public capabilities omit this viewer’s archive'); },
    viewerLiveFeatures: async () => ({
      liveTV: { available: true },
      liveCatchUp: { available: true, maxDays: 2, timeshift: { available: true, maxMinutes: 60 } },
    }),
  };
  const connection = { record: { id: 'server' }, adapter, images: async () => ({}) };
  const session = { onReset() {}, ready: async () => connection, tokens: async () => null, declared: async () => ({}) };
  const live = new Live(new StateBox({ live: initialLive } as unknown as VelaState), session as unknown as Session, { server: {} } as unknown as Playback);
  expect((await live.access())?.catchUp).toEqual({ archive: true, maxDays: 2, timeshift: true });
});

test('a guide begins auto-preview negotiation without making listings wait', async () => {
  let started = 0;
  let resolve!: () => void;
  let mode = 'auto';
  const pending = new Promise<void>(done => { resolve = done; });
  const adapter = { channels() {}, guide() {}, declareClient() {} };
  const connection = { record: { id: 'server' }, adapter, images: async () => ({}) };
  const session = {
    onReset() {}, ready: async () => connection, tokens: async () => null, declared: async () => ({}),
    get features() { return { liveTV: { available: true }, livePreview: { mode } }; },
    negotiate(api: typeof adapter) { expect(api).toBe(adapter); started++; return pending; },
  };
  const live = new Live(new StateBox({ live: initialLive } as unknown as VelaState), session as unknown as Session, { server: {} } as unknown as Playback);
  try {
    expect((await live.access())?.previewMode).toBe('auto');
    expect(started).toBe(1);
    mode = 'off';
    expect((await live.access())?.previewMode).toBe('off');
    expect(started).toBe(1);
  } finally {
    resolve();
  }
});

test('a declaration waiting on media capabilities stops when the viewer changes', async () => {
  let finish!: (media: MediaCapabilities) => void;
  const media = new Promise<MediaCapabilities>(resolve => { finish = resolve; });
  const session = new Session({
    secrets: new MemoryStore(), device: { name: 'Desktop', platform: 'windows' }, appVersion: '1', artWidth: 1920, media,
  });
  let declared = 0;
  const adapter = { async declareClient() { declared++; } };
  const pending = session.negotiate(adapter as unknown as Parameters<Session['negotiate']>[0]);
  session.epoch++;
  finish({ containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: ['webvtt'], hls: false, mse: true });
  await expect(pending).rejects.toThrow('Session changed during negotiation');
  expect(declared).toBe(0);
});

test('late Live TV features cannot declare the outgoing server under the new session epoch', async () => {
  let finish!: (value: { liveTV: { available: boolean } }) => void;
  let readStarted!: () => void;
  const started = new Promise<void>(resolve => { readStarted = resolve; });
  const features = new Promise<{ liveTV: { available: boolean } }>(resolve => { finish = resolve; });
  const adapter = {
    channels() {}, guide() {}, declareClient() {},
    viewerLiveFeatures() { readStarted(); return features; },
  };
  const connection = { record: { id: 'old-server' }, adapter, images: async () => ({}) };
  let declarations = 0;
  const session = new Session({
    secrets: new MemoryStore(), device: { name: 'Desktop', platform: 'windows' }, appVersion: '1', artWidth: 1920,
    media: { containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: ['webvtt'], hls: false, mse: true },
  });
  session.ready = async () => connection as never;
  session.tokens = async () => null;
  session.negotiate = async () => { declarations++; };
  const state = new StateBox({ live: initialLive } as VelaState);
  const live = new Live(state, session, {} as Playback);
  const access = live.access();
  await started;
  session.epoch++;
  finish({ liveTV: { available: true } });
  expect(await access).toBeNull();
  expect(declarations).toBe(0);
});

test('switching viewers rereads guide permissions before the next Home response', async () => {
  const session = new Session({
    secrets: new MemoryStore(), device: { name: 'Desktop', platform: 'windows' }, appVersion: '1', artWidth: 1920,
    media: { containers: ['mp4'], videoCodecs: ['h264'], audioCodecs: ['aac'], subtitleFormats: ['webvtt'], hls: false, mse: true },
  });
  const adapter = {
    channels() {}, guide() {},
    viewerLiveFeatures: async () => ({ liveTV: { available: true }, livePreview: { available: false } }),
  };
  const off = { available: false };
  session.features = {
    passwordSignIn: off, deviceGrant: off, quickConnect: off, descriptiveSearch: off, aiSearch: off,
    proactiveFallback: off, extras: off, liveTV: { available: true },
    liveCatchUp: { available: true, maxDays: 7, timeshift: off },
  };
  session.ready = async () => ({ record: { id: 'server' }, adapter, images: async () => ({}) }) as never;
  session.tokens = async () => null;
  const live = new Live(new StateBox({ live: initialLive } as VelaState), session, {} as Playback);
  expect((await live.access())?.catchUp.archive).toBe(true);
  session.resetSession();
  expect((await live.access())?.catchUp.archive).toBe(false);
  expect((await live.access())?.previewMode).toBe('off');
});
