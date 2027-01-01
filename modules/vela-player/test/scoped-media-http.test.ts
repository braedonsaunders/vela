import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Execute the production Apple transport, including URLSession's real redirect behavior.
const appleTest = process.platform === 'darwin' ? test : test.skip;
const scratch = join(homedir(), '.scratch', 'tmp', `vela-scoped-http-${process.pid}`);
const binary = join(scratch, 'probe');
let server: ReturnType<typeof Bun.serve> | undefined;
const seen: { host: string; path: string; headers: Headers; port: number | undefined }[] = [];
let origin = '';
let transientReads = 0;

beforeAll(async () => {
  if (process.platform !== 'darwin') return;
  await mkdir(scratch, { recursive: true });
  const ios = join(import.meta.dir, '..', 'ios');
  const compiler = Bun.spawn(['xcrun', 'swiftc', '-swift-version', '5', '-module-cache-path', join(scratch, 'modules'),
    join(ios, 'MediaAccess.swift'), join(ios, 'ScopedMediaHTTP.swift'), join(ios, 'ScopedAudioAsset.swift'), join(ios, 'SubtitleWindow.swift'), join(ios, 'MediaRedirects.swift'),
    join(import.meta.dir, 'fixtures/scoped-http-probe.swift'), '-o', binary], {
    env: { ...process.env, DEVELOPER_DIR: process.env.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer' }, stdout: 'pipe', stderr: 'pipe',
  });
  const [output, errors, status] = await Promise.all([new Response(compiler.stdout).text(), new Response(compiler.stderr).text(), compiler.exited]);
  if (status !== 0) throw new Error(`Swift transport probe did not compile: ${output}${errors}`);
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url);
    seen.push({ host: url.host, path: url.pathname, headers: new Headers(request.headers), port: server?.requestIP(request)?.port });
    const crossHost = origin.replace('127.0.0.1', 'localhost');
    const redirects: Record<string, string> = {
      '/grant/inside': `${origin}/grant/target`,
      '/grant/outside': `${origin}/outside/target`,
      '/grant/lookalike': `${origin}/granted/target`,
      '/grant/traversal': `${origin}/grant/%2e%2e/outside/target`,
      '/grant/cross': `${crossHost}/grant/target`,
      '/grant/return': `${crossHost}/return`,
      '/return': `${origin}/grant/target`,
    };
    if (url.pathname === '/grant/audio.wav') return Response.redirect(crossHost + '/audio/sample.wav');
    if (url.pathname === '/audio/sample.wav') {
      const samples = Buffer.alloc(44 + 48_000 * 2);
      samples.write('RIFF', 0);
      samples.writeUInt32LE(samples.length - 8, 4);
      samples.write('WAVEfmt ', 8);
      samples.writeUInt32LE(16, 16);
      samples.writeUInt16LE(1, 20);
      samples.writeUInt16LE(1, 22);
      samples.writeUInt32LE(48_000, 24);
      samples.writeUInt32LE(96_000, 28);
      samples.writeUInt16LE(2, 32);
      samples.writeUInt16LE(16, 34);
      samples.write('data', 36);
      samples.writeUInt32LE(samples.length - 44, 40);
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '');
      if (!range) return new Response(null, { status: 400 });
      const start = Number(range[1]);
      const end = Math.min(samples.length - 1, Number(range[2]));
      if (start > end) return new Response(null, {
        status: 416, headers: { 'Content-Range': `bytes */${samples.length}` },
      });
      return new Response(samples.subarray(start, end + 1), {
        status: 206,
        headers: { 'Content-Type': 'audio/wav', 'Content-Range': `bytes ${start}-${end}/${samples.length}` },
      });
    }
    if (url.pathname === '/auxiliary/leave') return Response.redirect(crossHost + '/auxiliary/return');
    if (url.pathname === '/auxiliary/return') return Response.redirect(origin + '/auxiliary/small');
    if (url.pathname === '/auxiliary/small') return new Response('artwork');
    if (url.pathname === '/auxiliary/oversized') return new Response('x'.repeat(2048));
    if (url.pathname === '/auxiliary/chunked') return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(600));
        controller.enqueue(new Uint8Array(600));
        controller.close();
      },
    }));
    if (redirects[url.pathname]) return Response.redirect(redirects[url.pathname]!, 302);
    if (url.pathname === '/grant/stall') return new Promise<Response>(() => {});
    const transient = /^\/grant\/transient-(429|503)$/.exec(url.pathname);
    if (transient && transientReads++ === 0) {
      return new Response(null, { status: Number(transient[1]), headers: { 'Retry-After': '2' } });
    }
    if (url.pathname === '/grant/forbidden') return new Response(null, { status: 403 });
    if (url.pathname === '/grant/unauthorized') return new Response(null, { status: 401 });
    if (url.pathname === '/grant/original-lost') return new Response(null, { status: 409, headers: { 'X-Ether-Playback-Error': 'original_lost' } });
    if (url.pathname === '/grant/window') return new Response(
      'WEBVTT\r\n\r\ncue-1\r\n00:01:00.250 --> 00:01:03.125 align:center\r\n<i>Dialogue &amp; signs</i>\r\n',
      { headers: { 'X-Ether-Subtitle-Complete': '1' } },
    );
    const body = url.pathname === '/grant/oversized' ? 'x'.repeat(2048) : 'media payload';
    return new Response(body, { status: 206, headers: { 'Content-Range': `bytes 0-${body.length - 1}/${body.length}` } });
  } });
  origin = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  server?.stop(true);
  if (process.platform === 'darwin') await rm(scratch, { recursive: true, force: true });
});

async function request(path: string, mode?: string, offOrigin = false) {
  seen.length = 0;
  const child = Bun.spawn([binary, origin, `${offOrigin ? origin.replace('127.0.0.1', 'localhost') : origin}${path}`, ...(mode ? [mode] : [])], { stdout: 'pipe', stderr: 'pipe' });
  const limit = setTimeout(() => child.kill(), 4_000);
  try {
    const [output, errors, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(errors).toBe('');
    return { output, status };
  } finally { clearTimeout(limit); }
}

appleTest('AVPlayer retry classification recognizes numeric and CoreMedia HTTP errors', async () => {
  expect(await request('/grant/target', 'avplayer-status')).toEqual({ output: 'avplayer_status_ok\n', status: 0 });
});

appleTest('same-origin redirects within the grant retain the media headers', async () => {
  expect(await request('/grant/inside')).toEqual({ output: 'received=13\n', status: 0 });
  expect(seen.at(-1)?.headers.get('x-plex-token')).toBe('test-plex');
  expect(seen.at(-1)?.headers.get('authorization')).toBe('Bearer test-authorization');
});

for (const path of ['/grant/cross', '/grant/outside', '/grant/lookalike', '/grant/traversal', '/grant/return']) {
  appleTest(`redirect ${path} drops every grant header and never restores it`, async () => {
    expect((await request(path)).status).toBe(0);
    expect(seen[0]?.headers.get('x-plex-token')).toBe('test-plex');
    for (const hit of seen.slice(1)) {
      for (const header of ['authorization', 'x-plex-token', 'x-emby-token', 'x-plex-product']) expect(hit.headers.get(header)).toBeNull();
      expect(hit.headers.get('range')).toBe('bytes=0-1023');
    }
  });
}

appleTest('an origin that ignores the requested byte bound is refused', async () => {
  expect((await request('/grant/oversized')).status).toBe(1);
});

appleTest('the production reader seeks cached bytes, reports size, closes and creates independent readers', async () => {
  expect(await request('/grant/target', 'reader')).toEqual({ output: 'reader_ok\n', status: 0 });
});

appleTest('cancellation racing the first read never starts a request', async () => {
  expect(await request('/grant/target', 'cancel-before')).toEqual({ output: 'cancelled\n', status: 0 });
  expect(seen).toHaveLength(0);
});

appleTest('cancellation promptly unblocks a stalled native read', async () => {
  const began = Date.now();
  expect(await request('/grant/stall', 'cancel')).toEqual({ output: 'cancelled\n', status: 0 });
  expect(Date.now() - began).toBeLessThan(30_000);
});

appleTest('a retained reader can rewind after cancellation, while final close remains terminal', async () => {
  expect(await request('/grant/target', 'reload')).toEqual({ output: 'reload_ok\n', status: 0 });
});

appleTest('native URL attachments stay within their plan and grant generation and diagnostics omit tokens', async () => {
  const result = await request('/grant/target', 'attachment');
  expect(result.status).toBe(0);
  expect(result.output).toEndWith('attachment_ok\n');
  expect(result.output).toContain('native attachment refused:');
  expect(result.output).not.toContain('never-log-this');
  expect(result.output).not.toContain('transient-secret');
  expect(result.output).not.toContain('api_key');
});

for (const status of [429, 503]) {
  appleTest(`reader honors Retry-After on HTTP ${status} and retries the same range`, async () => {
    transientReads = 0;
    const began = performance.now();
    expect((await request(`/grant/transient-${status}`, 'reader')).status).toBe(0);
    expect(performance.now() - began).toBeGreaterThanOrEqual(2000);
    expect(seen[0]?.headers.get('range')).toBe(seen[1]?.headers.get('range'));
    expect(transientReads).toBeGreaterThan(1);
  });
}
for (const [path, status] of [['/grant/unauthorized', 401], ['/grant/forbidden', 403]] as const) {
  appleTest(`the scoped reader reports HTTP ${status} to the player without retrying`, async () => {
    expect(await request(path, 'refused')).toEqual({ output: `${status}\n`, status: 0 });
    expect(seen).toHaveLength(1);
  });
}

appleTest('reader does not retry forbidden ranges', async () => {
  expect((await request('/grant/forbidden', 'reader')).status).not.toBe(0);
  expect(seen.length).toBe(1);
});

appleTest('original-lost marker and truncated originals are classified for plan refresh', async () => {
  expect(await request('/grant/original-lost', 'original-lost')).toEqual({ output: 'original_lost\n', status: 0 });
  expect(await request('/grant/target', 'truncated-check')).toEqual({ output: 'truncated_check_ok\n', status: 0 });
});

appleTest('stopping a startup redirect lookup cancels its in-flight HTTP request', async () => {
  expect(await request('/grant/stall', 'redirect-cancel')).toEqual({ output: 'redirect_cancelled\n', status: 0 });
  expect(seen.length).toBe(1);
});


appleTest('window requests retain the grant and rebase an overlapping cue to media time', async () => {
  expect(await request('/grant/window?ether_window=1&from_ms=0&ticket=demo%2Bticket', 'subtitle-window')).toEqual({
    output: 'subtitle_window_ok\n', status: 0,
  });
  expect(seen[0]?.headers.get('authorization')).toBe('Bearer test-authorization');
  expect(seen[0]?.headers.get('range')).toBeNull();
});

appleTest('sequential native range requests reuse their HTTP connection', async () => {
  expect(await request('/grant/target', 'reuse')).toEqual({ output: 'reuse_ok\n', status: 0 });
  expect(seen).toHaveLength(3);
  expect(seen[0]?.port).toBeGreaterThan(0);
  expect(new Set(seen.map(hit => hit.port)).size).toBe(1);
});

appleTest('offline auxiliary requests attach headers only on the download origin and never restore them', async () => {
  expect(await request('/auxiliary/small', 'auxiliary')).toEqual({ output: 'auxiliary_ok\n', status: 0 });
  expect(seen[0]?.headers.get('x-plex-token')).toBe('test-plex');
  expect(await request('/auxiliary/small', 'auxiliary', true)).toEqual({ output: 'auxiliary_ok\n', status: 0 });
  expect(seen[0]?.headers.get('x-plex-token')).toBeNull();
  expect(await request('/auxiliary/leave', 'auxiliary')).toEqual({ output: 'auxiliary_ok\n', status: 0 });
  expect(seen.map(hit => hit.headers.get('x-plex-token'))).toEqual(['test-plex', null, null]);
});

for (const path of ['/auxiliary/oversized', '/auxiliary/chunked']) {
  appleTest(`auxiliary responses are bounded for ${path}`, async () => {
    expect(await request(path, 'auxiliary')).toEqual({ output: 'auxiliary_oversized\n', status: 0 });
  });
}

appleTest('AVFoundation loads authenticated progressive audio through the scoped range loader', async () => {
  expect(await request('/grant/audio.wav', 'audio')).toEqual({ output: 'audio_ok\n', status: 0 });
  expect(seen.find(hit => hit.path === '/grant/audio.wav')?.headers.get('x-plex-token')).toBe('test-plex');
  const cdn = seen.filter(hit => hit.path === '/audio/sample.wav');
  expect(cdn.length).toBeGreaterThan(0);
  for (const hit of cdn) expect(hit.headers.get('x-plex-token')).toBeNull();
});

/** One connection per answer: the first says 13 bytes and closes after five. */
async function cutRead(second: string) {
  const requests: string[] = [];
  const cutting = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data(socket, data) {
    requests.push(data.toString());
    if (requests.length > 1) { socket.end(second); return; }
    socket.write('HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nETag: "a"\r\nContent-Range: bytes 0-12/13\r\nContent-Length: 13\r\n\r\nmedia');
    setTimeout(() => socket.end(), 100);
  } } });
  const at = `http://127.0.0.1:${cutting.port}`;
  const child = Bun.spawn([binary, at, `${at}/grant/film`, 'cut'], { stdout: 'pipe', stderr: 'pipe' });
  const limit = setTimeout(() => child.kill(), 4_000), started = performance.now();
  try {
    return { output: (await new Response(child.stdout).text()).trim(), requests, milliseconds: performance.now() - started };
  } finally { clearTimeout(limit); child.kill(); cutting.stop(true); }
}

appleTest('a film body that breaks off is asked for again at once instead of being taken for a lost file', async () => {
  const { output, requests, milliseconds } = await cutRead(
    'HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nETag: "a"\r\nContent-Range: bytes 0-12/13\r\nContent-Length: 13\r\nConnection: close\r\n\r\nmedia payload');
  expect(output).toBe('13 lost=false media payload');
  expect(requests.length).toBe(2);
  expect(requests[1]).toMatch(/range: bytes=0-/i);
  expect(milliseconds).toBeLessThan(900);
});

appleTest('a film that is gone after its body broke off asks for a fresh plan', async () => {
  const { output } = await cutRead('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  expect(output).toStartWith('-1 lost=true');
});
