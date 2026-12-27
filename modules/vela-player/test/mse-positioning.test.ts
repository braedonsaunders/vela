import { expect, test } from 'bun:test';
import { parsePlaylist } from '../web/engine/hls';

const load = (path: string) => import(path);
const { AudioBuffer } = await load('../web/engine/audio');
const { SegmentPipeline } = await load('../web/engine/pipeline');

const origin = 'https://media.example.test';
const fullSegments = '#EXTINF:2,\nfirst.m4s\n#EXTINF:2,\nsecond.m4s\n#EXTINF:2,\nthird.m4s\n';
const header = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI="init.mp4"\n';
const bytes = new ArrayBuffer(1);
const ranges = (start: number, end: number) => ({ length: 1, start: () => start, end: () => end });

test('an early media timeout consumes the segment retry budget and retries', async () => {
  const pipeline = new SegmentPipeline({}, () => {}, () => {});
  let requests = 0;
  pipeline.fetchBytes = async () => {
    if (++requests === 1) throw new DOMException('Media request timed out', 'TimeoutError');
    return bytes;
  };
  await expect(pipeline.bytes(origin + '/index.m3u8', new AbortController().signal)).resolves.toBe(bytes);
  expect(pipeline.networkRetries).toBe(1);
  expect(pipeline.retrying).toBe(false);
});

test('an unbuffered published seek aborts the old media read and opens at the target segment', async () => {
  const terminal = new AbortController();
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, paused: false, readyState: 4, playbackRate: 1, buffered: ranges(0, 0),
  });
  class Media extends EventTarget {
    static isTypeSupported() { return true; }
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('sourceopen')));
    }
    addSourceBuffer() { return { buffered: video.buffered }; }
  }
  const mediaSource = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource');
  const createObjectURL = URL.createObjectURL;
  try {
    Object.defineProperty(globalThis, 'MediaSource', { value: Media, configurable: true });
    URL.createObjectURL = () => 'blob:test';
    const pipeline = new SegmentPipeline(video, () => {}, () => {});
    const rendition = { id: 'vod', bandwidth: 8e6, mime: 'video/mp4; codecs="avc1.640028"', url: origin + '/index.m3u8' };
    const manifest = parsePlaylist(header + fullSegments + '#EXT-X-ENDLIST\n', rendition.url);
    const fetched: string[] = [];
    let filling: () => void;
    const started = new Promise<void>(resolve => { filling = resolve; });
    pipeline.playlist = async () => manifest;
    pipeline.bytes = async (url: string, signal: AbortSignal) => {
      const file = new URL(url).pathname;
      if (file === '/init.mp4') return bytes;
      fetched.push(file);
      if (file === '/first.m4s') {
        return new Promise<ArrayBuffer>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          filling();
        });
      }
      video.buffered = ranges(4, 6);
      return bytes;
    };
    pipeline.append = async () => {};
    const run = pipeline.run([rendition], 0, false, terminal.signal);
    await started;
    expect(pipeline.seekPublished(4.5, () => terminal.abort())).toBe(true);
    await run;
    expect(fetched).toEqual(['/first.m4s', '/third.m4s']);
    expect(video.currentTime).toBe(4.5);
  } finally {
    terminal.abort();
    URL.createObjectURL = createObjectURL;
    if (mediaSource) Object.defineProperty(globalThis, 'MediaSource', mediaSource);
    else Reflect.deleteProperty(globalThis, 'MediaSource');
  }
});

test('a live start plays the published pieces and crosses a small hole while it waits for the next one', async () => {
  const terminal = new AbortController();
  const held: { start: number; end: number }[] = [];
  const buffered = { get length() { return held.length; }, start: (i: number) => held[i]!.start, end: (i: number) => held[i]!.end };
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, paused: false, readyState: 4, playbackRate: 1, seeking: false, buffered,
  });
  class Media extends EventTarget {
    static isTypeSupported() { return true; }
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('sourceopen')));
    }
    addSourceBuffer() { return { buffered }; }
  }
  const mediaSource = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource');
  const createObjectURL = URL.createObjectURL;
  try {
    Object.defineProperty(globalThis, 'MediaSource', { value: Media, configurable: true });
    URL.createObjectURL = () => 'blob:test';
    const pipeline = new SegmentPipeline(video, () => {}, () => {});
    pipeline.liveWindowStart = 0;
    const rendition = { id: 'live', bandwidth: 8e6, mime: 'video/mp4; codecs="avc1.640028"', url: origin + '/live.m3u8' };
    // Two pieces of four seconds, with 50 ms missing between them.
    const text = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nfirst.m4s\n#EXTINF:4,\nsecond.m4s\n';
    let lists = 0;
    pipeline.playlist = async () => {
      if (++lists > 1) terminal.abort();
      return parsePlaylist(text, rendition.url);
    };
    const fetched: string[] = [];
    pipeline.bytes = async (url: string) => {
      const file = new URL(url).pathname;
      if (file !== '/init.mp4') fetched.push(file);
      if (file === '/first.m4s') held.push({ start: 0, end: 4 });
      if (file === '/second.m4s') {
        held.push({ start: 4.05, end: 8 });
        // The picture reaches the end of the first piece only after both are in.
        setTimeout(() => { video.currentTime = 3.95; video.readyState = 2; }, 150);
      }
      return bytes;
    };
    pipeline.append = async () => {};
    const run = pipeline.run([rendition], 0, true, terminal.signal).catch(() => {});
    const waited = performance.now();
    while (video.currentTime < 4 && performance.now() - waited < 3000) await new Promise(resolve => setTimeout(resolve, 20));
    expect(fetched).toEqual(['/first.m4s', '/second.m4s']);
    expect(video.currentTime).toBeCloseTo(4.06);
    // Crossed during the wait: the next list has not been asked for yet.
    expect(lists).toBe(1);
    terminal.abort();
    await run;
  } finally {
    terminal.abort();
    URL.createObjectURL = createObjectURL;
    if (mediaSource) Object.defineProperty(globalThis, 'MediaSource', mediaSource);
    else Reflect.deleteProperty(globalThis, 'MediaSource');
  }
});

test('a low-delay parts startup reports its seek landing while the playlist stays live', async () => {
  const terminal = new AbortController();
  const video = { currentTime: 0, buffered: ranges(0, 0), paused: true, readyState: 3 };
  const pipeline = new SegmentPipeline(video, () => {}, () => {});
  const playlist = parsePlaylist(header + fullSegments +
    '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=1.5\n' +
    '#EXT-X-PART-INF:PART-TARGET=0.5\n' +
    '#EXT-X-PART:DURATION=0.5,URI="part.m4s",INDEPENDENT=YES\n',
    origin + '/live.m3u8');
  pipeline.buffer = video;
  pipeline.streamingAllowed = true;
  pipeline.liveWindowStart = 0;
  pipeline.bytes = async () => bytes;
  pipeline.append = async () => {};
  pipeline.playlist = async () => {
    terminal.abort();
    throw new Error('Requested a playlist reload before reporting the startup landing');
  };
  // Set the part onto its advertised timeline, without relying on a real decoder.
  const part = playlist.lowLatency!.parts[0]!;
  video.buffered = ranges(part.start, part.start + part.duration);
  let landed: number | undefined;
  await pipeline.runParts({}, playlist, undefined, part.start + 0.1, terminal.signal, () => {
    landed = video.currentTime;
    terminal.abort();
  });
  expect(landed).toBeCloseTo(part.start + 0.1);
});

test('a retained audio buffer can refill an earlier range after a track switch', async () => {
  class FakeBuffer extends EventTarget {
    buffered = ranges(0, 30);
    appendWindowStart = 0;
    appendBuffer() { this.dispatchEvent(new Event('updateend')); }
    remove(start: number, end: number) {
      if (start === 0) this.buffered = ranges(end, this.buffered.end());
      this.dispatchEvent(new Event('updateend'));
    }
  }
  const buffer = new FakeBuffer();
  const video = { currentTime: 1 };
  const track = (trackId: string) => ({ groupId: 'audio', trackId, mimeType: 'audio/mp4', url: origin + '/' + trackId + '/audio.m3u8' });
  const reads: string[] = [];
  const manifest = (header + fullSegments).replaceAll(':2', ':10');
  const audio = new AudioBuffer({ addSourceBuffer: () => buffer }, video, [track('first'), track('second')],
    async (url: string) => {
      reads.push(url);
      return url.endsWith('.m3u8') ? new TextEncoder().encode(manifest).buffer : bytes;
    }, () => true);
  const signal = new AbortController().signal;
  const playlist = parsePlaylist(manifest, origin + '/live.m3u8');
  await audio.start('audio', 'first', playlist, signal);
  await audio.fill(0, 30, playlist, signal);
  const selected = audio.select('second');
  await audio.applySelection(playlist, signal);
  await selected;
  expect(buffer.appendWindowStart).toBe(0);
  await audio.evict(6, signal);
  await audio.reposition(signal);
  reads.length = 0;
  await audio.fill(0, 10, playlist, signal);
  expect(reads).toContain(origin + '/second/first.m4s');
  expect(audio.trackId).toBe('second');
});
