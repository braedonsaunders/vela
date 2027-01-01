import { expect, jest, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/protocol/types';
import type { Snapshot } from '@vela/player-api';
import { LiveController } from '../src/widgets/guide/controller';
import { msg } from '@vela/core';
import { selectTunesPreview } from '../src/widgets/guide/phone-activation';
import { Tile, previewFailureMessage } from '../src/widgets/guide/tile';

const plan = (id: string): PlaybackPlan => ({
  sessionId: id, revision: 1, sourceGeneration: 1, seekGeneration: 1, channelId: 'one', state: 'playing',
  durationSeconds: 0, positionSeconds: 0, paths: [], selectedPathId: '', audioTracks: [], subtitleTracks: [],
  selectedSubtitleTrackId: null, chapters: [], fallback: { state: 'unsupported' },
});

/** A viewer whose guide preview follows the highlight. */
const whileBrowsing = { get: (key: string) => key.startsWith('guide-preview:') ? 'auto' : null, set: () => {} };

async function tile(mode: 'auto' | 'on-click' | 'off') {
  const tuned: string[] = [];
  const stopped: string[] = [];
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async query => ({ from: query.from, until: query.until, items: [], continuation: 'exhausted' }),
    tune: async id => { tuned.push(id); return plan(`session-${tuned.length}`); },
    stop: async value => { stopped.push(value.sessionId); },
  }, () => {}, () => {});
  value.setMode(mode);
  value.update({ open: true, order: ['one'], remembered: '', quiet: false, canPreview: true });
  await Promise.resolve(); await Promise.resolve();
  return { value, tuned, stopped };
}

test('live preview policy separates automatic, explicit and disabled tuning', async () => {
  const automatic = await tile('auto');
  expect(automatic.tuned).toEqual(['one']);

  const clicked = await tile('on-click');
  expect(clicked.tuned).toEqual([]);
  expect(clicked.value.view().state).toBe('tune-in');
  clicked.value.tuneIn();
  await Promise.resolve(); await Promise.resolve();
  expect(clicked.tuned).toEqual(['one']);

  const disabled = await tile('off');
  expect(disabled.tuned).toEqual([]);
  expect(disabled.value.view().state).toBe('off');
  disabled.value.tuneIn();
  await Promise.resolve();
  expect(disabled.tuned).toEqual([]);
});

test('a guide that rests keeps offering the channel under its highlight', async () => {
  const { value } = await tile('on-click');
  const lineup = { order: ['one', 'two'], remembered: 'one', quiet: false, canPreview: true };
  value.update({ open: true, ...lineup });
  value.followSelection('two');
  expect(value.view().channelId).toBe('two');
  value.update({ open: false, resting: true, ...lineup });
  expect(value.view()).toMatchObject({ channelId: 'two', state: 'tune-in' });
  value.update({ open: true, ...lineup });
  expect(value.view()).toMatchObject({ channelId: 'two', state: 'tune-in' });
});

test('closing a preview surface reports off and releases the held session', async () => {
  const current = await tile('auto');
  current.value.update({ open: false, order: ['one'], remembered: '', quiet: false, canPreview: true });
  await Promise.resolve(); await Promise.resolve();
  expect(current.value.view().state).toBe('off');
  expect(current.value.view().plan).toBeNull();
  expect(current.stopped).toEqual(['session-1']);
});

test('a tile signals presentation once, even while the engine keeps sending its clock', async () => {
  const { value } = await tile('auto');
  const first = { state: 'playing', sessionId: 'session-1', totalFrames: 1, waiting: false } as Snapshot;
  try {
    expect(value.snapshot(first, 'watch')).toBe(false);
    expect(value.snapshot({ ...first, totalFrames: 0 }, 'preview')).toBe(false);
    expect(value.snapshot(first, 'preview')).toBe(true);
    expect(value.snapshot({ ...first, position: 3, totalFrames: 60 }, 'preview')).toBe(false);
    expect(value.snapshot({ ...first, state: 'buffering' }, 'preview')).toBe(false);
    expect(value.snapshot(first, 'preview')).toBe(true);
  } finally {
    value.dispose();
  }
});

test('a live preview uses the first presented picture even when frame counts lag', async () => {
  const { value } = await tile('auto');
  const sample = { state: 'playing', sessionId: 'session-1', waiting: false, totalFrames: 12 } as Snapshot;
  try {
    expect(value.snapshot({ ...sample, videoPresented: false }, 'preview')).toBe(false);
    expect(value.view().state).toBe('connecting');
    expect(value.snapshot({ ...sample, totalFrames: 0, videoPresented: true }, 'preview')).toBe(true);
    expect(value.view().state).toBe('playing');
  } finally {
    value.dispose();
  }
});

test('the preview prefers a remembered channel only while it is in the lineup', async () => {
  const { value } = await tile('on-click');
  const inputs = { open: true, order: ['one', 'two'], remembered: 'two', quiet: false, canPreview: true };
  value.update(inputs);
  expect(value.view().channelId).toBe('two');
  value.update({ ...inputs, order: ['one'] });
  expect(value.view().channelId).toBe('one');
  value.update({ ...inputs, order: [] });
  expect(value.view().channelId).toBe('');
});

test('guide selection follows on the tile and respects Tune in and fullscreen', async () => {
  const clicked = await tile('on-click');
  clicked.value.followSelection('two');
  expect(clicked.value.view().channelId).toBe('two');
  expect(clicked.value.view().state).toBe('tune-in');
  expect(clicked.tuned).toEqual([]);
  clicked.value.tuneIn();
  expect(clicked.tuned).toEqual(['two']);
  clicked.value.watch('two');
  clicked.value.followSelection('one');
  expect(clicked.value.view().channelId).toBe('two');
  expect(clicked.tuned).toEqual(['two']);
});

test('a channel tuned by Select stays on the preview while the highlight moves on', async () => {
  const { value, tuned, stopped } = await tile('on-click');
  const schedule = (ready: () => void) => { ready(); return () => {}; };
  value.focusSelection('two', schedule);
  value.followSelection('two', schedule);
  expect(tuned).toEqual([]);
  value.retune('two');
  await Promise.resolve(); await Promise.resolve();
  value.focusSelection('three', schedule);
  value.followSelection('three', schedule);
  expect(value.view().channelId).toBe('two');
  expect(tuned).toEqual(['two']);
  value.retune('three');
  await Promise.resolve(); await Promise.resolve();
  expect(tuned).toEqual(['two', 'three']);
  expect(stopped).toEqual(['session-1']);
});

test('switching to tune-on-select keeps the channel on show, and off ends it', async () => {
  const { value, tuned, stopped } = await tile('auto');
  value.setMode('on-click');
  expect(value.view().plan?.sessionId).toBe('session-1');
  value.followSelection('two');
  expect(value.view().channelId).toBe('one');
  value.setMode('off');
  await Promise.resolve();
  expect(value.view().state).toBe('off');
  expect(tuned).toEqual(['one']);
  expect(stopped).toEqual(['session-1']);
});

const line = { open: true, order: ['one', 'two', 'three'], quiet: false, canPreview: true };
const settled = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function resuming(tune: (id: string, tuned: string[]) => Promise<PlaybackPlan>) {
  const tuned: string[] = [];
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async query => ({ from: query.from, until: query.until, items: [], continuation: 'exhausted' }),
    tune: async id => { tuned.push(id); return tune(id, tuned); }, stop: async () => {},
  }, () => {}, () => {});
  value.setMode('on-click', true);
  return { value, tuned };
}

test('a guide tuned by Select opens empty at first, then with the channel played last', async () => {
  const { value, tuned } = resuming(async (_id, all) => plan(`session-${all.length}`));
  value.update({ ...line, remembered: '' });
  value.followSelection('two');
  await settled();
  expect(tuned).toEqual([]);
  expect(value.view().state).toBe('tune-in');
  value.update({ ...line, open: false, remembered: 'three' });
  value.update({ ...line, remembered: 'three' });
  value.followSelection('one');
  await settled();
  expect(tuned).toEqual(['three']);
  expect(value.view()).toMatchObject({ state: 'connecting', channelId: 'three' });
  value.retune('one');
  await settled();
  expect(tuned).toEqual(['three', 'one']);
  value.dispose();
});

test('a last channel that will not come back leaves the place empty until the viewer picks one', async () => {
  const { value, tuned } = resuming(async (id, all) => {
    if (id === 'two') throw new Error('Gone');
    return plan(`session-${all.length}`);
  });
  value.update({ ...line, remembered: 'two' });
  await settled();
  expect(tuned).toEqual(['two']);
  expect(value.view()).toMatchObject({ state: 'tune-in', failure: null });
  value.followSelection('three');
  await settled();
  expect(tuned).toEqual(['two']);
  value.retune('three');
  await settled();
  expect(tuned).toEqual(['two', 'three']);
  value.update({ ...line, open: false, remembered: 'two' });
  value.update({ ...line, remembered: 'two' });
  await settled();
  expect(tuned).toEqual(['two', 'three', 'two']);
  value.dispose();
});

test('a server that only previews on request, and reduced motion, bring no channel back', async () => {
  for (const [resumes, quiet] of [[false, false], [true, true]] as const) {
    const { value, tuned } = resuming(async () => plan('session'));
    value.setMode('on-click', resumes);
    value.update({ ...line, quiet, remembered: 'two' });
    await settled();
    expect(tuned).toEqual([]);
    expect(value.view().state).toBe('tune-in');
    value.dispose();
  }
});

test('the first Select tunes the preview and the second watches it, even while it connects', () => {
  const idle = { state: 'tune-in', channelId: 'one', fullscreen: false } as const;
  expect(selectTunesPreview('on-click', 'one', idle)).toBe(true);
  expect(selectTunesPreview('on-click', 'one', { ...idle, state: 'connecting' })).toBe(false);
  expect(selectTunesPreview('on-click', 'one', { ...idle, state: 'playing' })).toBe(false);
  expect(selectTunesPreview('on-click', 'two', { ...idle, state: 'playing' })).toBe(true);
  expect(selectTunesPreview('on-click', 'one', { ...idle, state: 'unavailable' })).toBe(true);
  expect(selectTunesPreview('auto', 'two', { ...idle, state: 'playing' })).toBe(false);
});

test('the viewer keeps a preview behaviour the server allows', () => {
  const kept = new Map<string, string>();
  const open = (previewMode: 'auto' | 'on-click' | 'off') => {
    const controller = new LiveController({
      scope: 'preview-choice', previewMode, openWatch: () => {},
      memory: { get: key => kept.get(key) ?? null, set: (key, value) => { kept.set(key, value); } },
      source: {
        channels: async () => ({ items: [], continuation: 'exhausted' }),
        guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
        tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
      },
    });
    controller.setCanPreview(true);
    return controller;
  };
  const first = open('auto');
  expect(first.guidePreviewMode).toBe('on-click');
  expect(first.guidePreviewModes).toEqual(['on-click', 'auto', 'off']);
  expect(first.guideFavouritesFirst).toBe(true);
  first.setGuidePreview('auto');
  first.guideFavouritesFirst = false;
  first.dispose();
  const second = open('auto');
  expect(second.guidePreviewMode).toBe('auto');
  expect(second.guideFavouritesFirst).toBe(false);
  second.dispose();
  kept.set('guide-preview:preview-choice', 'auto');
  const limited = open('on-click');
  expect(limited.guidePreviewMode).toBe('on-click');
  limited.setGuidePreview('auto');
  expect(limited.guidePreviewMode).toBe('on-click');
  limited.dispose();
  const disabled = open('off');
  expect(disabled.guidePreviewModes).toEqual([]);
  expect(disabled.guidePreviewMode).toBe('off');
  disabled.dispose();
});

test('the opening preview tunes the remembered channel while programme windows wait', async () => {
  const tuned: string[] = [], stopped: string[] = [];
  const listings = Promise.withResolvers<void>();
  const controller = new LiveController({
    scope: 'preview-before-programmes', memory: { get: () => 'two', set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({
        items: ['one', 'two'].map((id, index) => ({
          id, name: id, number: String(index + 1), kind: 'tv', favorite: false, artwork: [],
        })),
        continuation: 'exhausted',
      }),
      guide: async q => {
        await listings.promise;
        return { from: q.from, until: q.until, items: [], continuation: 'exhausted' };
      },
      tune: async id => { tuned.push(id); return { ...plan(id), channelId: id }; },
      stop: async value => { stopped.push(value.sessionId); },
    },
  });
  controller.setCanPreview(true);
  const close = controller.open('guide');
  try {
    await Bun.sleep(0);
    expect(controller.view().guide).toBeNull();
    expect(tuned).toEqual(['two']);
    expect(controller.view().tile.plan?.sessionId).toBe('two');
    listings.resolve();
    await Bun.sleep(0);
    expect(controller.view().load).toBe('ready');
    expect(tuned).toEqual(['two']);
    expect(stopped).toEqual([]);
  } finally {
    close();
    controller.dispose();
    listings.resolve();
  }
  expect(stopped).toEqual(['two']);
});

test('a listings-only guide has no ambient tune and releases a preview or full watch when it takes over', async () => {
  const tuned: string[] = [], stopped: string[] = [];
  const controller = new LiveController({
    scope: 'listings-only-guide', memory: whileBrowsing, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '101', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async id => { tuned.push(id); return plan(`session-${tuned.length}`); },
      stop: async value => { stopped.push(value.sessionId); },
    },
  });
  controller.setCanPreview(true);
  const close = controller.open('guide', false);
  try {
    for (let i = 0; i < 20 && controller.view().load !== 'ready'; i++) await Bun.sleep(10);
    expect(controller.view().load).toBe('ready');
    expect(controller.view().guide?.channels.map(channel => channel.id)).toEqual(['one']);
    expect(tuned).toEqual([]);
    expect(controller.view().tile.state).toBe('off');

    const closePreview = controller.open('guide');
    await Promise.resolve();
    expect(tuned).toEqual(['one']);
    expect(controller.view().tile.plan?.revision).toBe(1);

    // A delayed refusal from a different grant must leave the current preview alone.
    controller.tileFailed('session-1', 0);
    expect(controller.view().tile.plan?.sessionId).toBe('session-1');
    expect(stopped).toEqual([]);

    controller.tileFailed('session-1', 1);
    expect(controller.view().tile.state).toBe('unavailable');
    expect(controller.view().tile.plan).toBeNull();
    expect(stopped).toEqual(['session-1']);
    closePreview();
    expect(stopped).toEqual(['session-1']);
    expect(controller.view().tile.state).toBe('off');

    controller.watch('one');
    await Bun.sleep(0);
    expect(tuned).toEqual(['one', 'one']);
    expect(controller.view().tile.fullscreen).toBe(true);
    controller.leaveWatch('one');
    expect(stopped).toEqual(['session-1', 'session-2']);
    expect(controller.view().tile.state).toBe('off');
  } finally {
    close();
    controller.dispose();
  }
});

test('an idle guide releases its ambient tune and leaves fullscreen playback alone', async () => {
  const tuned: string[] = [], stopped: string[] = [];
  const controller = new LiveController({
    scope: 'idle-guide', memory: whileBrowsing, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '101', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async id => { tuned.push(id); return plan(`session-${tuned.length}`); },
      stop: async value => { stopped.push(value.sessionId); },
    },
  });
  controller.setCanPreview(true);
  const close = controller.open('guide');
  try {
    for (let i = 0; i < 20 && !controller.view().tile.plan; i++) await Bun.sleep(10);
    expect(controller.view().tile.plan?.sessionId).toBe('session-1');
    controller.setAmbientAllowed(false);
    expect(stopped).toEqual(['session-1']);
    expect(controller.view().tile.plan).toBeNull();
    expect(controller.view().load).toBe('ready');
    await Bun.sleep(0);
    expect(tuned).toEqual(['one']);

    controller.setAmbientAllowed(true);
    await Bun.sleep(0);
    expect(controller.view().tile.plan?.sessionId).toBe('session-2');
    controller.enterWatch('one');
    controller.setAmbientAllowed(false);
    expect(controller.view().tile).toMatchObject({ fullscreen: true, plan: { sessionId: 'session-2' } });
    expect(stopped).toEqual(['session-1']);
  } finally {
    close();
    controller.dispose();
  }
});

test('a channel zap leaves the current watch alone until the new route enters', async () => {
  const tuned: string[] = [];
  const stopped: string[] = [];
  const requested: Array<{ id: string; replace: boolean }> = [];
  const controller = new LiveController({
    scope: 'watch-zap', memory: { get: () => null, set: () => {} },
    openWatch: (id, replace) => requested.push({ id, replace }),
    source: {
      channels: async () => ({
        items: ['one', 'two'].map((id, index) => ({
          id, name: id, number: String(index + 1), kind: 'tv', favorite: false, artwork: [],
        })),
        continuation: 'exhausted',
      }),
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async id => { tuned.push(id); return { ...plan(id), channelId: id }; },
      stop: async value => { stopped.push(value.sessionId); },
    },
  });
  controller.setCanPreview(true);
  const close = controller.open('watch');
  try {
    for (let i = 0; i < 20 && controller.view().load !== 'ready'; i++) await Bun.sleep(10);
    expect(controller.view().guide?.channels.map(channel => channel.id)).toEqual(['one', 'two']);
    controller.enterWatch('one');
    await Bun.sleep(0);
    expect(controller.view().tile.plan?.sessionId).toBe('one');

    controller.zapWatch(1, 'one');
    controller.commitWatchZap();
    expect(requested).toEqual([{ id: 'two', replace: true }]);
    expect(controller.view().tile.plan?.sessionId).toBe('one');
    expect(tuned).toEqual(['one']);
    expect(stopped).toEqual([]);

    controller.enterWatch('two');
    await Bun.sleep(0);
    expect(controller.view().tile.plan?.sessionId).toBe('two');
    expect(tuned).toEqual(['one', 'two']);
    expect(stopped).toEqual(['one']);
  } finally {
    close();
    controller.dispose();
  }
});

test('a tune that resolves after the preview closes is stopped, and reopening can tune again', async () => {
  let finish!: (value: PlaybackPlan) => void;
  let starts = 0;
  const stopped: string[] = [];
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: () => ++starts === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(plan('next')),
    stop: async owner => { stopped.push(owner.sessionId); },
  }, () => {}, () => {});
  const inputs = { open: true, order: ['one'], remembered: '', quiet: false, canPreview: true };
  try {
    value.update(inputs);
    value.update({ ...inputs, open: false });
    finish(plan('late'));
    await Promise.resolve();
    expect(stopped).toEqual(['late']);
    expect(value.view().plan).toBeNull();
    value.update(inputs);
    await Bun.sleep(0);
    expect(starts).toBe(2);
    expect(value.view().plan?.sessionId).toBe('next');
  } finally {
    value.dispose();
  }
});

test('rapid guide focus updates the tile immediately, aborts a pending tune and stops its late plan', async () => {
  const first = Promise.withResolvers<PlaybackPlan>();
  const tuned: string[] = [], stopped: string[] = [];
  let pendingSignal: AbortSignal | undefined;
  let settleFocus: (() => void) | undefined;
  const schedule = (ready: () => void) => {
    settleFocus = ready;
    return () => { settleFocus = undefined; };
  };
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: (id, signal) => {
      tuned.push(id);
      if (id === 'holiday') { pendingSignal = signal; return first.promise; }
      return Promise.resolve({ ...plan(id), channelId: id });
    },
    stop: async owner => { stopped.push(owner.sessionId); },
  }, () => {}, () => {});
  try {
    value.update({ open: true, order: ['holiday', 'sports', 'chroma'], remembered: '', quiet: false, canPreview: true });
    value.focusSelection('sports', schedule);
    expect(pendingSignal?.aborted).toBe(true);
    expect(value.view()).toMatchObject({ channelId: 'sports', state: 'connecting', plan: null });
    const sportsDeadline = settleFocus;
    value.focusSelection('chroma', schedule);
    const chromaDeadline = settleFocus;
    expect(chromaDeadline).toBeDefined();
    expect(chromaDeadline).not.toBe(sportsDeadline);
    value.followSelection('sports', schedule);
    expect(settleFocus).toBe(chromaDeadline);
    expect(value.view()).toMatchObject({ channelId: 'chroma', state: 'connecting', plan: null });
    first.resolve(plan('late-holiday'));
    await Promise.resolve();
    await Promise.resolve();
    expect(stopped).toEqual(['late-holiday']);
    expect(tuned).toEqual(['holiday']);
    settleFocus?.();
    await Promise.resolve();
    expect(tuned).toEqual(['holiday', 'chroma']);
    expect(value.view().plan?.channelId).toBe('chroma');
    value.followSelection('chroma', schedule);
    expect(settleFocus).toBe(chromaDeadline);
  } finally { value.dispose(); }
});

test('a cancelled HTTP tune clears without showing a channel failure', async () => {
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: (id, signal) => id === 'one' ? new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }) : Promise.resolve({ ...plan(id), channelId: id }),
    stop: async () => {},
  }, () => {}, () => {});
  try {
    value.update({ open: true, order: ['one', 'two'], remembered: '', quiet: false, canPreview: true });
    value.followSelection('two');
    await Promise.resolve();
    await Promise.resolve();
    expect(value.view()).toMatchObject({ channelId: 'two', failure: null, plan: { sessionId: 'two' } });
  } finally { value.dispose(); }
});

test('the returning page can replace a pending focus tune from the Search guide', async () => {
  const { value, tuned, stopped } = await tile('auto');
  let ready: (() => void) | undefined;
  const schedule = (run: () => void) => {
    ready = run;
    return () => { ready = undefined; };
  };
  try {
    value.focusSelection('search', schedule);
    const searchTune = ready;
    expect(value.view().channelId).toBe('search');
    value.followSelection('one', schedule, true);
    expect(ready).toBeDefined();
    expect(ready).not.toBe(searchTune);
    expect(value.view().channelId).toBe('one');
    await Promise.resolve();
    ready?.();
    await Promise.resolve();
    expect(stopped).toEqual(['session-1']);
    expect(tuned).toEqual(['one', 'one']);
    expect(value.view().plan?.sessionId).toBe('session-2');
  } finally { value.dispose(); }
});

test('the failure action distinguishes an exhausted stop from an unavailable channel', async () => {
  jest.useFakeTimers();
  let stopFails = true;
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: async id => {
      if (id === 'offline') throw new Error('Tune refused');
      return plan(id);
    },
    stop: async () => { if (stopFails) throw new Error('Stop unconfirmed'); },
  }, () => {}, () => {});
  const inputs = { open: true, order: ['one'], remembered: '', quiet: false, canPreview: true };
  try {
    value.update(inputs);
    await Promise.resolve();
    value.followSelection('offline');
    await Promise.resolve();
    for (const wait of [1000, 3000, 8000]) {
      expect(value.view().state).toBe('connecting');
      jest.advanceTimersByTime(wait);
      await Promise.resolve();
    }
    expect(value.view().state).toBe('stuck');
    expect(msg(previewFailureMessage(value.view().state)!)).toBe('Preview didn’t close.');
    stopFails = false;
    value.retryStop();
    await Promise.resolve();
    await Promise.resolve();
    expect(value.view().state).toBe('unavailable');
    expect(msg(previewFailureMessage(value.view().state)!)).toBe('This channel can’t be previewed.');
    value.followSelection('chroma');
    expect(value.view()).toMatchObject({ channelId: 'chroma', failure: null });
    expect(previewFailureMessage(value.view().state)).toBeNull();
  } finally {
    value.dispose();
    jest.useRealTimers();
  }
});

test('a stop the server never answers ends in the retryable stuck state instead of waiting forever', async () => {
  jest.useFakeTimers();
  let answer = false;
  let stops = 0;
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: async id => {
      if (id === 'offline') throw new Error('Tune refused');
      return plan(id);
    },
    stop: () => { stops += 1; return answer ? Promise.resolve() : new Promise<void>(() => {}); },
  }, () => {}, () => {});
  try {
    value.update({ open: true, order: ['one'], remembered: '', quiet: false, canPreview: true });
    await Promise.resolve();
    value.followSelection('offline');
    await Promise.resolve();
    for (const wait of [10_000, 1000, 10_000, 3000, 10_000, 8000, 10_000]) {
      expect(value.view().state).toBe('connecting');
      jest.advanceTimersByTime(wait);
      await Promise.resolve();
    }
    expect(stops).toBe(4);
    expect(value.view().state).toBe('stuck');
    answer = true;
    value.retryStop();
    await Promise.resolve();
    await Promise.resolve();
    expect(value.view().state).toBe('unavailable');
  } finally {
    value.dispose();
    jest.useRealTimers();
  }
});

test.each(['resolve', 'reject'] as const)('a replaced automatic tune can %s without stranding the new channel', async outcome => {
  const first = Promise.withResolvers<PlaybackPlan>();
  const tuned: string[] = [], stopped: string[] = [];
  let pendingSignal: AbortSignal | undefined;
  const value = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
    tune: (id, signal) => {
      tuned.push(id);
      if (id !== 'one') return Promise.resolve({ ...plan(id), channelId: id });
      pendingSignal = signal;
      return first.promise;
    },
    stop: async owner => { stopped.push(owner.sessionId); },
  }, () => {}, () => {});
  const inputs = { open: true, order: ['one', 'two'], remembered: '', quiet: false, canPreview: true };
  try {
    value.update(inputs);
    value.update({ ...inputs, remembered: 'two' });
    expect(pendingSignal?.aborted).toBe(true);
    expect(tuned).toEqual(['one']);
    if (outcome === 'resolve') first.resolve(plan('late'));
    else first.reject(new Error('Cancelled'));
    await Bun.sleep(0);
    expect(stopped).toEqual(outcome === 'resolve' ? ['late'] : []);
    expect(tuned).toEqual(['one', 'two']);
    expect(value.view()).toMatchObject({ channelId: 'two', failure: null, plan: { sessionId: 'two' } });
  } finally {
    value.dispose();
  }
});

test('repeat preview updates reuse the remembered channel lookup until its inputs change', async () => {
  const { value } = await tile('off');
  let lookups = 0;
  const order = ['one', 'two'];
  order.includes = id => { lookups++; return Array.prototype.includes.call(order, id); };
  const facts = { open: true, order, remembered: 'two', quiet: false, canPreview: true };
  try {
    for (let input = 0; input < 20; input++) {
      value.update(facts);
      expect(value.target).toBe('two');
    }
    expect(lookups).toBe(1);
    value.update({ ...facts, remembered: 'missing' });
    expect(value.target).toBe('one');
    expect(lookups).toBe(2);
    value.update({ ...facts, order: ['one', 'three'] });
    expect(value.target).toBe('one');
  } finally {
    value.dispose();
  }
});

test('a preview nobody touches keeps its place with an offer to tune in, and the next touch brings it back', async () => {
  const tuned: string[] = [], stopped: string[] = [];
  const controller = new LiveController({
    scope: 'resting-preview', memory: whileBrowsing, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '101', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async q => ({ from: q.from, until: q.until, items: [], continuation: 'exhausted' }),
      tune: async id => { tuned.push(id); return plan(`session-${tuned.length}`); },
      stop: async value => { stopped.push(value.sessionId); },
    },
  });
  controller.setCanPreview(true);
  const close = controller.open('guide');
  try {
    for (let i = 0; i < 20 && !controller.view().tile.plan; i++) await Bun.sleep(10);
    controller.setAmbientAllowed(false, false);
    await Bun.sleep(0);
    expect(controller.view().tile).toMatchObject({ state: 'tune-in', channelId: 'one', plan: null });
    expect(stopped).toEqual(['session-1']);
    controller.setAmbientAllowed(true, true);
    for (let i = 0; i < 20 && tuned.length < 2; i++) await Bun.sleep(10);
    expect(tuned).toEqual(['one', 'one']);
    expect(controller.view().tile.state).toBe('connecting');
  } finally {
    close();
    controller.dispose();
  }
  expect(controller.view().tile.state).toBe('off');
});
