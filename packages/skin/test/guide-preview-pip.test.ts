import { expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/player-api';
import { LiveController, type LiveOptions } from '../src/widgets/guide/controller';
import { keepsGuidePreview, phonePicturePlan, phonePicturePlayer } from '../src/widgets/guide/phone-picture-plan';

async function preview() {
  const plan = { sessionId: 'preview-one', channelId: 'one' } as PlaybackPlan;
  const starts: string[] = [];
  const stops: string[] = [];
  const timers = new Map<ReturnType<typeof setTimeout>, { run(): void; at: number }>();
  let now = Date.parse('2026-12-29T12:00:00Z');
  let timerId = 0;
  const timing: NonNullable<LiveOptions['timing']> = {
    now: () => now,
    set(run, delay) {
      const id = ++timerId as unknown as ReturnType<typeof setTimeout>;
      timers.set(id, { run, at: now + delay });
      return id;
    },
    clear(id) { if (id !== undefined) timers.delete(id); },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, task] of [...timers]) {
      if (task.at > now || !timers.delete(id)) continue;
      task.run();
    }
  };
  const controller = new LiveController({
    scope: 'preview-pip',
    timing,
    source: {
      channels: async () => ({
        items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }],
        continuation: 'exhausted',
      }),
      guide: async query => ({ ...query, items: [], continuation: 'exhausted' }),
      tune: async id => { starts.push(id); return plan; },
      stop: async held => { stops.push(held.sessionId); },
    },
    memory: { get: key => key.startsWith('guide-preview:') ? 'auto' : null, set: () => {} },
    openWatch: () => {},
  });
  controller.setCanPreview(true);
  controller.open('guide');
  await Bun.sleep(0);
  expect(controller.view().tile.plan).toBe(plan);
  return { controller, plan, starts, stops, advance };
}

test('automatic guide PiP holds the same plan whether background or native entry arrives first', async () => {
  for (const nativeFirst of [false, true]) {
    const { controller, plan, starts, stops, advance } = await preview();
    try {
      controller.setGuideWidth(360);
      controller.setPreviewPipCandidate(plan.sessionId);
      const entered = () => controller.previewPictureInPicture(plan.sessionId, true, false);
      if (nativeFirst) entered();
      controller.setVisible(false);
      expect(controller.view().tile.plan).toBe(plan);
      if (!nativeFirst) entered();
      controller.setGuideWidth(670);
      advance(20_000);
      expect(controller.view().tile.plan).toBe(plan);
      controller.previewPictureInPicture(plan.sessionId, false, false);
      controller.setVisible(true);
      controller.setGuideWidth(750);
      expect(controller.view().tile.plan).toBe(plan);
      expect(starts).toEqual(['one']);
      expect(stops).toEqual([]);
    } finally {
      controller.dispose();
    }
  }
});

test('leaving with automatic PiP off, or without a native PiP entry, releases the preview', async () => {
  for (const armed of [false, true]) {
    const { controller, plan, stops, advance } = await preview();
    try {
      if (armed) controller.setPreviewPipCandidate(plan.sessionId);
      controller.setVisible(false);
      if (armed) {
        expect(controller.view().tile.plan).toBe(plan);
        advance(2000);
      }
      expect(controller.view().tile.plan).toBeNull();
      expect(stops).toEqual([plan.sessionId]);
    } finally {
      controller.dispose();
    }
  }
});

test('touch covers and slot changes keep the presented plan and player identity until Live TV is left', async () => {
  const { controller, plan, starts, stops } = await preview();
  const Player = () => null;
  const shown = { shown: true };
  const picture = (slot: { shown: boolean; holdWhileHidden?: boolean } | null) => {
    const tile = controller.view().tile;
    const selected = phonePicturePlan(tile, null, keepsGuidePreview(slot, controller.guideIsCovered, tile.muted,
      controller.guidePreviewRetained && tile.plan?.sessionId === plan.sessionId));
    return selected && phonePicturePlayer(Player, selected, {});
  };
  try {
    controller.retainGuidePreview(true);
    const original = picture(shown);
    expect(original?.key).toBe(plan.sessionId);
    const expectSame = (slot: Parameters<typeof picture>[0]) => {
      const current = picture(slot);
      expect(current?.props.plan).toBe(plan);
      expect(current?.key).toBe(original?.key);
      expect(current?.type).toBe(original?.type);
    };
    controller.setAmbientAllowed(false, true);
    expectSame(shown);
    controller.setAmbientAllowed(true, true);
    for (const covered of [false, true]) {
      controller.setGuideCovered(covered);
      expectSame(shown);
      expectSame({ shown: false, holdWhileHidden: true });
      expectSame(null);
      controller.setGuideWidth(707);
      expectSame(null);
      controller.setGuideWidth(823);
      expectSame(shown);
      controller.setGuideCovered(false);
      expectSame(shown);
    }
    expect(starts).toEqual(['one']);
    expect(stops).toEqual([]);
    controller.setGuideCovered(true);
    controller.retainGuidePreview(false);
    expect(picture(null)).toBeUndefined();
    expect(stops).toEqual([plan.sessionId]);
  } finally {
    controller.dispose();
  }
});
