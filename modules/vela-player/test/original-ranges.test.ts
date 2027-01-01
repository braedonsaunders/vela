import { expect, test } from 'bun:test';
import { RangeReader } from '../web/engine/core/source/ranges';
import { fragmentCaptions, initFacts } from '../web/engine/init-codecs';

const PAGE = 256 * 1024;
const MIB = 4 * PAGE;
const SIZE = 1800 * MIB;
const SOURCE_URL = 'https://media.invalid/original';

async function withReader(
  run: (
    reader: RangeReader,
    requests: { start: number; length: number }[],
    signal: AbortSignal,
  ) => Promise<void>,
  fixture?: Uint8Array,
) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const requests: { start: number; length: number }[] = [];
  const size = fixture?.length ?? SIZE;
  const page = new Uint8Array(PAGE);
  const fetcher = async (_url: string, init: RequestInit) => {
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init.headers).get('Range')!)!;
    const start = Number(first), end = Math.min(Number(last) + 1, size);
    requests.push({ start, length: end - start });
    let at = start;
    return new Response(new ReadableStream({
      pull(controller) {
        if (at === end) {
          controller.close();
          return;
        }
        const length = Math.min(PAGE, end - at);
        controller.enqueue(fixture ? fixture.subarray(at, at + length) : page.subarray(0, length));
        at += length;
      },
    }), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end - 1}/${size}` },
    });
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: SOURCE_URL } });
  const reader = new RangeReader(SOURCE_URL, fetcher, () => true);
  try {
    await run(reader, requests, new AbortController().signal);
  } finally {
    reader.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

test('a resumed MKV audio scan crosses a finished media run while the last FLAC packet holds the cursor', async () => {
  await withReader(async (reader, requests, signal) => {
    const resume = 832 * MIB, boundary = resume + 3 * 64 * MIB;
    const lastAudio = boundary - 28 * MIB;
    const timeAt = (offset: number) => 690_000_000 + (offset - resume) / MIB * 1_000_000;
    await reader.size(signal);
    reader.configureBuffer(1470);
    // Header plus 12 scattered index, attachment and subtitle lookup pages.
    for (let i = 0; i < 12; i++) await reader.read(SIZE - (i + 1) * PAGE, 12, signal);
    reader.prefetch(resume, signal);
    for (let offset = resume; offset <= lastAudio; offset += MIB) {
      if ((offset - resume) % (2 * MIB) === 0) reader.prefetch(offset, signal);
      const time = timeAt(offset);
      await reader.read(offset, PAGE, signal, 'media'); // laced FLAC block
      reader.notePacket('audio', time, offset);
      // 24 small HEVC packets per second. Inline ASS cues do not note a decoder cursor.
      for (let index = 0; index < 24; index++) {
        const at = offset + PAGE + index * 32 * 1024;
        await reader.read(at, 24 * 1024, signal, 'media');
        reader.notePacket('video', time + index * 41_666, at);
        reader.advance(time + index * 41_666);
      }
      if ((offset - resume) % (72 * MIB) === 0)
        await reader.read(offset + MIB - 96, 96, signal);
    }
    const stalledTime = timeAt(lastAudio) + 1_000_000;
    expect(reader.acquisitionState.playhead).toBe(lastAudio);
    // The audio iterator is in getNext, passing video block headers looking for
    // the next selected FLAC block. It has no packet offset to report yet.
    for (let offset = lastAudio + MIB; offset < boundary; offset += PAGE) {
      if ((offset - resume) % (2 * MIB) === 0) reader.prefetch(offset, signal);
      await reader.read(offset, 12, signal, 'media');
      reader.advance(stalledTime);
    }
    await Bun.sleep(0);
    expect(reader.acquisitionState.runs).toEqual([]);
    expect(reader.acquisitionState.playhead).toBe(lastAudio);
    expect(requests.slice(13)).toEqual(
      Array.from({ length: 3 }, (_, index) => ({ start: resume + index * 64 * MIB, length: 64 * MIB })),
    );
    const tail = requests.length;
    const nextAudio = boundary + 84 * PAGE;
    try {
      for (let offset = boundary; offset < nextAudio; offset += PAGE) {
        if ((offset - resume) % (2 * MIB) === 0) reader.prefetch(offset, signal);
        await reader.read(offset, 12, signal, 'media');
        reader.advance(stalledTime);
      }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'Original metadata cache exceeds its bounded reserve')
        throw error;
      // Before the fix, the completed run has no successor, and the 84th
      // one-page request exceeds the reserve after 83 successful admissions.
      expect(reader.acquisitionState.runs).toEqual([]);
      expect(reader.acquisitionState.playhead).toBe(lastAudio);
      expect(requests.slice(tail)).toEqual(
        Array.from({ length: 84 }, (_, index) => ({ start: boundary + index * PAGE, length: PAGE })),
      );
      throw error;
    }
    expect(requests.slice(tail)).toEqual([{ start: boundary, length: 64 * MIB }]);
    await reader.read(nextAudio, PAGE, signal, 'media');
    reader.notePacket('audio', timeAt(nextAudio), nextAudio);
    reader.notePacket('video', timeAt(nextAudio), nextAudio + PAGE);
    reader.advance(timeAt(nextAudio));
    expect(reader.acquisitionState.playhead).toBe(nextAudio);
    expect(reader.bufferCache.bytes).toBeLessThanOrEqual(reader.bufferCache.limit);
  });
});

test('audio demuxed far ahead of a correct playback cursor stays on forward media ranges', async () => {
  await withReader(async (reader, requests, signal) => {
    // Refs #247, second capture: the cursor follows playback, the audio iterator is 30-39 MB past it.
    const start = 192 * MIB, boundary = start + 64 * MIB, playing = boundary - 30 * MIB;
    const timeAt = (offset: number) => 190_000_000 + (offset - start) / MIB * 800_000;
    await reader.size(signal);
    reader.configureBuffer(1470);
    reader.prefetch(start, signal);
    for (let offset = start; offset < boundary; offset += PAGE) {
      await reader.read(offset, PAGE, signal, 'media');
      reader.notePacket('audio', timeAt(offset), offset);
      if (offset <= playing + 6 * MIB) reader.notePacket('video', timeAt(offset), offset);
      reader.advance(timeAt(Math.min(offset, playing)));
    }
    await Bun.sleep(0);
    expect(reader.acquisitionState.runs).toEqual([]);
    expect(boundary - reader.acquisitionState.playhead!).toBeGreaterThanOrEqual(30 * MIB);
    const tail = requests.length;
    for (let page = 0; page < 100; page++) {
      const offset = boundary + page * PAGE;
      await reader.read(offset, PAGE, signal, 'media');
      reader.notePacket('audio', timeAt(offset), offset);
      reader.advance(timeAt(playing));
    }
    expect(requests.slice(tail)).toEqual([{ start: boundary, length: 64 * MIB }]);
    expect(reader.bufferCache.bytes).toBeLessThanOrEqual(reader.bufferCache.limit);
    // The picture's own packets are still held: nothing the decoder needs was dropped for the audio.
    await reader.read(playing + 6 * MIB, PAGE, signal, 'media');
    expect(requests.length).toBe(tail + 1);
  });
});

test('audio past a paused run fills the cache, waits for playback, and goes on', async () => {
  await withReader(async (reader, requests, signal) => {
    // Refs #247, third capture: the last run stands two pages from its end while the audio is ~75 MB ahead.
    const start = 192 * MIB, boundary = start + 64 * MIB, playing = start + 20 * MIB;
    const timeAt = (offset: number) => 190_000_000 + (offset - start) / MIB * 285_000;
    await reader.size(signal);
    reader.configureBuffer(1470);
    reader.prefetch(start, signal);
    for (let offset = start; offset < boundary - 2 * PAGE; offset += PAGE) {
      await reader.read(offset, PAGE, signal, 'media');
      reader.notePacket('audio', timeAt(offset), offset);
      if (offset <= playing + 12 * MIB) reader.notePacket('video', timeAt(offset), offset);
      reader.advance(timeAt(Math.min(offset, playing)));
    }
    await Bun.sleep(0);
    expect(reader.acquisitionState.runs).toHaveLength(1);
    const cursor = reader.acquisitionState.playhead!;
    // The parser skips the run's last two pages and scans on, as a cluster boundary makes it do.
    let done = 0;
    const scan = (async () => {
      for (let offset = boundary; offset < boundary + 40 * MIB; offset += PAGE) {
        await reader.read(offset, PAGE, signal, 'media');
        reader.notePacket('audio', timeAt(offset), offset);
        done = offset + PAGE;
      }
    })();
    const settled = await Promise.race([scan.then(() => 'done'), Bun.sleep(300).then(() => 'waiting')]);
    expect(settled).toBe('waiting');
    expect(done - cursor).toBeGreaterThan(60 * MIB);
    expect(reader.bufferCache.bytes).toBeLessThanOrEqual(reader.bufferCache.limit);
    // Playback moves on and gives room back; nothing failed meanwhile.
    for (let offset = playing; offset <= boundary; offset += MIB) {
      reader.notePacket('video', timeAt(offset), offset);
      reader.advance(timeAt(offset));
      await Bun.sleep(0);
    }
    await scan;
    expect(done).toBe(boundary + 40 * MIB);
    expect(requests.every(request => request.length > PAGE || request.start < start)).toBe(true);
  });
}, 10_000);

test('a distant subtitle lookup remains a random read and does not retarget the media run', async () => {
  await withReader(async (reader, requests, signal) => {
    await reader.size(signal);
    const media = 832 * MIB, subtitle = SIZE - PAGE;
    reader.prefetch(media, signal);
    await reader.read(media, 12, signal, 'media');
    await reader.read(subtitle, 96, signal);
    await reader.read(subtitle, 96, signal);
    expect(reader.acquisitionState.playhead).toBe(media);
    expect(requests).toEqual([
      { start: 0, length: PAGE },
      { start: media, length: 64 * MIB },
      { start: subtitle, length: PAGE },
    ]);
  });
});

test('the same reader serves MP4 initialization and fragment data over unmarked reads', async () => {
  const fixture = await Bun.file(new URL('./fixtures/fragmented-cea-avc.mp4', import.meta.url)).bytes();
  await withReader(async (reader, requests, signal) => {
    const total = await reader.size(signal);
    const header = await reader.read(0, total, signal);
    const video = initFacts(header.buffer)?.captionVideo;
    expect(video?.format).toEqual({ codec: 'avc', lengthBytes: 4 });
    if (!video) throw new Error('Fixture has no caption-bearing video samples');
    reader.prefetch(0, signal);
    const samples = await reader.read(0, total, signal);
    expect(fragmentCaptions(samples.buffer, video, 0).some((sample) => sample.pairs.length > 0)).toBe(true);
    expect(requests).toEqual([{ start: 0, length: fixture.length }]);
  }, fixture);
});

/** A film whose first long answer breaks off after three and a half pages, on a server that then
 * answers as `after` says. */
async function brokenFilm(broken: 'ends' | 'fails', after: 'resumes' | 'away' | 'changed') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: SOURCE_URL } });
  const size = 16 * PAGE, asked: { range: string; ifRange: string | null }[] = [];
  let cut = false;
  const reader = new RangeReader(SOURCE_URL, async (_url, init) => {
    const headers = new Headers(init.headers), range = headers.get('Range')!;
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
    const start = Number(first), end = Math.min(Number(last) + 1, size);
    asked.push({ range, ifRange: headers.get('If-Range') });
    if (cut && after === 'away') throw new TypeError('Failed to fetch');
    if (cut && after === 'changed') return new Response('new file', { status: 200, headers: { ETag: '"b"' } });
    const breaks = !cut && end - start > PAGE;
    cut ||= breaks;
    const reach = breaks ? start + 3.5 * PAGE : end;
    let at = start;
    return new Response(new ReadableStream({
      pull(controller) {
        if (at === reach) return breaks && broken === 'fails' ? controller.error(new TypeError('network error')) : controller.close();
        const length = Math.min(PAGE / 2, reach - at);
        controller.enqueue(new Uint8Array(length).fill(Math.floor(at / PAGE) + 1));
        at += length;
      },
    }), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end - 1}/${size}`, ETag: '"a"', 'Last-Modified': cut ? 'later' : 'before' } });
  }, () => true);
  const signal = new AbortController().signal;
  try {
    const total = await reader.size(signal);
    reader.configureBuffer(60);
    reader.prefetch(PAGE, signal);
    const at = performance.now();
    const bytes = await reader.read(0, total, signal, 'media').then(value => value, (error: unknown) => error);
    return { bytes, asked, milliseconds: performance.now() - at };
  } finally {
    reader.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

for (const broken of ['ends', 'fails'] as const)
  test(`a film body that ${broken} early is asked for again at the missing byte, at once`, async () => {
    const { bytes, asked, milliseconds } = await brokenFilm(broken, 'resumes');
    expect(bytes).toBeInstanceOf(Uint8Array);
    for (let page = 0; page < 16; page++) expect((bytes as Uint8Array)[page * PAGE + PAGE - 1]).toBe(page + 1);
    expect(asked.filter(request => request.range.startsWith(`bytes=${4 * PAGE}-`))).toEqual([
      { range: `bytes=${4 * PAGE}-${16 * PAGE - 1}`, ifRange: '"a"' },
    ]);
    expect(milliseconds).toBeLessThan(200);
  });

test('a film that changed while its body was cut is never joined to the old bytes', async () => {
  const { bytes } = await brokenFilm('ends', 'changed');
  expect(bytes).toBeInstanceOf(Error);
  expect(String(bytes)).toContain('received200');
});

test('a film whose server stays away is lost only after the picture has stood for a while', async () => {
  const { bytes, asked, milliseconds } = await brokenFilm('fails', 'away');
  expect(String(bytes)).toContain('Original source was lost');
  expect(milliseconds).toBeGreaterThan(5500);
  expect(asked.length).toBeGreaterThan(5);
}, 12000);
