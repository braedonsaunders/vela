import { expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/protocol/types';
import { initialWatchMute, Tile } from '../src/widgets/guide/tile';
import type { LiveSource } from '../src/widgets/guide/source';
import { present } from '../src/widgets/player/present';
import { initialPlaybackSound } from '../src/widgets/player/sound';
import { createHostContext } from '../../../modules/vela-player/web/engine/host/context';
import { applyPlaybackSound, setSoundPersistence } from '../../../modules/vela-player/web/engine/host/commands';
import { usesSavedPlaybackSound } from '../../../modules/vela-player/web/engine/host/platform';

test('preview, fullscreen and back retain exactly one live session', async () => {
  let starts = 0, stops = 0, opened = '';
  const plan = { sessionId: 'one' } as PlaybackPlan;
  const source = {
    tune: async () => { starts++; return plan; },
    stop: async () => { stops++; },
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, id => { opened = id; });
  const inputs = { open: true, canPreview: true, quiet: false, order: ['a'], remembered: '' };
  tile.update(inputs);
  await Promise.resolve();
  expect(tile.view().plan).toBe(plan);
  const frame = { sessionId: plan.sessionId, state: 'playing', waiting: false, videoPresented: true, totalFrames: 1 } as import('@vela/player-api').Snapshot;
  tile.snapshot(frame, 'preview');
  expect(tile.view().state).toBe('playing');
  expect(tile.view().muted).toBe(true);
  tile.watch('a');
  expect(initialWatchMute(tile.view())).toBeUndefined();
  expect(present(null, null, initialPlaybackSound(undefined, false, false, false)).muted).toBe(false);
  tile.update({ ...inputs, open: false });
  expect(opened).toBe('a');
  expect(tile.view().presented).toBe(true);
  expect(tile.view().plan).toBe(plan);
  tile.snapshot({ ...frame, state: 'failed' }, 'preview');
  expect(tile.view().state).toBe('connecting');
  tile.snapshot(frame, 'watch');
  expect(tile.view().state).toBe('playing');
  tile.update(inputs);
  tile.leaveWatch();
  expect(tile.view().plan).toBe(plan);
  tile.snapshot(frame, 'watch');
  expect(tile.view().state).toBe('connecting');
  tile.snapshot(frame, 'preview');
  expect(tile.view().state).toBe('playing');
  expect(starts).toBe(1);
  expect(stops).toBe(0);
  tile.dispose();
  expect(stops).toBe(1);
});

test('changing channels opens Watch immediately and waits for the outgoing stop before tuning', async () => {
  const starts: string[] = [], stops: string[] = [];
  const stopped = Promise.withResolvers<void>();
  const source = {
    tune: async (id: string) => { starts.push(id); return { sessionId: id } as PlaybackPlan; },
    stop: async (plan: PlaybackPlan) => { stops.push(plan.sessionId); if (plan.sessionId === 'a') await stopped.promise; },
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a', 'b'], remembered: '' });
  await Promise.resolve();
  tile.enterWatch('b');
  expect(stops).toEqual(['a']);
  expect(starts).toEqual(['a']);
  expect(tile.view()).toMatchObject({ fullscreen: true, channelId: 'b', plan: null });
  stopped.resolve();
  await Bun.sleep(0);
  expect(starts).toEqual(['a', 'b']);
  expect(tile.view().plan?.sessionId).toBe('b');
  tile.dispose();
});

test('rapid channel changes retire an unanswered tune and only start the latest selection', async () => {
  const first = Promise.withResolvers<PlaybackPlan>();
  const stopped = Promise.withResolvers<void>();
  const starts: string[] = [], stops: string[] = [];
  const source = {
    tune: async (channelId: string) => {
      starts.push(channelId);
      return channelId === 'a' ? await first.promise : { sessionId: channelId } as PlaybackPlan;
    },
    stop: async (plan: PlaybackPlan) => { stops.push(plan.sessionId); if (plan.sessionId === 'a') await stopped.promise; },
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a', 'b', 'c'], remembered: '' });
  tile.enterWatch('b');
  tile.enterWatch('c');
  expect(starts).toEqual(['a']);
  first.resolve({ sessionId: 'a' } as PlaybackPlan);
  await Bun.sleep(0);
  expect(stops).toEqual(['a']);
  expect(starts).toEqual(['a']);
  stopped.resolve();
  await Bun.sleep(0);
  expect(starts).toEqual(['a', 'c']);
  expect(tile.view().plan?.sessionId).toBe('c');
  tile.dispose();
});

test('explicitly focusing the automatic channel prevents a failure from playing another channel', async () => {
  const starts: string[] = [];
  const source = {
    tune: async (id: string) => { starts.push(id); return { sessionId: id } as PlaybackPlan; },
    stop: async () => {},
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a', 'b'], remembered: '' });
  await Promise.resolve();
  tile.retune('a');
  tile.fail();
  await Promise.resolve();
  expect(starts).toEqual(['a']);
  expect(tile.view()).toMatchObject({ channelId: 'a', state: 'unavailable' });
  tile.dispose();
});

test('a failed initial channel stays selected, and an explicit retry can play it', async () => {
  const starts: string[] = [];
  const source = {
    tune: async (id: string) => { starts.push(id); if (starts.length === 1) throw new Error('offline'); return { sessionId: id } as PlaybackPlan; },
    stop: async () => {},
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a', 'b'], remembered: '' });
  await Promise.resolve();
  expect(tile.view()).toMatchObject({ channelId: 'a', state: 'unavailable' });
  tile.retune('a');
  await Promise.resolve();
  expect(starts).toEqual(['a', 'a']);
  tile.dispose();
});

test('the picture is connecting until a decoded frame is reported; stale snapshots cannot complete a tune', async () => {
  const tile = new Tile({ tune: async () => ({ sessionId: 'a' } as PlaybackPlan), stop: async () => {} } as unknown as LiveSource, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a'], remembered: '' });
  await Promise.resolve();
  const snapshot = { sessionId: 'a', state: 'playing', waiting: false, totalFrames: 0 } as import('@vela/player-api').Snapshot;
  tile.snapshot(snapshot, 'preview');
  expect(tile.view().state).toBe('connecting');
  tile.snapshot({ ...snapshot, sessionId: 'old', totalFrames: 1 }, 'preview');
  expect(tile.view().state).toBe('connecting');
  tile.snapshot({ ...snapshot, totalFrames: 1 }, 'preview');
  expect(tile.view().state).toBe('playing');
  tile.dispose();
});

test.each([
  { choice: 'default preview mute', toggles: 0, previewMuted: true, watchMute: false },
  { choice: 'explicit unmute', toggles: 1, previewMuted: false, watchMute: false },
  { choice: 'explicit mute', toggles: 2, previewMuted: true, watchMute: true },
])('Select hands off $choice while another channel tunes', async ({ toggles, previewMuted, watchMute }) => {
  const starts: string[] = [], stops: string[] = [], opened: string[] = [];
  let resolveTune!: (plan: PlaybackPlan) => void;
  const source = {
    tune: (id: string) => {
      starts.push(id);
      return id === 'a' ? Promise.resolve({ sessionId: id } as PlaybackPlan)
        : new Promise<PlaybackPlan>(resolve => { resolveTune = resolve; });
    },
    stop: async (plan: PlaybackPlan) => { stops.push(plan.sessionId); },
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, id => opened.push(id));
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a', 'b'], remembered: '' });
  await Promise.resolve();
  for (let i = 0; i < toggles; i++) tile.toggleMute();
  expect(tile.view().muted).toBe(previewMuted);
  tile.watch('b');
  expect(opened).toEqual(['b']);
  expect(tile.view()).toMatchObject({ channelId: 'b', fullscreen: true, plan: null });
  const choice = initialWatchMute(tile.view());
  expect(choice).toBe(toggles ? watchMute : undefined);
  expect(present(null, null, initialPlaybackSound({ muted: choice }, false, false, false)).muted).toBe(watchMute);
  await Promise.resolve();
  expect(starts).toEqual(['a', 'b']);
  resolveTune({ sessionId: 'b' } as PlaybackPlan);
  await Promise.resolve();
  expect(tile.view().plan?.sessionId).toBe('b');
  expect(stops).toEqual(['a']);
  tile.leaveWatch();
  expect(tile.view()).toMatchObject({ channelId: 'b', fullscreen: false });
  tile.dispose();
});

test('leaving a failed preview clears its explicit unmute', async () => {
  const source = {
    tune: async () => ({ sessionId: 'a' } as PlaybackPlan),
    stop: async () => {},
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  const inputs = { open: true, canPreview: true, quiet: false, order: ['a'], remembered: '' };
  tile.update(inputs);
  await Promise.resolve();
  tile.toggleMute();
  expect(tile.view().muted).toBe(false);
  tile.fail();
  expect(tile.view().state).toBe('unavailable');
  tile.update({ ...inputs, open: false });
  tile.update(inputs);
  await Bun.sleep(0);
  expect(tile.view()).toMatchObject({ muted: true, command: null });
  expect(tile.view().viewerMuted).toBeUndefined();
  tile.dispose();
});

test('a default guide preview starts live playback with sound without changing the saved movie mute', () => {
  const source = { tune: async () => ({ sessionId: 'a' } as PlaybackPlan), stop: async () => {} } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['a'], remembered: '' });
  tile.watch('a');
  const saved = new Map([['vela.player.muted', 'true'], ['vela.player.volume', '0']]);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) },
  });
  function host(persist = true) {
    const video = { muted: false, volume: 1 } as HTMLVideoElement;
    const context = createHostContext(video, () => {}, video, false, undefined, {} as never, false, persist);
    clearInterval(context.lifecycle.timer);
    return context;
  }
  try {
    const livePlan = { channelId: 'a' } as PlaybackPlan;
    const live = host(usesSavedPlaybackSound(livePlan));
    expect(live.surface.video).toMatchObject({ muted: false, volume: 1 });
    applyPlaybackSound(live, initialPlaybackSound({ muted: initialWatchMute(tile.view()) }, false, false, false) ?? {});
    expect(live.surface.video.muted).toBe(false);
    const archive = { catchUp: { channelId: 'a', startAt: '2026-12-09T12:00:00Z' } } as PlaybackPlan;
    for (const plan of [archive, { ...archive, live: { mode: 'startOver' } } satisfies PlaybackPlan]) {
      setSoundPersistence(live, usesSavedPlaybackSound(plan));
      applyPlaybackSound(live, { muted: false, volume: 0.8 });
      expect(saved.get('vela.player.muted')).toBe('true');
      expect(saved.get('vela.player.volume')).toBe('0');
    }
    setSoundPersistence(live, usesSavedPlaybackSound({ titleId: 'movie' } as PlaybackPlan));
    expect(live.surface.video).toMatchObject({ muted: true, volume: 0 });
    applyPlaybackSound(live, { muted: false, volume: 0.7 });
    expect(saved.get('vela.player.muted')).toBe('false');
    expect(saved.get('vela.player.volume')).toBe('0.7');
    setSoundPersistence(live, usesSavedPlaybackSound(livePlan));
    expect(live.surface.video).toMatchObject({ muted: false, volume: 1 });
    expect(saved.get('vela.player.volume')).toBe('0.7');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    tile.dispose();
  }
});

test('quiet startup overrides the guide default and forced mute overrides the viewer choice', () => {
  expect(initialPlaybackSound(undefined, false, false, false)?.muted).toBe(false);
  expect(initialPlaybackSound(undefined, false, true, false)?.muted).toBe(true);
  expect(initialPlaybackSound({ muted: false }, false, true, false)?.muted).toBe(false);
  expect(initialPlaybackSound({ muted: true }, false, true, false)?.muted).toBe(true);
  expect(initialPlaybackSound({ muted: false }, false, false, true)?.muted).toBe(true);
  expect(initialPlaybackSound(undefined, undefined, false, false)).toBeUndefined();
});

test('a radio preview hands off presentation only after the audio clock advances', async () => {
  const source = {
    tune: async () => ({ sessionId: 'radio', media: 'audio' } as PlaybackPlan),
    stop: async () => {},
  } as unknown as LiveSource;
  const tile = new Tile(source, () => {}, () => {});
  tile.update({ open: true, canPreview: true, quiet: false, order: ['radio'], remembered: '' });
  await Promise.resolve();
  const snapshot = { sessionId: 'radio', state: 'playing', waiting: false, totalFrames: 0, videoPresented: false,
    position: 1, sourceGeneration: 1, seekGeneration: 1 } as import('@vela/player-api').Snapshot;
  tile.snapshot(snapshot, 'preview');
  expect(tile.view()).toMatchObject({ state: 'connecting', presented: false });
  tile.snapshot({ ...snapshot, seekGeneration: 2, position: 10 }, 'preview');
  expect(tile.view()).toMatchObject({ state: 'connecting', presented: false });
  tile.snapshot({ ...snapshot, seekGeneration: 2, position: 11 }, 'preview');
  expect(tile.view()).toMatchObject({ state: 'playing', presented: true });
  tile.dispose();
});
