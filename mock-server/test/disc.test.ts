import { afterAll, beforeAll, expect, test } from 'bun:test';
import { EtherAdapter } from '../../packages/core/src/adapter/ether';
import { VelaError } from '../../packages/core/src/adapter/errors';
import { FakeCredentials } from '../../packages/core/test/helpers';
import type { DiscInput, DiscSession } from '@vela/protocol/disc';
import { launchMock, type RunningMock } from './launch';

let mock: RunningMock;
let api: EtherAdapter;
let credentials: FakeCredentials;
beforeAll(async () => {
  mock = await launchMock({ VELA_MOCK_DISC_MENUS: '1' });
  credentials = new FakeCredentials(null);
  api = new EtherAdapter(mock.url, credentials, 'disc-test');
  credentials.current = await api.signInWithPassword({ username: 'demo', password: 'vela',
    device: credentials.device, idempotencyKey: crypto.randomUUID() });
});
afterAll(async () => { await mock?.stop(); });

const start = (format: string, mode: 'firstPlay' | 'topMenu' = 'topMenu') => api.openDiscSession({
  titleId: `disc-${format}`, idempotencyKey: crypto.randomUUID(), start: mode, viewport: { width: 960, height: 540 }, pointer: true,
});
const send = (s: DiscSession, action: Omit<Extract<DiscInput, { action: 'select' | 'activate' }>, 'revision' | 'idempotencyKey'>
 | Omit<Extract<DiscInput, { action: 'key' }>, 'revision' | 'idempotencyKey'>
 | Omit<Extract<DiscInput, { action: 'playback' }>, 'revision' | 'idempotencyKey'>
 | Omit<Extract<DiscInput, { action: 'pointer' }>, 'revision' | 'idempotencyKey'>) =>
  api.discSessionInput(s.id, { ...action, revision: s.revision, idempotencyKey: crypto.randomUUID() });

test('DVD exposes a looping menu, wakes a poll with scene selection and returns from feature playback', async () => {
  expect((await api.describe()).features.discMenus).toMatchObject({ version: 1, available: true });
  expect((await api.detail('disc-dvd')).title.disc).toEqual({ format: 'dvd', menus: 'scene', menuFormat: 'dvd' });
  const dvd = await start('dvd');
  try {
    const state = dvd.state;
    expect(state.mode).toBe('scene');
    if (state.mode !== 'scene') throw new Error('Missing DVD menu');
    expect(state.scene).toMatchObject({ width: 720, height: 480, aspect: '4:3', background: { kind: 'video', loop: true } });
    expect(state.scene.buttons.map(button => button.label)).toEqual(['Play Movie', 'Scene Selection', 'Bonus Feature', 'Exit']);
    const sprite = await fetch(mock.url + state.scene.buttons[0]!.selected!.atlas);
    expect(sprite.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await sprite.arrayBuffer()).slice(0, 4)).toEqual(Uint8Array.of(137, 80, 78, 71));
    const polled = api.discSessionState(dvd.id, dvd.revision);
    const chapters = await send(dvd, { action: 'activate', button: 'chapters' });
    expect(chapters.state).toMatchObject({ mode: 'scene', scene: { id: 'dvd-chapters', focus: 'chapter-1' } });
    expect(await polled).toEqual(chapters);
    const failure = await send(dvd, { action: 'activate', button: 'play' }).catch(error => error);
    expect(failure).toBeInstanceOf(VelaError);
    expect(failure).toMatchObject({ status: 409, detail: { code: 'stale_revision', details: { session: chapters } } });
    const play = await send(chapters, { action: 'activate', button: 'chapter-1' });
    expect(play.state).toMatchObject({ mode: 'play', plan: { durationSeconds: 8 } });
    if (play.state.mode !== 'play') throw new Error('Missing feature plan');
    const media = await fetch(mock.url + play.state.plan.paths[0]!.url, { headers: { Range: 'bytes=0-31' } });
    expect(media.status).toBe(206);
    expect((await media.arrayBuffer()).byteLength).toBe(32);
    const ended = await send(play, { action: 'playback', event: 'ended', positionSeconds: 8 });
    expect(ended.state).toMatchObject({ mode: 'scene', scene: { id: 'dvd-top' } });
  } finally {
    await api.closeDiscSession(dvd.id, crypto.randomUUID());
  }
  const deletedAgain = await fetch(`${mock.url}/vela/v0/disc-sessions/${dvd.id}`, { method: 'DELETE', headers: {
    Authorization: `Bearer ${credentials.current!.accessToken}`, 'X-Vela-Device-Id': credentials.device.id,
  } });
  expect(deletedAgain.status).toBe(204);
  expect(deletedAgain.headers.get('cache-control')).toBe('no-store');
});

test('a version-specific disc session uses the requested disc even when Blu-ray ranks first', async () => {
  const titleId = 'disc-hdmv';
  const versions = await api.titleVersions(titleId);
  expect(versions.selectedVersionId).toBe('disc-hdmv-bluray');
  expect(versions.versions.map(({ id, disc }) => ({ id, disc }))).toEqual([
    { id: 'disc-hdmv-bluray', disc: { format: 'bluray', menus: 'scene', menuFormat: 'hdmv' } },
    { id: 'disc-hdmv-dvd', disc: { format: 'dvd', menus: 'scene', menuFormat: 'dvd' } },
    { id: 'disc-hdmv-file', disc: undefined },
  ]);
  const { disc } = (await api.detail(titleId)).title;
  expect(disc).toEqual({ format: 'bluray', menus: 'scene', menuFormat: 'hdmv' });
  const open = (versionId: string) => api.openDiscSession({
    titleId, versionId, idempotencyKey: crypto.randomUUID(), start: 'topMenu',
    viewport: { width: 960, height: 540 }, pointer: true,
  });
  const dvd = await open('disc-hdmv-dvd');
  try {
    expect(dvd).toMatchObject({ titleId, format: 'dvd', state: { mode: 'scene', scene: { id: 'dvd-top' } } });
    await expect(open('disc-dvd')).rejects.toMatchObject({ status: 404 });
    await expect(open('disc-hdmv-file')).rejects.toMatchObject({ status: 404 });
  } finally {
    await api.closeDiscSession(dvd.id, crypto.randomUUID());
  }
});

test('HDMV animates its selected button, auto-activates, and masks menu calls for a chapter', async () => {
  const hdmv = await start('hdmv');
  try {
    expect(hdmv.state).toMatchObject({ mode: 'scene', scene: {
      width: 1920, height: 1080, aspect: '16:9',
    } });
    if (hdmv.state.mode !== 'scene') throw new Error('Missing HDMV menu');
    expect(hdmv.state.scene.buttons[0]!.selected!.frames).toHaveLength(2);
    expect(hdmv.state.scene.buttons[1]!.autoActivate).toBe(true);
    expect(Object.keys(hdmv.state.scene.sounds ?? {})).toEqual(['select', 'activate']);
    const sound = await fetch(new URL(hdmv.state.scene.sounds!.select!, mock.url));
    expect(sound.headers.get('content-type')).toBe('audio/wav');
    await sound.arrayBuffer();
    const chapters = await send(hdmv, { action: 'select', button: 'chapters' });
    expect(chapters.state).toMatchObject({ mode: 'scene', scene: { id: 'hdmv-chapters' } });
    const play = await send(chapters, { action: 'activate', button: 'chapter-2' });
    expect(play.state).toMatchObject({ mode: 'play', plan: { positionSeconds: 24, durationSeconds: 32, paths: [{ transport: 'hls', timelineOriginSeconds: 24 }] }, menus: { top: false, popup: false } });
    expect((await send(play, { action: 'key', key: 'topMenu' })).state).toEqual(play.state);
  } finally { await api.closeDiscSession(hdmv.id, crypto.randomUUID()); }
});

test('HDMV preserves feature playback under a popup', async () => {
  const hdmv = await start('hdmv');
  try {
    const play = await send(hdmv, { action: 'activate', button: 'play' });
    const popup = await send(play, { action: 'key', key: 'popupMenu' });
    expect(popup.state).toMatchObject({ mode: 'scene', scene: { overlay: true, id: 'hdmv-popup' } });
    const resumed = await send(popup, { action: 'key', key: 'back' });
    expect(resumed.state).toEqual(play.state);
  } finally { await api.closeDiscSession(hdmv.id, crypto.randomUUID()); }
});

test('BD-J serves a pointer-capable HLS menu and announces a server-driven first-play jump', async () => {
  const stream = await start('bdj', 'firstPlay');
  try {
    expect(stream.state).toMatchObject({ mode: 'stream', stream: { pointer: true, width: 640, height: 360 } });
    if (stream.state.mode !== 'stream') throw new Error('Missing stream menu');
    const url = mock.url + stream.state.stream.plan.paths[0]!.url;
    const manifest = await (await fetch(url)).text();
    expect(manifest).toContain('#EXTM3U');
    expect(manifest).toContain('#EXT-X-MAP:URI="bdj-init.mp4"');
    expect(manifest).not.toContain('#EXT-X-DISCONTINUITY');
    const init = await fetch(new URL('bdj-init.mp4', url));
    expect(init.status).toBe(200);
    expect(init.headers.get('content-type')).toBe('video/mp4');
    const segments = manifest.split('\n').filter(line => line.endsWith('.m4s'));
    expect(segments).toHaveLength(3);
    const [first, second] = await Promise.all(segments.slice(0, 2).map(segment => fetch(new URL(segment, url))));
    for (const response of [first!, second!]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('video/iso.segment');
    }
    const [firstBytes, secondBytes] = await Promise.all([first!.arrayBuffer(), second!.arrayBuffer()]);
    const decodeTime = (bytes: ArrayBuffer) => {
      const at = Buffer.from(bytes).indexOf('tfdt');
      expect(at).toBeGreaterThan(0);
      return new DataView(bytes).getBigUint64(at + 8);
    };
    // The track clock is 12,288 ticks per second (FFmpeg's 24 fps MP4 timescale).
    expect(decodeTime(secondBytes) - decodeTime(firstBytes)).toBe(12_288n);
    const play = await api.discSessionState(stream.id, stream.revision);
    expect(play).toMatchObject({ revision: 2, state: { mode: 'play' } });
  } finally { await api.closeDiscSession(stream.id, crypto.randomUUID()); }
  const pointer = await start('bdj');
  try {
    const clicked = await send(pointer, { action: 'pointer', x: 0.2, y: 0.5, kind: 'press' });
    expect(clicked.state.mode).toBe('play');
  } finally { await api.closeDiscSession(pointer.id, crypto.randomUUID()); }
});
