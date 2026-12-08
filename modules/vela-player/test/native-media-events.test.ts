import { expect, test } from 'bun:test';
import type { EngineEvent, Source } from '../web/engine/model';
import { createHostContext } from '../web/engine/host/context';
import { bindMedia, detachMedia } from '../web/engine/host/native-events';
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
    if (delivery === 'hls') expect(host.session.pendingSeek).toBeUndefined();
    else {
      expect(host.session.pendingSeek?.position).toBe(80);
      video.currentTime = 80;
      video.dispatchEvent(new Event('playing'));
      expect(host.session.pendingSeek).toBeUndefined();
    }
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
