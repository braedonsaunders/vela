import { expect, test } from 'bun:test';
import type { EngineEvent, Source } from '../web/engine/model';
import { createHostContext } from '../web/engine/host/context';
import { settleMediaSeek } from '../web/engine/host/seek-landing';
import { seekFromCommand, seekPublished } from '../web/engine/host/command-seek';
import { bindMedia, detachMedia } from '../web/engine/host/native-events';
import { readPosition, readSubtitlePosition } from '../web/engine/host/position';
import { publishHostState } from '../web/engine/host/events';


test('native playback leaves buffering when the clock advances after a seek without another playing event', () => {
  const video = Object.assign(new EventTarget(), {
    buffered: { length: 0 },
    currentTime: 0,
    duration: 180,
    error: null,
    muted: true,
    paused: false,
    readyState: 4,
    seeking: false,
    videoWidth: 0,
    volume: 0,
  });
  const events: EngineEvent[] = [];
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video as unknown as HTMLVideoElement, event => events.push(event), undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'file';
    host.playback.wantsPlay = true;
    bindMedia(host, host.session.controller.start('resume-film'));
    const emit = (name: string) => video.dispatchEvent(new Event(name));

    emit('playing');
    expect(host.playback.status).toBe('playing');

    video.seeking = true;
    emit('seeking');
    video.readyState = 2;
    emit('waiting');
    video.currentTime = 99;
    video.seeking = false;
    emit('timeupdate');
    expect(host.playback.status).toBe('buffering');

    emit('seeked');
    emit('timeupdate');
    expect(host.playback.status).toBe('buffering');

    video.currentTime = 99.25;
    video.paused = true;
    emit('timeupdate');
    expect(host.playback.status).toBe('buffering');

    video.paused = false;
    emit('timeupdate');
    expect(host.playback.status).toBe('playing');
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', snapshot: { state: 'playing', waiting: false, position: 99.25 } });
  } finally {
    detachMedia(host);
    if (!hasDocument) delete page.document;
  }
});

test.each(['file', 'hls'] as const)('native %s seek completion handles a rebased clock', delivery => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 2, error: null, muted: true, paused: false, readyState: 4, seeking: false, volume: 0,
    buffered: { length: 0 }, duration: 120, videoWidth: 0,
  });
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video as unknown as HTMLVideoElement, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'file';
    host.media.source = { delivery, original: true } as Source;
    host.playback.wantsPlay = true;
    host.session.pendingSeek = { position: 80, authorized: true, startedAt: 0 };
    bindMedia(host, host.session.controller.start('seek'));
    video.dispatchEvent(new Event('playing'));
    if (delivery === 'file') {
      expect(host.session.pendingSeek?.position).toBe(80);
      video.currentTime = 80;
      video.dispatchEvent(new Event('playing'));
    }
    expect(host.session.pendingSeek).toBeUndefined();
  } finally {
    detachMedia(host);
    if (!hasDocument) delete page.document;
  }
});

test('native HLS retains an authorized published seek across a premature seeked event', async () => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 10, error: null, muted: true, paused: true, readyState: 4, seeking: false, volume: 0,
    buffered: { length: 0 }, duration: 120, videoWidth: 0,
  });
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video as unknown as HTMLVideoElement, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'native-hls';
    host.media.source = { id: 'path', delivery: 'hls' } as Source;
    host.media.nativeOrigin = 90;
    host.playback.wantsPlay = false;
    host.playback.status = 'paused';
    const token = host.session.controller.start('seek');
    bindMedia(host, token);
    await seekPublished(host, { id: 1, type: 'seekPublished', pathId: 'path', seconds: 150,
      sourceGeneration: token.source, seekGeneration: token.seek });
    expect(video.currentTime).toBe(60);

    video.currentTime = 10;
    video.dispatchEvent(new Event('seeked'));
    expect(host.session.pendingSeek).toMatchObject({ position: 150, authorized: true, published: true });
    expect(readPosition(host)).toBe(100);
    expect(readSubtitlePosition(host)).toBe(150);
    video.currentTime = 60;
    video.dispatchEvent(new Event('timeupdate'));
    expect(host.session.pendingSeek).toBeUndefined();
    video.currentTime = 61;
    expect(readSubtitlePosition(host)).toBe(151);
  } finally {
    detachMedia(host);
    if (!hasDocument) delete page.document;
  }
});

test.each(['loadeddata', 'seeked'])('a paused frame publishes on %s even if the compositor callback is deferred', event => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 42, paused: true, seeking: event === 'seeked', readyState: 2,
    videoWidth: 1920, videoHeight: 1080, buffered: { length: 0 },
    requestVideoFrameCallback: () => 1, cancelVideoFrameCallback: () => {},
  });
  const events: EngineEvent[] = [];
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video as unknown as HTMLVideoElement, event => events.push(event), undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'file';
    host.playback.status = 'paused';
    bindMedia(host, host.session.controller.start('paused-film'));
    if (video.seeking) {
      video.dispatchEvent(new Event('loadeddata'));
      expect(host.watchdog.frameSeen).toBe(false);
      video.seeking = false;
    }
    video.dispatchEvent(new Event(event));
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', snapshot: { state: 'paused', videoPresented: true } });
  } finally {
    detachMedia(host);
    if (!hasDocument) delete page.document;
  }
});

test('the first packet-rendered frame publishes inside the snapshot throttle window', () => {
  const video = { buffered: { length: 0 } } as unknown as HTMLVideoElement;
  const events: EngineEvent[] = [];
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video, event => events.push(event), undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'webgpu';
    host.media.runtime = { audioTrackIds: [], readout: { presentedFrames: 1, metadataDiscrepancies: [] } } as unknown as typeof host.media.runtime;
    host.playback.status = 'paused';
    host.telemetry.lastObservation = performance.now();
    publishHostState(host);
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', snapshot: { state: 'paused', videoPresented: true } });
  } finally {
    if (!hasDocument) delete page.document;
  }
});


test.each(['native-hls', 'mse', 'file'] as const)('%s settles 100 to 96 and reloads the actual subtitle window', async backend => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 96, error: null, muted: true, paused: true, readyState: 2, seeking: false, volume: 0,
    buffered: { length: 0 }, duration: 120, videoWidth: 0,
  });
  const host = createHostContext(video as unknown as HTMLVideoElement, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  host.media.backend = backend;
  host.media.source = { delivery: backend === 'file' ? 'file' : 'hls', original: true } as Source;
  if (backend === 'mse') host.media.pipeline = { initialPositionPlaced: true } as typeof host.media.pipeline;
  host.playback.status = 'paused';
  host.session.pendingSeek = { position: 100, authorized: true, startedAt: 0,
    published: backend !== 'file', commandId: backend === 'file' ? undefined : 42, placed: backend !== 'mse' };
  const windows: number[] = [];
  host.tracks.overlay = { seek: async (at: number) => { windows.push(at); } } as unknown as typeof host.tracks.overlay;

  expect(settleMediaSeek(host, { now: 0 })).toBe(false);
  if (backend === 'mse') {
    // The pipeline is still switching segments. Its old clock cannot start the fallback timer.
    expect(settleMediaSeek(host, { now: 1000 })).toBe(false);
    host.session.pendingSeek.placed = true;
  }
  expect(settleMediaSeek(host, { interrupted: true, now: 1600 })).toBe(false);
  expect(settleMediaSeek(host, { now: 2000 })).toBe(false);
  expect(settleMediaSeek(host, { now: 2749 })).toBe(false);
  expect(readSubtitlePosition(host)).toBe(100);
  expect(settleMediaSeek(host, { now: 2750 })).toBe(true);
  expect(readSubtitlePosition(host)).toBe(96);
  expect(windows).toEqual([96]);
  expect(host.session.clampedSeekId).toBe(backend === 'file' ? undefined : 42);
});


test('a ready WebKit clock can settle a distant original seek without a playing event', () => {
  const video = { currentTime: 96, paused: false, readyState: 3, seeking: false } as HTMLVideoElement;
  const host = createHostContext(video, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  host.media.backend = 'file';
  host.media.source = { delivery: 'file', original: true } as Source;
  host.playback.wantsPlay = true;
  host.playback.status = 'buffering';
  host.session.pendingSeek = { position: 100, authorized: true, startedAt: 0 };
  expect(settleMediaSeek(host, { now: 0 })).toBe(false);
  expect(settleMediaSeek(host, { now: 750 })).toBe(true);
  expect(host.playback).toMatchObject({ status: 'playing' });
  expect(readSubtitlePosition(host)).toBe(96);
});

test('an ordinary live seek on a rebased clock waits for its completion event instead of resetting progress', () => {
  const video = { currentTime: 40, paused: false, readyState: 4, seeking: false } as HTMLVideoElement;
  const host = createHostContext(video, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  host.media.backend = 'native-hls';
  host.media.source = { delivery: 'hls', original: false } as Source;
  host.playback.wantsPlay = true;
  host.playback.status = 'playing';
  host.session.pendingSeek = { position: 100, authorized: true, startedAt: 0, commandId: 7 };
  expect(settleMediaSeek(host, { now: 0 })).toBe(false);
  expect(settleMediaSeek(host, { now: 5000 })).toBe(false);
  expect(host.session.clampedSeekId).toBeUndefined();
  expect(settleMediaSeek(host, { completion: 'media', now: 5001 })).toBe(true);
  expect(host.session.pendingSeek).toBeUndefined();
  expect(host.session.clampedSeekId).toBeUndefined();
});

test('a normal published seek lands as soon as its clock is at the target, even with only current data', () => {
  const video = { currentTime: 100, paused: false, readyState: 2, seeking: false } as HTMLVideoElement;
  const host = createHostContext(video, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  host.media.backend = 'native-hls';
  host.playback.wantsPlay = true;
  host.playback.status = 'buffering';
  host.session.pendingSeek = { position: 100, authorized: true, published: true, startedAt: 0 };
  expect(settleMediaSeek(host, { now: 0 })).toBe(true);
  expect(host.session.pendingSeek).toBeUndefined();
});


test('a buffered original-file scrub releases its temporary seek after assigning currentTime', async () => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 10, error: null, muted: true, paused: false, readyState: 4, seeking: true, volume: 0,
    buffered: { length: 1, start: () => 0, end: () => 120 }, duration: 120, videoWidth: 0,
  });
  const page = globalThis as Record<string, unknown>;
  const hasDocument = 'document' in page;
  if (!hasDocument) page.document = {};
  const host = createHostContext(video as unknown as HTMLVideoElement, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'file';
    host.media.source = { delivery: 'file', original: true } as Source;
    host.playback.status = 'playing';
    await seekFromCommand(host, { id: 1, type: 'seek', seconds: 96, local: true });
    expect(video.currentTime).toBe(96);
    expect(host.session.pendingSeek).toBeUndefined();
  } finally {
    if (!hasDocument) delete page.document;
  }
});

test('native live repair waits for Safari to expose a seekable range before moving the clock', async () => {
  const video = Object.assign(new EventTarget(), {
    currentTime: 10, paused: false, readyState: 4, duration: Infinity, muted: true, volume: 0,
    seekable: { length: 1, start: (): number => 0, end: (): number => 0 },
  });
  const host = createHostContext(video as unknown as HTMLVideoElement, () => {}, undefined, false, undefined, {} as never);
  clearInterval(host.lifecycle.timer);
  try {
    host.media.backend = 'native-hls';
    host.media.nativeOrigin = 90;
    host.playback.wantsPlay = false;
    const command = { id: 1, type: 'seek', seconds: 115, liveRecovery: true } as const;
    await seekFromCommand(host, command);
    expect(video.currentTime).toBe(10);
    video.seekable = { length: 1, start: () => 5, end: () => 20 };
    await seekFromCommand(host, command);
    expect(video.currentTime).toBe(20);
  } finally {
    detachMedia(host);
  }
});
