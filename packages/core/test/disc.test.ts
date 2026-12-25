import { expect, test } from 'bun:test';
import { hasDiscMenus, type DiscMenus } from '../src/adapter/capabilities';
import type { Connection } from '../src/adapter/connection';
import { VelaError } from '../src/adapter/errors';
import { mediaPlan } from '../src/protocol/media';
import { nextButton, spriteFrame } from '../src/disc/scene';
import { Disc, initialDisc } from '../src/store/disc';
import { endSession } from '../src/store/auth';
import type { Session } from '../src/store/session';
import type { VelaState } from '../src/store';
import { StateBox } from '../src/store/state';
import type { DiscInput, DiscMenusFeature, DiscSession, MenuScene, Sprite } from '../src/wire';
import { FakeCredentials } from './helpers';

const rect = { x: 0, y: 0, width: 10, height: 10 };
const scene: MenuScene = {
  id: 'top', width: 720, height: 480, aspect: '4:3', overlay: false, layers: [], focus: 'a',
  buttons: [
    { id: 'a', rect, neighbours: { right: 'hidden', left: 'missing' } },
    { id: 'hidden', rect, disabled: true, neighbours: { right: 'b', left: 'hidden' } },
    { id: 'b', rect, neighbours: { left: 'hidden' } },
  ],
};
const value = (revision: number, page = scene): DiscSession => ({
  id: 'disc-id', titleId: 'title-id', format: 'dvd', revision, state: { mode: 'scene', scene: page },
});
const feature: DiscMenusFeature = { available: true, version: 1, formats: ['dvd'] };

test('disc focus follows authored links through disabled buttons and stops at broken links and cycles', () => {
  expect(nextButton(scene, undefined, 'right')).toBe('a');
  expect(nextButton(scene, 'a', 'right')).toBe('b');
  expect(nextButton(scene, 'a', 'left')).toBe('a');
  expect(nextButton(scene, 'b', 'left')).toBe('b');
  expect(nextButton({ ...scene, buttons: [] }, undefined, 'down')).toBeUndefined();
});

test('sprite frame clock respects exact boundaries, repeats and holds the last frame', () => {
  const sprite: Sprite = { atlas: 'atlas.png', loop: true, frames: [
    { rect, durationMs: 80 },
    { rect: { ...rect, x: 10 }, durationMs: 160 },
  ] };
  expect(spriteFrame(sprite, -1)).toBe(sprite.frames[0]);
  expect(spriteFrame(sprite, 79.9)).toBe(sprite.frames[0]);
  expect(spriteFrame(sprite, 80)).toBe(sprite.frames[1]);
  expect(spriteFrame(sprite, 239.9)).toBe(sprite.frames[1]);
  expect(spriteFrame(sprite, 240)).toBe(sprite.frames[0]);
  expect(spriteFrame({ ...sprite, loop: false }, 800)).toBe(sprite.frames[1]);
  expect(spriteFrame({ ...sprite, frames: [] }, 0)).toBeUndefined();
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(overrides: Partial<DiscMenus> = {}, advertised: DiscMenusFeature = feature, ready?: Promise<void>, origin = 'http://ether.test') {
  const box = new StateBox({ disc: initialDisc } as VelaState);
  const poll: { after: number; signal?: AbortSignal; reply: ReturnType<typeof gate<DiscSession>> }[] = [];
  const closed: string[] = [];
  const events: string[] = [];
  let key = 0;
  let reset!: () => void;
  const credentials = new FakeCredentials();
  const adapter: DiscMenus = {
    openDiscSession: async () => value(1),
    discSessionState: (_id, after, signal) => {
      const reply = gate<DiscSession>();
      signal?.addEventListener('abort', () => reply.resolve(value(after)), { once: true });
      poll.push({ after, signal, reply });
      return reply.promise;
    },
    discSessionInput: async (_id, input) => value(input.revision + 1),
    closeDiscSession: async id => { closed.push(id); events.push('delete'); },
    ...overrides,
  };
  const connection = { record: { origin }, credentials, plan: (plan: Parameters<typeof mediaPlan>[0]) => mediaPlan(plan, origin),
    adapter: { ...adapter, revokeSession: async () => { events.push('revoke'); } } } as unknown as Connection;
  const session = {
    selected: () => connection, ready: async () => { await ready; return connection; },
    onReset: (listener: () => void) => { reset = listener; },
    knowFeatures: async () => {}, negotiate: async () => {}, features: { discMenus: advertised },
    key: () => `key-${++key}`, tokens: () => credentials.get(),
  } as unknown as Session;
  const disc = new Disc(box, session);
  return { disc, state: () => box.get().disc, connection, session, poll, closed, events, reset: () => reset() };
}

async function eventually(predicate: () => boolean, timeout = 60_000): Promise<void> {
  const until = Date.now() + timeout;
  while (!predicate() && Date.now() < until) await Bun.sleep(5);
  expect(predicate()).toBe(true);
}

const open = (disc: Disc) => disc.open('title-id', { start: 'topMenu', viewport: { width: 400, height: 225 }, pointer: true });
const stale = (session: DiscSession) => new VelaError({
  class: 'conflict', code: 'stale_revision', message: 'Stale', retry: { allowed: false },
  ...{ detail: { session } },
}, 409);

test('requires disc menu capability v1, and forwards the display facts', async () => {
  const unsupported = fixture({}, { ...feature, available: false });
  expect(hasDiscMenus(unsupported.connection.adapter, { ...feature, version: 2 } as unknown as DiscMenusFeature)).toBe(false);
  await open(unsupported.disc);
  expect(unsupported.state().status).toBe('error');
  expect(unsupported.poll).toHaveLength(0);
  const supported = fixture({
    openDiscSession: async request => {
      expect(request).toMatchObject({ viewport: { width: 400, height: 225 }, pointer: true, titleId: 'title-id', start: 'topMenu', idempotencyKey: 'key-1' });
      return value(1);
    },
  });
  try {
    const opened = open(supported.disc);
    expect(supported.state().status).toBe('starting');
    await opened;
    expect(supported.state()).toMatchObject({ status: 'active', focus: 'a' });
  } finally { await supported.disc.close(); }
});

const playing = (menus: { top: boolean; popup: boolean }): DiscSession => ({
  ...value(1),
  state: { mode: 'play', menus, plan: {
    titleId: 'title-id', sessionId: 'media-id', revision: 1, sourceGeneration: 1, seekGeneration: 1,
    positionSeconds: 24, selectedPathId: 'feature', state: 'ready',
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
    paths: [], fallback: { state: 'unsupported' },
  } },
});

test('return to menu sends topMenu and waits for an interactive scene after an acknowledgement', async () => {
  const chapter = playing({ top: true, popup: true });
  const writes: DiscInput[] = [];
  const f = fixture({
    openDiscSession: async () => chapter,
    discSessionInput: async (_id, input) => { writes.push(input); return chapter; },
  });
  try {
    await open(f.disc);
    const returning = f.disc.returnToMenu();
    await eventually(() => writes.length === 1);
    expect(writes).toMatchObject([{ action: 'key', key: 'topMenu', revision: 1 }]);
    f.poll[0]!.reply.resolve({ ...value(2), state: { ...value(2).state, preparing: true } });
    await eventually(() => f.poll.length === 2);
    f.poll[1]!.reply.resolve(value(3));
    expect(await returning).toBe(true);
    expect(f.closed).toEqual([]);
  } finally { await f.disc.close(); }
});

test('Back reopens a masked chapter and restores its submenu and selected chapter', async () => {
  const chapters = { ...scene, id: 'scenes' };
  const writes: DiscInput[] = [];
  let opened = 0;
  const f = fixture({
    openDiscSession: async request => {
      opened++;
      expect(request).toMatchObject({ start: 'topMenu', viewport: { width: 400, height: 225 }, pointer: true });
      return { ...value(1), id: `disc-${opened}` };
    },
    discSessionInput: async (id, input) => {
      writes.push(input);
      const next = input.revision + 1;
      const answer = input.action === 'activate' && input.button === 'b'
        ? { ...playing({ top: false, popup: false }), revision: next }
        : value(next, { ...chapters, focus: input.action === 'select' ? input.button : 'a' });
      return { ...answer, id };
    },
  });
  try {
    await open(f.disc);
    await f.disc.activate('a');
    await f.disc.activate('b');
    expect(f.state().session?.state.mode).toBe('play');
    expect(await f.disc.returnToMenu()).toBe(true);
    await eventually(() => writes.length === 4);
    expect(writes).toMatchObject([
      { action: 'activate', button: 'a' },
      { action: 'activate', button: 'b' },
      { action: 'activate', button: 'a' },
      { action: 'select', button: 'b' },
    ]);
    expect(f.closed).toEqual(['disc-1']);
    expect(f.state()).toMatchObject({ focus: 'b', session: { id: 'disc-2', state: { mode: 'scene', scene: { id: 'scenes' } } } });
  } finally { await f.disc.close(); }
});

test('return to menu uses popupMenu when only a popup is available', async () => {
  const f = fixture({
    openDiscSession: async () => playing({ top: false, popup: true }),
    discSessionInput: async (_id, input) => {
      expect(input).toMatchObject({ action: 'key', key: 'popupMenu' });
      return value(2, { ...scene, overlay: true });
    },
  });
  try {
    await open(f.disc);
    expect(await f.disc.returnToMenu()).toBe(true);
  } finally { await f.disc.close(); }
});

test('return to menu reports failure for an unavailable menu, a rejection or an ended state', async () => {
  for (const result of ['unavailable', 'rejected', 'ended'] as const) {
    const writes: DiscInput[] = [];
    const f = fixture({
      openDiscSession: async () => playing({ top: result !== 'unavailable', popup: false }),
      discSessionInput: async (_id, input) => {
        writes.push(input);
        if (result === 'rejected') throw new Error('Menu key refused');
        return { ...value(2), state: { mode: 'ended', reason: 'stopped' } };
      },
    });
    try {
      await open(f.disc);
      expect(await f.disc.returnToMenu()).toBe(false);
      expect(writes.map(input => input.action)).toEqual(result === 'unavailable' ? [] : ['key']);
    } finally { await f.disc.close(); }
  }
});

test('a failed Stop says so, and pressing Stop again sends it again and ends the feature', async () => {
  const writes: DiscInput[] = [];
  const f = fixture({
    openDiscSession: async () => playing({ top: true, popup: false }),
    discSessionInput: async (_id, input) => {
      writes.push(input);
      if (writes.length === 1) throw new Error('network unavailable');
      return { ...value(2), state: { mode: 'ended', reason: 'stopped' } };
    },
  });
  try {
    await open(f.disc);
    expect(await f.disc.playback('stopped', 30)).toBe(false);
    expect(f.state().status).toBe('active');
    expect(await f.disc.playback('stopped', 30)).toBe(true);
    expect(writes).toMatchObject([
      { action: 'playback', event: 'stopped', positionSeconds: 30 },
      { action: 'playback', event: 'stopped', positionSeconds: 30 },
    ]);
    await eventually(() => f.state().status === 'idle' && f.closed.length === 1);
  } finally { await f.disc.close(); }
});

test('disc creation waits for the current playback declaration', async () => {
  const declared = gate<void>();
  const sequence: string[] = [];
  const f = fixture({ openDiscSession: async () => { sequence.push('open'); return value(1); } });
  f.session.negotiate = async (api) => {
    expect(api).toBe(f.connection.adapter);
    sequence.push('declare');
    await declared.promise;
  };
  try {
    const opening = open(f.disc);
    await eventually(() => sequence.length === 1);
    expect(sequence).toEqual(['declare']);
    declared.resolve();
    await opening;
    expect(sequence).toEqual(['declare', 'open']);
  } finally { await f.disc.close(); }
});

test('focus updates immediately, serializes select and activate, and ignores late poll answers', async () => {
  const selected = gate<DiscSession>();
  const writes: DiscInput[] = [];
  const f = fixture({ discSessionInput: async (_id, input) => {
    writes.push(input);
    return input.action === 'select' ? selected.promise : value(3, { ...scene, id: 'new-page' });
  } });
  try {
    await open(f.disc);
    await f.disc.key('right');
    expect(f.state().focus).toBe('b');
    const activated = f.disc.key('ok');
    expect(writes).toHaveLength(1);
    selected.resolve(value(2, { ...scene, focus: 'b' }));
    await activated;
    expect(writes).toMatchObject([{ action: 'select', button: 'b', revision: 1 }, { action: 'activate', button: 'b', revision: 2 }]);
    f.poll[0]!.reply.resolve(value(2));
    await eventually(() => f.poll.length === 2);
    expect(f.poll[1]!.after).toBe(3);
    expect(f.state()).toMatchObject({ session: { revision: 3, state: { scene: { id: 'new-page' } } } });
  } finally {
    await f.disc.close();
  }
  expect(f.poll[1]!.signal?.aborted).toBe(true);
  expect(f.closed).toEqual(['disc-id']);
});

test('adopts stale revisions and retries a surviving button once with a fresh key', async () => {
  const writes: DiscInput[] = [];
  const f = fixture({ discSessionInput: async (_id, input) => {
    writes.push(input);
    if (writes.length === 1) throw stale(value(4, { ...scene, id: 'second' }));
    return value(5, { ...scene, id: 'third' });
  } });
  try {
    await open(f.disc);
    await f.disc.activate('a');
    expect(f.state().session?.revision).toBe(5);
    expect(writes.map(write => write.revision)).toEqual([1, 4]);
    expect(writes[0]!.idempotencyKey).not.toBe(writes[1]!.idempotencyKey);
  } finally { await f.disc.close(); }
});

test('adopts stale revisions without replaying a button that disappeared', async () => {
  let attempts = 0;
  const f = fixture({ discSessionInput: async () => {
    attempts++;
    throw stale(value(4, { ...scene, buttons: [], focus: undefined }));
  } });
  try {
    await open(f.disc);
    await f.disc.activate('a');
    expect(attempts).toBe(1);
    expect(f.state().session?.revision).toBe(4);
    expect(f.state().focus).toBeUndefined();
  } finally { await f.disc.close(); }
});

test('poll backs off on a transient error, then closes when the disc ends', async () => {
  let calls = 0;
  const finished = gate<DiscSession>();
  const f = fixture({ discSessionState: async () => {
    if (++calls === 1) throw new Error('network unavailable');
    return finished.promise;
  } });
  try {
    await open(f.disc);
    await Bun.sleep(30);
    expect(calls).toBe(1);
    await eventually(() => calls === 2);
    finished.resolve({ ...value(2), state: { mode: 'ended', reason: 'stopped' } });
    await eventually(() => f.state().status === 'idle' && f.closed.length === 1);
  } finally { await f.disc.close(); }
});

test('sign-out aborts the poll and deletes before revoking credentials', async () => {
  const f = fixture();
  await open(f.disc);
  await endSession(f.connection, f.session);
  expect(f.events).toEqual(['delete', 'revoke']);
  expect(f.poll[0]!.signal?.aborted).toBe(true);
  expect(f.state()).toEqual(initialDisc);
});

test('closing a pending open deletes the late grant without starting a poll', async () => {
  const pending = gate<DiscSession>();
  let requested = false;
  const f = fixture({ openDiscSession: () => { requested = true; return pending.promise; } });
  const opened = open(f.disc);
  await eventually(() => requested);
  const closed = f.disc.close();
  pending.resolve(value(1));
  await Promise.all([opened, closed]);
  expect(f.closed).toEqual(['disc-id']);
  expect(f.poll).toHaveLength(0);
  expect(f.state()).toEqual(initialDisc);
});

test('sign-out does not wait for an open that is still checking viewer readiness', async () => {
  const readiness = gate<void>();
  const f = fixture({ openDiscSession: async () => { throw new Error('Should not reach create'); } }, feature, readiness.promise);
  const opened = open(f.disc);
  await Bun.sleep(0);
  try {
    await endSession(f.connection, f.session);
    expect(f.events).toEqual(['revoke']);
    expect(f.state()).toEqual(initialDisc);
  } finally {
    readiness.resolve();
    await opened;
  }
});

test('a stream error remounts only after one fresh probe and the second error closes the disc', async () => {
  const retry = gate<void>();
  let requests = 0;
  const media = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch() {
      if (++requests > 1) await retry.promise;
      return new Response('#EXTM3U\n#EXTINF:1,\nsegment.m4s\n');
    },
  });
  const stream: DiscSession = {
    ...value(1), format: 'bdj',
    state: {
      mode: 'stream', stream: {
        width: 640, height: 360, pointer: true,
        plan: {
          titleId: 'title-id', sessionId: 'media-id', revision: 1, sourceGeneration: 1, seekGeneration: 1,
          positionSeconds: 0, selectedPathId: 'menu', state: 'ready', live: { mode: 'low-delay' },
          audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
          paths: [{ id: 'menu', kind: 'remux', transport: 'hls', readiness: 'ready',
            url: '/sessions/media/media-id/grant/index.m3u8', mimeType: 'application/vnd.apple.mpegurl', qualities: [], boundaries: [] }],
          fallback: { state: 'unsupported' },
        },
      },
    },
  };
  const f = fixture({ openDiscSession: async () => stream }, feature, undefined, media.url.origin);
  try {
    await open(f.disc);
    await eventually(() => f.state().status === 'active');
    const first = f.state().streamAttempt!;
    f.disc.streamFailed(first);
    expect(f.state().status).toBe('starting');
    expect(f.state().streamAttempt).toBeUndefined();
    f.poll[0]!.reply.resolve({ ...stream, revision: 2 });
    await eventually(() => f.state().session?.revision === 2);
    f.disc.streamFailed(first);
    await eventually(() => requests === 2);
    expect(f.state().status).toBe('starting');
    retry.resolve();
    await eventually(() => f.state().status === 'active');
    const second = f.state().streamAttempt!;
    expect(second).not.toBe(first);
    f.disc.streamFailed(first);
    expect(f.state().status).toBe('active');
    f.disc.streamFailed(second);
    expect(f.state()).toMatchObject({ status: 'error', error: 'The player could not play the disc menu stream.' });
    expect(requests).toBe(2);
    await eventually(() => f.closed.length === 1);
  } finally {
    retry.resolve();
    await f.disc.close();
    media.stop(true);
  }
});

test.each(['feature', 'chapter'] as const)('Back restores a streamed BD-J menu after %s playback published before the input reply', async entry => {
  const media = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response('#EXTM3U\n#EXTINF:1,\nsegment.m4s\n'),
  });
  const chapterPlan = {
    titleId: 'title-id', sessionId: 'feature', revision: 1, sourceGeneration: 1, seekGeneration: 1,
    positionSeconds: 522, selectedPathId: 'primary', state: 'ready',
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
    paths: [{ id: 'primary', kind: 'remux', transport: 'hls', readiness: 'ready',
      url: '/sessions/media/feature/grant/chapter.m3u8', mimeType: 'application/vnd.apple.mpegurl', qualities: [], boundaries: [],
      timelineOriginSeconds: 520 }],
    fallback: { state: 'unsupported' },
  } satisfies Parameters<typeof mediaPlan>[0];
  const menuStream = { width: 1920, height: 1080, pointer: true,
    touch: { planeWidth: 1920, planeHeight: 1080, pointerUnsupported: true },
    plan: { ...chapterPlan, sessionId: 'rendered-menu', positionSeconds: 0, live: { mode: 'low-delay' as const } } };
  const menu: DiscSession = { ...value(1), format: 'bdj', state: { mode: 'stream', stream: menuStream } };
  const inputReply = gate<DiscSession>();
  const received: DiscInput[] = [];
  let opens = 0;
  const f = fixture({
    openDiscSession: async () => { opens++; return menu; },
    discSessionInput: async (_id, input) => {
      received.push(input);
      return input.action === 'key' && input.key === 'ok' ? inputReply.promise : { ...menu, revision: input.revision + 1 };
    },
  }, { ...feature, formats: ['bdj'] }, undefined, media.url.origin);
  try {
    await open(f.disc);
    await eventually(() => f.state().status === 'active');
    await f.disc.pointer(0.5, 0.5, 'press');
    expect(received).toHaveLength(0);
    if (entry === 'chapter') await f.disc.key('right');
    const input = f.disc.key('ok');
    await eventually(() => received.length === (entry === 'chapter' ? 2 : 1));
    expect(received.at(-1)).toMatchObject({ action: 'key', key: 'ok' });
    f.poll[0]!.reply.resolve({ ...menu, revision: 4, state: {
      mode: 'play', plan: chapterPlan, menus: { top: true, popup: false },
    } });
    await eventually(() => f.state().session?.revision === 4);
    inputReply.resolve({ ...menu, revision: 3 });
    await input;
    expect(f.state().streamAttempt).toBeUndefined();
    expect(f.state().session?.state).toMatchObject({
      mode: 'play', plan: { sessionId: 'feature', positionSeconds: 522, paths: [{ timelineOriginSeconds: 520 }] },
    });
    expect(await f.disc.returnToMenu()).toBe(true);
    expect(opens).toBe(1);
    expect(f.closed).toEqual([]);
    expect(f.state().session?.state.mode).toBe('stream');
    expect(received).toMatchObject(entry === 'chapter' ? [
      { action: 'key', key: 'right' }, { action: 'key', key: 'ok' }, { action: 'key', key: 'topMenu' },
    ] : [{ action: 'key', key: 'ok' }, { action: 'key', key: 'topMenu' }]);
    f.poll[1]!.reply.resolve({ ...menu, revision: 5 });
    await eventually(() => f.poll.length >= 3);
    f.poll.at(-1)!.reply.resolve({ ...menu, revision: 6, state: { mode: 'ended', reason: 'stopped', message: 'The disc runtime stopped.' } });
    await eventually(() => f.state().status === 'error');
    expect(f.state().error).toBe('The disc runtime stopped.');
  } finally {
    inputReply.resolve(menu);
    await f.disc.close();
    media.stop(true);
  }
});

test('disc lifecycle sends the same authenticated deletion on unload and close and aborts its poll', async () => {
  const requests: { method: string; body?: string }[] = [];
  const posted: string[] = [];
  const f = fixture({
    unloadDiscSession: (id, key) => ({ method: 'DELETE', url: `https://ether.test/vela/v0/disc-sessions/${id}`, body: JSON.stringify({ key }) }),
    closeDiscSession: async (_id, key) => { posted.push(key); },
  });
  await open(f.disc);
  const poll = f.poll[0]!.signal;
  f.disc.closeOnUnload(request => requests.push(request));
  await Promise.all([f.disc.close(), f.disc.close()]);
  expect(requests).toMatchObject([{ method: 'DELETE', body: JSON.stringify({ key: posted[0] }) }]);
  expect(posted).toHaveLength(1);
  expect(poll?.aborted).toBe(true);
  expect(f.state().status).toBe('idle');
  f.disc.closeOnUnload(request => requests.push(request));
  expect(requests).toHaveLength(1);
});

test('a failed feature handoff closes its disc session and shows an actionable error', async () => {
  const f = fixture({ openDiscSession: async () => playing({ top: true, popup: false }) });
  await open(f.disc);
  f.disc.featureFailed('media-id');
  await eventually(() => f.poll.length === 2);
  expect(f.poll[1]!.after).toBe(0);
  f.poll[1]!.reply.resolve(playing({ top: true, popup: false }));
  await eventually(() => f.closed.length === 1);
  expect(f.state()).toMatchObject({ status: 'error', featureFailure: true });
  expect(f.poll[0]!.signal?.aborted).toBe(true);
});

test('a fresh disc state keeps a VM-driven menu transition when the old feature fails first', async () => {
  const f = fixture({ openDiscSession: async () => playing({ top: true, popup: false }) });
  try {
    await open(f.disc);
    f.disc.featureFailed('media-id');
    await eventually(() => f.poll.length === 2);
    f.poll[1]!.reply.resolve(value(2));
    await eventually(() => f.state().session?.revision === 2);
    expect(f.state()).toMatchObject({ status: 'active', session: { state: { mode: 'scene' } } });
    expect(f.closed).toEqual([]);
  } finally { await f.disc.close(); }
});

test('the viewer disc limit displays the supplied reason and disables retry', async () => {
  let attempts = 0;
  const error = new VelaError({ class: 'conflict', code: 'disc_session_viewer_limit',
    message: 'Close a disc menu on another device.', retry: { allowed: false } }, 409);
  const f = fixture({ openDiscSession: async () => { attempts++; throw error; } });
  await open(f.disc);
  expect(f.state()).toMatchObject({ status: 'error', retryAllowed: false, error: error.detail.message });
  expect(attempts).toBe(1);
});

test('transient server disc capacity retries once on the server’s delay', async () => {
  let attempts = 0;
  const f = fixture({ openDiscSession: async () => {
    if (++attempts === 1) throw new VelaError({ class: 'capacity', code: 'disc_session_capacity',
      message: 'Server busy', retry: { allowed: true, afterSeconds: .01 } }, 503);
    return value(1);
  } });
  try {
    await open(f.disc);
    expect(attempts).toBe(2);
    expect(f.state().status).toBe('active');
  } finally { await f.disc.close(); }
});
