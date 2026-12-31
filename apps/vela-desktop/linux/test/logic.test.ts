import type { AddressInfo } from 'node:net';
import { test, expect } from 'bun:test';
const { inScope, createProxy } = require('../media-proxy');
const { acceptPlan, physicalBounds } = require('../logic');
test('Linux mpv declares embedded PGS and explicitly declines broker bitmap windows', async () => {
  const { capabilities } = require('../host');
  const caps = await capabilities();
  expect(caps.originalPlayback.demuxContainers).toContain('mkv');
  expect(caps.subtitleFormats).toContain('pgs');
  expect(caps.imageSubtitleWindowFormats).toEqual([]);
});
test('access uses exact origin and path boundary, including decoded paths', () => {
  const grant = { origin:'https://media.example:443',pathPrefix:'/stream',headers:{} };
  expect(inScope('/stream/movie',grant)).toBe(true);
  for (const url of ['/streaming/movie','https://elsewhere/stream/movie','http://media.example/stream/a','/stream/%2e%2e/private','/stream%2f..%2fprivate','/stream/%252e%252e/private','/stream/%2500','https://u:p@media.example/stream/a'])
    expect(inScope(url,grant)).toBe(false);
});
test('generations cannot regress within a session', () => {
  const old = {sessionId:'a',sourceGeneration:3,seekGeneration:4};
  expect(acceptPlan(old,{...old,sourceGeneration:2,seekGeneration:8})).toBe(false);
  expect(acceptPlan(old,{...old,seekGeneration:3})).toBe(false);
  expect(acceptPlan(old,{...old,sessionId:'b',sourceGeneration:0,seekGeneration:0})).toBe(true);
});
test('surface follows content offset and backing scale', () => {
  expect(physicalBounds({x:10,y:20},{x:2,y:3,width:100,height:50},2)).toEqual({x:24,y:46,width:200,height:100});
});
test('proxy rewrites HLS and refuses redirects outside grant before attaching credentials', async () => {
  const http = await import('node:http');
  let leaked = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/outside') { leaked = true; res.end('bad'); }
    else if (req.url === '/media/list.m3u8') { res.setHeader('content-type','application/vnd.apple.mpegurl'); res.end('#EXTM3U\nsegment.ts\n'); }
    else if (req.url === '/media/redirect') { res.writeHead(302,{location:'/outside'}).end(); }
    else { expect(req.headers.authorization).toBe('Bearer private'); res.end('segment'); }
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const proxy = await createProxy({origin,pathPrefix:'/media',headers:{Authorization:'Bearer private'}});
  try {
    const playlist = await (await fetch(proxy.register('/media/list.m3u8'))).text();
    const segment = playlist.split('\n')[1];
    expect(segment.startsWith('http://127.0.0.1:')).toBe(true);
    expect(await (await fetch(segment)).text()).toBe('segment');
    expect((await fetch(proxy.register('/media/redirect'))).status).toBe(502);
    expect(leaked).toBe(false);
  } finally { proxy.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('proxy closes a film body that breaks off, so the player asks for the rest at once', async () => {
  const http = await import('node:http');
  const server = http.createServer((_req, res) => {
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': '1000', 'Content-Range': 'bytes 0-999/1000' });
    res.write('x'.repeat(400));
    setTimeout(() => res.destroy(), 50);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const proxy = await createProxy({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pathPrefix: '/media', headers: {} });
  try {
    const closed = await new Promise<{ bytes: number; milliseconds: number }>((resolve, reject) => {
      const started = performance.now();
      http.get(proxy.register('/media/film.mp4'), res => {
        let bytes = 0;
        res.on('data', chunk => { bytes += chunk.length; });
        res.on('error', () => {});
        res.on('close', () => resolve({ bytes, milliseconds: performance.now() - started }));
      }).on('error', reject);
    });
    expect(closed.bytes).toBe(400);
    expect(closed.milliseconds).toBeLessThan(2000);
  } finally { proxy.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('proxy opens a title-time subtitle window and records complete documents', async () => {
  const http = await import('node:http');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.searchParams.get('from_ms') !== '180000' || url.searchParams.get('ether_window') !== '1' ||
        url.searchParams.get('ticket') !== 'abc+123' || req.headers.authorization !== 'Bearer fixture') {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/vtt', 'X-Ether-Subtitle-Complete': '1' });
    res.end('WEBVTT\n\n00:03:14.000 --> 00:03:18.000\nNew window');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const proxy = await createProxy({ origin, pathPrefix: '/media', headers: { Authorization: 'Bearer fixture' } });
  try {
    const window = { complete: false };
    const route = proxy.registerSubtitleWindow('/media/sub.vtt?ticket=abc%2B123&from_ms=0', 180_000, window);
    const response = await fetch(route);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('00:03:14.000 --> 00:03:18.000');
    expect(window.complete).toBe(true);
  } finally { proxy.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('live never changes rate to recover latency; VOD permits bounded user speed', () => {
  const { playbackRate } = require('../logic');
  expect(playbackRate({channelId:'live'},2)).toBe(1);
  expect(playbackRate({live:{mode:'adaptive'}},.5)).toBe(1);
  expect(playbackRate({},1.5)).toBe(1.5);
  expect(playbackRate({},Infinity)).toBe(1);
  expect(playbackRate({},20)).toBe(4);
});
test('ABI gate compares GLIBC versions numerically and refuses newer loaders', () => {
  const {glibcRequirement}=require('../abi');
  expect(glibcRequirement('GLIBC_2.9 GLIBC_2.3.4 GLIBC_2.35')).toBe('2.35');
  expect(glibcRequirement('GLIBC_2.34 GLIBC_2.2.5')).toBe('2.34');
  expect(() => glibcRequirement('GLIBC_2.38')).toThrow('baseline');
  expect(() => glibcRequirement('GLIBC_ABI_DT_RELR')).toThrow('Unsupported');
  expect(() => glibcRequirement('GLIBC_PRIVATE')).toThrow('Unsupported');
});
test('HDMI ELD lists the sink bitstreams and its widest LPCM', () => {
  const { parseEld } = require('../logic');
  const eld = ['monitor_present\t\t1', 'eld_valid\t\t1', 'monitor_name\t\tSR7015', 'sad_count\t\t5',
    'sad0_coding_type\t[0x1] LPCM', 'sad0_channels\t\t8', 'sad0_rates\t\t[0x1ee0] 32000 44100 48000 88200 96000 176400 192000', 'sad0_bits\t\t[0xe0000] 16 20 24',
    'sad1_coding_type\t[0x2] AC-3', 'sad2_coding_type\t[0x7] DTS', 'sad3_coding_type\t[0xa] E-AC-3/DD+ (Dolby Digital Plus)',
    'sad4_coding_type\t[0xb] DTS-HD', 'sad5_coding_type\t[0xc] MLP (Dolby TrueHD)', 'sad6_coding_type\t[0xa] E-AC-3/DD+ (Dolby Digital Plus)'].join('\n');
  expect(parseEld(eld)).toEqual({ name: 'SR7015', passthrough: ['ac3', 'dts', 'eac3', 'dts-hd', 'truehd'], maxChannels: 8, maxSampleRate: 192000 });
  expect(parseEld(eld.replace('monitor_present\t\t1', 'monitor_present\t\t0'))).toBeNull();
  expect(parseEld('monitor_present\t\t1\neld_valid\t\t0')).toBeNull();
});
test('playback settings and the mpv audio options they make', () => {
  const { playbackSettings, audioOptions } = require('../logic');
  expect(playbackSettings(null)).toEqual({ passthrough: null, exclusive: false, audioDevice: '' });
  expect(playbackSettings({ passthrough: 'off', audioDevice: '$(rm -rf /)' })).toEqual({ passthrough: [], exclusive: false, audioDevice: '' });
  const direct = playbackSettings({ passthrough: ['truehd', 'eac3', 'mp3'], audioDevice: 'alsa/hdmi:CARD=NVidia,DEV=0' });
  expect(direct.passthrough).toEqual(['eac3', 'truehd']);
  // A direct ALSA device only attempts what the receiver's ELD lists, and is exclusive by nature.
  expect(audioOptions(direct, { passthrough: ['ac3', 'eac3'] })).toEqual({ 'audio-device': 'alsa/hdmi:CARD=NVidia,DEV=0', 'audio-spdif': 'eac3', 'audio-exclusive': true, 'audio-channels': 'auto' });
  expect(audioOptions(playbackSettings({}), null)).toEqual({ 'audio-device': 'auto', 'audio-spdif': '', 'audio-exclusive': false, 'audio-channels': 'auto-safe' });
  const pulse = { audioDevice: 'pulse/default' };
  expect(audioOptions(playbackSettings(pulse), null)['audio-spdif']).toBe('');
  expect(audioOptions(playbackSettings({ ...pulse, passthrough: ['eac3'] }), null)['audio-spdif']).toBe('eac3');
  const auto = playbackSettings({ audioDevice: direct.audioDevice, passthrough: 'auto' });
  expect(audioOptions(auto, { passthrough: ['ac3', 'eac3'] })['audio-spdif']).toBe('ac3,eac3');
  expect(audioOptions(auto, null)['audio-spdif']).toBe('');
});
test('subtitle preferences become mpv sub properties', () => {
  const { subtitleProperties } = require('../logic');
  expect(Object.fromEntries(subtitleProperties({ subtitleSize: 'large', subtitleBackground: 'box', subtitleColor: 'yellow', subtitlePosition: 'raised', offsetSeconds: -0.5 })))
    .toEqual({ 'sub-scale': 1.25, 'sub-color': '#FFFFE14D', 'sub-pos': 88, 'sub-border-style': 'background-box', 'sub-shadow-offset': 0, 'sub-back-color': '#B0000000', 'sub-delay': -0.5 });
  expect(subtitleProperties(null)).toEqual([]);
});
test('live plans: channels and Start over; catch-up plays as on-demand', () => {
  const { isLive, isStartOver } = require('../logic');
  expect(isLive({ channelId: 'c1' })).toBe(true);
  expect(isLive({ live: { mode: 'startOver', windowStartSeconds: 0, liveEdgeSeconds: 600, edgeAt: '2026-11-23T10:00:00Z', behindLiveSeconds: 600 } })).toBe(true);
  expect(isStartOver({ live: { mode: 'startOver' } })).toBe(true);
  expect(isLive({ catchUp: { channelId: 'c1', startAt: '2026-11-23T08:00:00Z' }, livePolicy: { latencyProfile: 'auto', targetLatencySeconds: 6 } })).toBe(false);
  expect(isLive(null)).toBe(false);
});
test('the demuxer cache is bounded: live leans back, Start over reads from its first segment', () => {
  const { demuxerOptions } = require('../logic');
  expect(Object.fromEntries(demuxerOptions({}))).toEqual({ 'demuxer-max-bytes': '400MiB', 'demuxer-max-back-bytes': '100MiB', 'demuxer-lavf-o': '' });
  expect(Object.fromEntries(demuxerOptions({ channelId: 'c1', live: { mode: 'adaptive', timeshift: { maxMinutes: 60 } } })))
    .toEqual({ 'demuxer-max-bytes': '192MiB', 'demuxer-max-back-bytes': '128MiB', 'demuxer-lavf-o': '' });
  expect(Object.fromEntries(demuxerOptions({ live: { mode: 'startOver' } }))['demuxer-lavf-o']).toBe('live_start_index=0');
});
test('a channel window is the newest cached range on the position axis', () => {
  const { liveWindow, liveLatency } = require('../logic');
  const plan = { channelId: 'c1', live: { mode: 'adaptive', windowStartSeconds: 1200, liveEdgeSeconds: 4800 } };
  const cacheState = { 'seekable-ranges': [{ start: 2, end: 9 }, { start: 20, end: 320 }] };
  expect(liveWindow({ plan, cacheState, origin: 100, receivedAt: 0, now: 0, segmentSeconds: 4 }))
    .toEqual({ start: 120, edge: 420, latency: 12, segment: 4, source: 'seekable' });
  expect(liveWindow({ plan, cacheState: { 'seekable-ranges': [] }, receivedAt: 0, now: 0 })).toBeNull();
  expect(liveWindow({ plan: {}, cacheState, receivedAt: 0, now: 0 })).toBeNull();
  expect(liveLatency({}, undefined)).toBe(6);
  expect(liveLatency({ livePolicy: { latencyProfile: 'stable', targetLatencySeconds: 20 } }, 4)).toBe(20);
});
test('a Start over window runs from the programme start to the edge grown since the plan arrived', () => {
  const { liveWindow } = require('../logic');
  const plan = { live: { mode: 'startOver', windowStartSeconds: 0, liveEdgeSeconds: 600 } };
  expect(liveWindow({ plan, cacheState: { 'seekable-ranges': [{ start: 0, end: 90 }] }, receivedAt: 1000, now: 31000, segmentSeconds: 4 }))
    .toEqual({ start: 0, edge: 630, latency: 12, segment: 4, source: 'server' });
  expect(liveWindow({ plan, cacheState: { 'seekable-ranges': [{ start: 500, end: 640 }] }, receivedAt: 0, now: 0 })?.edge).toBe(640);
});
test('behind live is told only past the latency, and holds until back within 3 s', () => {
  const { liveSnapshot } = require('../logic');
  const window = { start: 0, edge: 300, latency: 12, segment: 4, source: 'seekable' };
  // Where FFmpeg plays live: three segments short of the newest.
  let report = liveSnapshot(window, 288, false, false);
  expect(report.live).toEqual({ edgeSeconds: 300, windowStartSeconds: 0, driftSeconds: 0, edgeSource: 'seekable', reconnecting: false, delivery: 'available', canCatchUp: false });
  report = liveSnapshot(window, 250, false, false);
  expect(report.behind).toBe(true);
  expect(report.live.driftSeconds).toBe(38);
  expect(report.live.canCatchUp).toBe(true);
  expect(liveSnapshot(window, 283, true, false).behind).toBe(true);
  expect(liveSnapshot(window, 286, true, false).behind).toBe(false);
  expect(liveSnapshot(null, 10, true, true).live).toEqual({ edgeSeconds: null, windowStartSeconds: null, driftSeconds: 0, edgeSource: null, reconnecting: true, delivery: 'unknown', canCatchUp: false });
});
test('live seeks clamp into the window; catch up goes to the edge less the latency; a slid window resumes inside', () => {
  const { clampLiveSeek, catchUpTarget, resumeTarget } = require('../logic');
  const window = { start: 100, edge: 400, latency: 12, segment: 4 };
  expect(clampLiveSeek(window, 50)).toBe(100);
  expect(clampLiveSeek(window, 1000)).toBe(399);
  expect(clampLiveSeek(window, 250)).toBe(250);
  expect(clampLiveSeek({ ...window, start: null }, 250)).toBeNull();
  expect(catchUpTarget(window, 200)).toBe(388);
  expect(catchUpTarget(window, 388)).toBeNull();
  expect(catchUpTarget({ ...window, start: 395 }, 300)).toBe(395.05);
  expect(resumeTarget(window, 60)).toBe(105);
  expect(resumeTarget(window, 150)).toBeNull();
});
test('a server move of a timeshifted channel lands inside what mpv holds, or reopens the stream', () => {
  const { serverSeekTarget } = require('../logic');
  const window = { start: 0, edge: 56, latency: 12, segment: 4 };
  const at = (positionSeconds: number, liveEdgeSeconds = 58) => ({ positionSeconds, live: { liveEdgeSeconds } });
  // Go live after a short pause: the server answers position = edge.
  expect(serverSeekTarget(window, 34, at(58))).toBe(44);
  // Already live: nothing to move.
  expect(serverSeekTarget(window, 44, at(58))).toBe(44);
  // mpv stopped reading during a long pause: its newest moment is no longer live.
  expect(serverSeekTarget(window, 34, at(358, 358))).toBeNull();
  // A rewind inside the buffer, and one to before it.
  expect(serverSeekTarget(window, 44, at(20))).toBe(20);
  expect(serverSeekTarget({ ...window, start: 30 }, 44, at(20))).toBeNull();
  // Beyond what mpv holds, but not live either.
  expect(serverSeekTarget(window, 44, at(200, 400))).toBeNull();
  expect(serverSeekTarget({ ...window, start: null }, 44, at(20))).toBeNull();
  expect(serverSeekTarget(null, 44, at(20))).toBeNull();
});
test('a channel is timeshifted by its current plan, not by the plan it opened with', () => {
  const { isTimeshifted } = require('../logic');
  // Nothing published yet: the server leaves the window out.
  expect(isTimeshifted({ channelId: 'c1', live: { mode: 'adaptive' } })).toBe(false);
  expect(isTimeshifted({ channelId: 'c1', live: { mode: 'adaptive', timeshift: { maxMinutes: 60 }, liveEdgeSeconds: 56 } })).toBe(true);
  expect(isTimeshifted({ live: { mode: 'startOver', timeshift: { maxMinutes: 60 } } })).toBe(false);
  expect(isTimeshifted({})).toBe(false);
});
test('the live latency follows the segments published, not the ceiling announced', () => {
  const { liveLatency, playlistSegmentSeconds } = require('../logic');
  const playlist = (...seconds: number[]) => `#EXTM3U\n#EXT-X-TARGETDURATION:5\n${seconds.map((s, i) => `#EXTINF:${s.toFixed(9)},\n${i}.m4s\n`).join('')}`;
  expect(playlistSegmentSeconds(playlist(5, 1, 2, 2.002))).toBe(2.002);
  expect(liveLatency({}, playlistSegmentSeconds(playlist(1, 2, 2)))).toBe(6);
  expect(liveLatency({}, playlistSegmentSeconds(playlist(4, 5, 4)))).toBe(15);
  expect(playlistSegmentSeconds(playlist())).toBe(5);
  expect(playlistSegmentSeconds('#EXTM3U\n')).toBeNull();
});
test('proxy keeps the media playlist segment length for the live latency', async () => {
  const http = await import('node:http');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type','application/vnd.apple.mpegurl');
    res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:6.000,\nsegment-10.ts\n');
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const proxy = await createProxy({origin:`http://127.0.0.1:${(server.address() as AddressInfo).port}`,pathPrefix:'/live',headers:{}});
  try {
    expect(proxy.segmentSeconds()).toBeNull();
    await (await fetch(proxy.register('/live/index.m3u8'))).text();
    expect(proxy.segmentSeconds()).toBe(6);
  } finally { proxy.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('timeshift startup maps the requested broadcast position to a media segment and an mpv-local seek', () => {
  const { timeshiftLanding, demuxerOptions } = require('../logic');
  const playlist = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:90\n#EXTINF:3.5,\na\n#EXTINF:4.75,\nb\n#EXTINF:5,\nc\n#EXTINF:2,\nd\n';
  const live = { mode: 'adaptive', timeshift: { maxMinutes: 60 }, anchor: { mediaSequence: 92, windowStartSeconds: 908.25 } };
  const headers = new Headers({ 'X-Ether-Live-Media-Sequence': '90', 'X-Ether-Live-Window-Start': '1000' });
  expect(timeshiftLanding(playlist, headers, live, 1004.5)).toEqual({ offset: 3.5, segmentStart: 1003.5, position: 1004.5 });
  expect(timeshiftLanding(playlist, headers, live, 1000)).toEqual({ offset: 0, segmentStart: 1000, position: 1000 });
  expect(timeshiftLanding(playlist, new Headers(), live, 909)).toEqual({ offset: 8.25, segmentStart: 908.25, position: 909 });
  expect(timeshiftLanding(playlist, new Headers(), {}, 909)).toBeNull();
  expect(timeshiftLanding(playlist + "#EXT-X-ENDLIST\n", headers, live, 1004.5)).toBeNull();
  for (const target of [null, 999, 1015.25]) {
    expect(timeshiftLanding(playlist, headers, live, target)).toEqual({ offset: 3.5, segmentStart: 1003.5, position: 1003.5 });
  }
  expect(Object.fromEntries(demuxerOptions({ live }, true))['demuxer-lavf-o']).toBe('prefer_x_start=1');
});

test('switches between embedded, off, and external subtitles through one applied selection', async () => {
  const { applySubtitle } = require('../logic');
  const tracks = [
    { id: 7, type: 'sub', 'ff-index': 2 },
    { id: 8, type: 'sub', external: true, 'ff-index': 2 },
    { id: 9, type: 'sub', external: true },
  ];
  const embedded = { id: 'embedded', streamIndex: 2 };
  const external = { id: 'external', delivery: { kind: 'external', url: '/captions.vtt' } };
  const commands: unknown[][] = [];
  const command = async (...args: unknown[]) => { commands.push(args); };
  let applied;
  for (const track of [embedded, null, null, embedded, external, embedded, external, null, external]) {
    applied = await applySubtitle(applied, track, tracks, command, (url: string) => 'local:' + url);
  }
  expect(commands).toEqual([
    ['set_property', 'sid', 7], ['set_property', 'sid', 'no'],
    ['set_property', 'sid', 7], ['sub-add', 'local:/captions.vtt', 'select'],
    ['set_property', 'sid', 7], ['sub-add', 'local:/captions.vtt', 'select'],
    ['set_property', 'sid', 'no'], ['sub-add', 'local:/captions.vtt', 'select'],
  ]);
});

test('a new live plan starts at the playlist edge unless it names a viewer seek or Start over', () => {
  const { requestedLiveStart, timeshiftLanding, liveClockOrigin } = require('../logic');
  const plan = { seekGeneration: 1, sourceGeneration: 1, positionSeconds: 120, live: { mode: 'adaptive', liveEdgeSeconds: 240 } };
  const playlist = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n' +
    Array.from({ length: 24 }, (_, i) => `#EXTINF:10,\nseg-${i}.ts\n`).join('');
  const headers = new Headers({ 'X-Ether-Live-Media-Sequence': '0', 'X-Ether-Live-Window-Start': '0' });
  expect(timeshiftLanding(playlist, headers, plan.live, requestedLiveStart(plan, true)).position).toBe(210);
  expect(timeshiftLanding(playlist, headers, plan.live, requestedLiveStart({ ...plan, sourceGeneration: 2 }, true)).position).toBe(120);
  expect(requestedLiveStart(plan, false)).toBe(120);
  const landing = { offset: 348, segmentStart: 724, position: 725 };
  expect(liveClockOrigin(landing, 348.125)).toBe(376);
  expect(liveClockOrigin(landing, 0.125)).toBe(724);
  expect(requestedLiveStart({ ...plan, timeshiftRecoveryAtMs: 1000 }, true)).toBe(120);
  expect(requestedLiveStart({ ...plan, seekGeneration: 2 }, true)).toBe(120);
  expect(requestedLiveStart({ ...plan, seekGeneration: 2, positionSeconds: 240 }, false)).toBeNull();
  expect(requestedLiveStart({ ...plan, seekGeneration: 2, positionSeconds: 244 }, false)).toBeNull();
  expect(requestedLiveStart({ ...plan, positionSeconds: 0, live: { mode: 'startOver' } }, true)).toBe(0);
});

test('a channel another encoder takes over is played to that point and opened again there', async () => {
  const { followEncoder, timeshiftLanding } = require('../logic');
  const head = (sequence: number) => `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n`;
  const first = (query: string, ...ids: number[]) => `#EXT-X-MAP:URI="/live/init.mp4?t=${query}"\n` + ids.map(id => `#EXTINF:2.0,\n${id}.m4s\n`).join('');
  const second = (...ids: number[]) => '#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="/live/init-2.mp4"\n' + ids.map(id => `#EXTINF:1.0,\n${id}.m4s\n`).join('');
  const opened = new Map();
  const follow = (playlist: string, encoders = opened) => followEncoder(playlist, '/live/index.m3u8', encoders);
  const before = head(10) + first('1', 10, 11), both = head(11) + first('3', 11) + second(12), after = head(12) + second(12, 13);
  expect(follow(before)).toEqual({ playlist: before, skipped: [], ended: false });
  expect(follow(head(10) + first('2', 10, 11)).ended).toBe(false);
  expect(follow(both)).toEqual({ playlist: head(11) + first('3', 11) + '#EXT-X-ENDLIST\n', skipped: [], ended: true });
  expect(follow(after)).toEqual({ playlist: head(12) + '#EXT-X-ENDLIST\n', skipped: [], ended: true });
  // Opened again: only the next encoder, on the channel's clock.
  const next = new Map(), reopened = follow(both, next);
  expect(reopened).toEqual({ playlist: head(12) + second(12), skipped: [2], ended: false });
  const headers = new Headers({ 'X-Ether-Live-Media-Sequence': '11', 'X-Ether-Live-Window-Start': '100' });
  expect(timeshiftLanding(reopened.playlist, headers, {}, 102, reopened.skipped)).toEqual({ offset: 0, segmentStart: 102, position: 102 });
  expect(follow(after, next)).toEqual({ playlist: after, skipped: [], ended: false });
});
