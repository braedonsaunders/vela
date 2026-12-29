import { afterEach, expect, test } from 'bun:test';
import type { PlaybackPlan } from '../../../packages/player-api/src/types';
import { mediaReference, mediaRequest, mediaURL, setBrokerOrigin, setMediaAccess } from '../src/vega/media-access';
import { fileHlsFallback, fileOpenTimeout, mediaTime, pictureFacts, pictureSize, qualityForVariant, runningMediaTime, titleTime, variantForQuality } from '../src/vega/timeline';
import { askWithinBitrateLimit } from '../src/vega/decoding-query';
import { decodedVideoFrame } from '../web/engine/first-video-frame';
import { SeekLanding } from '../web/engine/seek-landing';
import { needsVegaCaptionWindow, readCaptionWindow, vegaCaptionDocument, vegaCaptionTime } from '../src/vega/caption-window';
import { QUIET_SECONDS } from '../../../packages/core/src/store/stall';

const origin = 'https://ether.example';
const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  setMediaAccess(null);
});

test('a reissued HLS presentation keeps its offset out of the decoder clock', () => {
  expect(mediaTime(96, 90)).toBe(6);
  expect(mediaTime(87, 90)).toBe(0);
  expect(titleTime(6, 90)).toBe(96);
});

test('Vega offsets the title-time lookup without changing the media or seek clock', () => {
  const origin = 60;
  const item = 9;
  expect(vegaCaptionTime(titleTime(item, origin), 5)).toBe(64);
  expect(vegaCaptionTime(titleTime(item, origin), -5)).toBe(74);
  expect(mediaTime(69, origin)).toBe(item);
});

test('delayed captions let the first window load before the first cue is due', () => {
  const time = vegaCaptionTime(0.25, 5);
  expect(time).toBeLessThan(0);
  expect(needsVegaCaptionWindow(0, time)).toBe(false);
  expect(needsVegaCaptionWindow(30, time)).toBe(true);
  expect(needsVegaCaptionWindow(0, 60)).toBe(true);
});

test('Vega exposes delay only for a text document it can draw', () => {
  const selected = (delivery: NonNullable<PlaybackPlan['subtitleTracks'][number]['delivery']>) => ({
    selectedSubtitleTrackId: 'en',
    subtitleTracks: [{ id: 'en', delivery }],
  }) as PlaybackPlan;
  const url = '/sessions/media/grant/en.vtt';
  expect(vegaCaptionDocument(selected({ kind: 'external', url, format: 'webvtt-window' })))
    .toEqual({ url, format: 'webvtt-window' });
  expect(vegaCaptionDocument(selected({ kind: 'burn-in' }))).toBeUndefined();
  expect(vegaCaptionDocument(selected({ kind: 'embedded' }))).toBeUndefined();
});

test('Vega can report a running clock with current data and ignores seeks and pauses', () => {
  const playing = { readyState: 2, currentTime: 12.5, seeking: false, paused: false };
  expect(runningMediaTime(playing)).toBe(12.5);
  expect(runningMediaTime({ ...playing, seeking: true, currentTime: 75 })).toBeUndefined();
  expect(runningMediaTime({ ...playing, paused: true })).toBeUndefined();
  expect(runningMediaTime({ ...playing, readyState: 1 })).toBeUndefined();
  expect(runningMediaTime({ ...playing, currentTime: Number.NaN })).toBeUndefined();
});

test('a rebased Vega seek to 100 accepts a stable landing at 96 after 750 ms', () => {
  const landing = new SeekLanding();
  const target = mediaTime(100, 90);
  expect(landing.sample(6, target, true, 0)).toBe(false);
  expect(landing.sample(6, target, true, 749)).toBe(false);
  expect(landing.sample(6, target, false, 750)).toBe(false);
  expect(landing.sample(6, target, true, 1000)).toBe(false);
  expect(landing.sample(6, target, true, 1750)).toBe(true);
  landing.reset();
  expect(landing.sample(9.5, target, true, 2000)).toBe(true);
});

test('a canceled caption read cannot publish old cues after a new title-time window loads', async () => {
  setBrokerOrigin(origin);
  const stale = new AbortController();
  let finishOld!: (response: Response) => void;
  const oldResponse = new Promise<Response>(resolve => { finishOld = resolve; });
  const targets: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input));
    expect(url.searchParams.get('ether_window')).toBe('1');
    const from = url.searchParams.get('from_ms')!;
    targets.push(from);
    if (from === '60000') {
      expect(init?.signal).toBe(stale.signal);
      return oldResponse;
    }
    return new Response('WEBVTT\n\n00:03:14.000 --> 00:03:18.000\nNew window');
  }) as typeof fetch;
  const path = '/sessions/media/grant/captions?from_ms=0';
  const old = readCaptionWindow(path, 60, stale.signal);
  stale.abort();
  const next = await readCaptionWindow(path, 180, new AbortController().signal);
  finishOld(new Response('WEBVTT\n\n00:01:02.000 --> 00:01:05.000\nOld window'));
  expect(await old).toBeNull();
  expect(targets).toEqual(['60000', '180000']);
  expect(next?.index.active(195)[0]?.runs[0]?.text).toBe('New window');
  expect(next?.index.active(62)).toEqual([]);
});

test('only uniquely identified manifest variants get Ether quality IDs', () => {
  const hd = { id: 'hd', url: '', width: 1280, height: 720, bitrate: 3_000_000, videoCodec: 'avc1' };
  const path: PlaybackPlan['paths'][number] = {
    id: 'stream', kind: 'remux', transport: 'hls', mimeType: 'application/x-mpegURL',
    readiness: 'ready', url: '', qualities: [hd], boundaries: [],
  };
  const track = { id: 1, active: true, bandwidth: 3_000_000, width: 1280, height: 720 };
  expect(qualityForVariant(path, track)?.id).toBe('hd');
  expect(qualityForVariant(path, { ...track, bandwidth: 2_000_000 })).toBeUndefined();
  expect(qualityForVariant({ ...path, qualities: [hd, { ...hd, id: 'duplicate' }] }, track)).toBeUndefined();
  const alternate = { ...track, id: 2, active: false, audioId: 20 };
  const selected = { ...track, audioId: 10 };
  expect(variantForQuality(path, [alternate, selected], 'hd')).toBe(selected);
});

test('scoped media rejects a foreign redirect and preserves the Range request', async () => {
  setBrokerOrigin(origin);
  expect(() => mediaReference('https://unrelated.example/sessions/media/lease')).toThrow();
  expect(() => mediaReference('/sessions/media-backup/file.mp4')).toThrow();
  globalThis.fetch = (async (url, options) => {
    expect(url).toBe(origin + '/sessions/media/lease');
    expect(options?.redirect).toBe('error');
    expect(options?.headers).toEqual({ Range: 'bytes=0-10' });
    return Response.redirect('https://unrelated.example/file.mp4');
  }) as typeof fetch;
  await expect(mediaRequest('/sessions/media/lease', { headers: { Range: 'bytes=0-10' } })).rejects.toThrow();
});

test('a native grant cannot replace the progressive URL with a foreign destination', async () => {
  setMediaAccess({
    origin, pathPrefix: '/sessions/', headers: async () => ({}),
    nativeURL: async () => 'https://unrelated.example/sessions/file.mp4',
  });
  await expect(mediaURL('/sessions/file.mp4')).rejects.toThrow();
});

test('progressive playback accepts HTTP on the configured server, not other origins or schemes', async () => {
  const lan = 'http://10.77.0.1:32550';
  setMediaAccess({ origin: lan, pathPrefix: '/sessions/', headers: async () => ({}),
    nativeURL: async url => `${url}?grant=fixture` });
  await expect(mediaURL('/sessions/file.mp4')).resolves.toBe(`${lan}/sessions/file.mp4?grant=fixture`);
  await expect(mediaURL('http://10.77.0.1:32551/sessions/file.mp4')).rejects.toThrow();
  setMediaAccess({ origin: 'ftp://ether.example', pathPrefix: '/sessions/', headers: async () => ({}) });
  await expect(mediaURL('/sessions/file.mp4')).rejects.toThrow();
});

test('cleartext file fallback keeps the same source and timeline unless Ether names the path', () => {
  const reference = { mimeType: 'video/mp4', qualities: [], boundaries: [] };
  const original = { ...reference, id: 'file', kind: 'direct', transport: 'file', readiness: 'ready',
    url: '/video.mp4', sourceId: 'release-a', timelineId: 'title-a' } as const;
  const remux = { ...reference, id: 'remux', kind: 'remux', transport: 'hls', readiness: 'on-demand',
    sourceId: 'release-a', timelineId: 'title-a' } as const;
  const other = { ...remux, id: 'other', sourceId: 'release-b' } as const;
  const plan: PlaybackPlan = {
    sessionId: 'session', sourceGeneration: 1, seekGeneration: 1, revision: 1,
    state: 'ready', positionSeconds: 12, selectedPathId: original.id, paths: [original, other, remux],
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [], fallback: { state: 'idle' },
  };
  expect(fileHlsFallback(plan, original)).toBe(remux);
  expect(fileOpenTimeout(fileHlsFallback(plan, original))).toBeLessThan(QUIET_SECONDS[0] * 1000);
  expect(fileOpenTimeout(undefined)).toBeGreaterThan(fileOpenTimeout(remux));
  const advertised = { ...plan, paths: [original, { ...remux, id: '4k' }, { ...remux, id: 'larger' }, remux] };
  expect(fileHlsFallback(advertised, original)?.id).toBe('4k');
  const attempted = new Set(['4k']);
  expect(fileHlsFallback(advertised, original, attempted, ['other', 'remux'])?.id).toBe('remux');
  attempted.add('remux');
  expect(fileHlsFallback(advertised, original, attempted, ['remux'])?.id).toBe('larger');
  attempted.add('larger');
  expect(fileHlsFallback(advertised, original, attempted)).toBeUndefined();
  expect(fileHlsFallback({ ...plan, paths: [original, other] }, original)).toBeUndefined();
  expect(fileHlsFallback({ ...plan, fallback: { state: 'ready', pathId: other.id } }, original)).toBe(other);
});

test('a film whose peak is above the decoder query\'s limit is asked about at the limit', async () => {
  const asked: unknown[] = [];
  // What the stick answers: any H.264 level up to 20 Mbit/s, nothing above.
  const host = { decodingInfo: async (query: { video?: { bitrate?: number } }) => {
    asked.push(query);
    return { supported: (query.video?.bitrate ?? 0) <= 20_000_000 };
  } };
  askWithinBitrateLimit(host);
  const query = { video: { contentType: 'video/mp4; codecs="avc1.640029"', width: 1920, height: 816, framerate: 23.976, bitrate: 20_748_000 } };
  expect(await host.decodingInfo(query)).toEqual({ supported: true });
  expect(asked).toEqual([{ video: { ...query.video, bitrate: 20_000_000 } }]);
  expect(query.video.bitrate).toBe(20_748_000);
  const low = { video: { ...query.video, bitrate: 6_000_000 } };
  await host.decodingInfo(low);
  const sound = { audio: { contentType: 'audio/mp4; codecs="mp4a.40.2"' } };
  await host.decodingInfo(sound as never);
  expect(asked.slice(1)).toEqual([low, sound]);
});

test('a picture without a reported size counts as shown once the element has data and moves on', () => {
  const at = (currentTime: number, readyState: number) => pictureFacts({ currentTime, readyState, seeking: false, videoWidth: 0 });
  const shown = decodedVideoFrame();
  expect(shown('timeupdate', at(0.02, 1))).toBe(false);
  expect(shown('timeupdate', at(0.02, 3))).toBe(false);
  expect(shown('timeupdate', at(0.58, 3))).toBe(true);
  expect(pictureSize({ videoWidth: 0, videoHeight: 0 }, { width: 1920, height: 800 })).toEqual({ width: 1920, height: 800 });
  expect(pictureSize({ videoWidth: 1280, videoHeight: 720 }, { width: 1920, height: 800 })).toEqual({ width: 1280, height: 720 });
  expect(pictureSize({ videoWidth: 0, videoHeight: 0 }, undefined)).toBeNull();
});
