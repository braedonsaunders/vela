import { expect, test } from 'bun:test';
import { VelaError } from '../src/adapter/errors';
import { Playback, initialPlayback } from '../src/store/playback';
import type { VelaState } from '../src/store';
import type { Session } from '../src/store/session';
import { StateBox } from '../src/store/state';
import type { PlaybackPlan, PlaybackRequest } from '../src/wire';

test('a refused reminder tune leaves the film and position intact and makes one request', async () => {
  const film = { ...initialPlayback, phase: 'playing', target: { kind: 'title', id: 'film', positionSeconds: 83 },
    plan: { sessionId: 'film-session' }, sessionId: 'film-session' } as const;
  const box = new StateBox({ playback: film } as unknown as VelaState);
  const rows: PlaybackRequest[] = [];
  const adapter = {
    async startPlayback(request: PlaybackRequest) {
      rows.push(request);
      throw new VelaError({ class: 'capacity', code: 'provider_connection_cap', message: 'Full', retry: { allowed: false } }, 409);
    },
  };
  const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter }), negotiate: async () => {}, client: {},
    features: { queuedPlayback: { available: true } }, tokens: async () => ({ viewer: { id: 'viewer' } }),
  } as unknown as Session;
  const playback = new Playback(box, session, () => {}, () => {});
  await expect(playback.stageReminderChannel('one')).rejects.toThrow('Full');
  expect(box.get().playback).toBe(film as unknown as VelaState['playback']);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ channelId: 'one', queued: true });
});

test('a successful reminder stages its plan without changing the active film until the watch route adopts it', async () => {
  const film = { ...initialPlayback, phase: 'playing', target: { kind: 'title', id: 'film', positionSeconds: 83 },
    plan: { sessionId: 'film-session', state: 'ended' }, sessionId: 'film-session' } as const;
  const live = { sessionId: 'live-session', sourceGeneration: 0, seekGeneration: 0, positionSeconds: 0,
    channelId: 'one', selectedPathId: 'hls', state: 'ready', paths: [{ id: 'hls', transport: 'hls' }] } as PlaybackPlan;
  const box = new StateBox({ playback: film } as unknown as VelaState);
  const adapter = { startPlayback: async () => live, command: async () => live, sessionSnapshot: async () => ({ plan: live }) };
  const session = { epoch: 0, onReset() {}, ready: async () => ({ adapter, plan: (p: PlaybackPlan) => p, record: { id: 's' } }),
    negotiate: async () => {}, features: {}, client: {}, tokens: async () => ({ viewer: { id: 'viewer' } }),
  } as unknown as Session;
  const playback = new Playback(box, session, () => {}, () => {});
  const key = await playback.stageReminderChannel('one');
  expect(key).toBeDefined();
  expect(box.get().playback).toBe(film as unknown as VelaState['playback']);
  expect(playback.takeReminderChannel('other', key!)).toBe(false);
  expect(playback.takeReminderChannel('one', key!)).toBe(true);
  expect(box.get().playback.plan?.sessionId).toBe('live-session');
  expect(playback.takeReminderChannel('one', key!)).toBe(false);
  await playback.stop();
});
