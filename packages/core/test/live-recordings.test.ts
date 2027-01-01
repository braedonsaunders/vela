// Live TV recording (features.liveRecording): the Ether wire mapping, what the app is offered, which
// actions a programme shows, and the guide's recordings store (one read per window, changes, refresh).
import { afterEach, expect, test } from 'bun:test';
import { advertise } from '../src/adapter/advertise';
import type { ServerAdapter, ServerDescription } from '../src/adapter';
import { EtherAdapter } from '../src/adapter/ether';
import { LiveRecordings, recordingActions, recordingMark, recordingsWindow, type RecordingsApi } from '../src/live/recordings';
import { Live, initialLive } from '../src/store/live';
import type { Session } from '../src/store/session';
import type { Playback } from '../src/store/playback';
import { StateBox } from '../src/store/state';
import type { VelaState } from '../src/store';
import type * as V from '../src/wire';
import { FakeCredentials, restoreFetch, routeFetch } from './helpers';

afterEach(restoreFetch);

const HOUR = 3600000;
const T0 = Date.parse('2026-12-07T12:00:00Z');
const iso = (at: number) => new Date(at).toISOString();
const recording = (overrides: Partial<V.LiveRecording> = {}): V.LiveRecording => ({
  id: 'rec-1', programmeId: 'p1', channelId: 'c1', name: 'News', start: iso(T0 + HOUR), end: iso(T0 + 2 * HOUR), status: 'scheduled', ...overrides,
});

test('the Ether adapter speaks the recording routes, each mutation with its own key', async () => {
  const listed: V.LiveRecordingsResponse = { items: [recording()], rules: [{ id: 'rule-1', name: 'News', channelId: 'c1' }] };
  const seen = routeFetch({
    'GET /vela/v0/live/recordings': listed,
    'POST /vela/v0/live/recordings': { recording: recording() },
    'DELETE /vela/v0/live/recordings/rec%2F1': { accepted: true },
    'DELETE /vela/v0/live/recording-rules/rule-1': { accepted: true },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  const query = { from: '2026-12-07T12:00:00.000Z', until: '2026-12-07T18:00:00.000Z' };
  expect(await adapter.liveRecordings(query)).toEqual(listed);
  expect(await adapter.recordProgramme({ programmeId: 'p1', series: false, idempotencyKey: 'k1' })).toEqual({ recording: recording() });
  expect(await adapter.cancelRecording('rec/1', { idempotencyKey: 'k2' })).toEqual({ accepted: true });
  expect(await adapter.cancelRecordingRule('rule-1', { idempotencyKey: 'k3' })).toEqual({ accepted: true });
  expect(seen.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
    'GET /vela/v0/live/recordings', 'POST /vela/v0/live/recordings',
    'DELETE /vela/v0/live/recordings/rec%2F1', 'DELETE /vela/v0/live/recording-rules/rule-1',
  ]);
  expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual(query);
  expect(seen.map(call => call.body)).toEqual([undefined, { programmeId: 'p1', series: false, idempotencyKey: 'k1' }, { idempotencyKey: 'k2' }, { idempotencyKey: 'k3' }]);
  expect(seen.slice(2).map(call => call.headers.get('Idempotency-Key'))).toEqual(['k2', 'k3']);
  expect(seen.every(call => call.headers.get('Authorization') === 'Bearer token-1')).toBe(true);
});

test('recording reaches the app only from an adapter with Live TV and the recording operations', () => {
  const feature = { available: true, series: true };
  const description = { features: { liveRecording: feature } } as unknown as ServerDescription;
  const ether = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  expect(advertise(ether, description).features.liveRecording).toEqual(feature);
  // Jellyfin, Plex and Silo have Live TV (or not) but no recording operations: the feature is withheld.
  const liveOnly = { channels() {}, guide() {} } as unknown as ServerAdapter;
  expect(advertise(liveOnly, description).features.liveRecording).toBeUndefined();
  expect(advertise(ether, { features: {} } as unknown as ServerDescription).features.liveRecording).toBeUndefined();
});

test('the live store offers recording only when this viewer may record', async () => {
  const calls: unknown[][] = [];
  const adapter = {
    channels() {}, guide() {},
    liveRecordings: async (...args: unknown[]) => { calls.push(['list', ...args]); return { items: [], rules: [] }; },
    recordProgramme: async (request: V.LiveRecordRequest) => {
      calls.push(['record', request]);
      return request.series ? { rule: { id: 'rule-1', name: 'News' } } : { recording: recording() };
    },
    createRecordingRule: async (request: V.LiveRecordRuleRequest) => {
      calls.push(['createRule', request]);
      return { rule: { id: 'rule-1', name: 'News' }, outcome: 'already_recorded' };
    },
    cancelRecording: async (...args: unknown[]) => { calls.push(['cancel', ...args]); return { accepted: true }; },
    cancelRecordingRule: async (...args: unknown[]) => { calls.push(['cancelRule', ...args]); return { accepted: true }; },
  };
  const access = async (liveRecording?: V.ServerCapabilities['features']['liveRecording']) => {
    const connection = { record: { id: 'server' }, adapter, images: async () => ({}) };
    const session = { onReset() {}, ready: async () => connection, features: { liveTV: { available: true }, liveRecording }, tokens: async () => null, declared: async () => ({}) };
    return new Live(new StateBox({ live: initialLive } as unknown as VelaState), session as unknown as Session, { server: {} } as unknown as Playback).access();
  };
  expect((await access())?.recordings).toBeUndefined();
  expect((await access({ available: false, reason: 'not_allowed', series: false }))?.recordings).toBeUndefined();
  const offered = (await access({ available: true, series: true }))!.recordings!;
  expect(offered.offer).toEqual({ series: true });
  expect(await offered.api.record('p1', true, 'k1')).toEqual({ kind: 'rule', rule: { id: 'rule-1', name: 'News' } });
  expect(await offered.api.record('p2', false, 'k2')).toEqual({ kind: 'recording', recording: recording() });
  await offered.api.cancel('rec-1', 'k3');
  await offered.api.cancelRule('rule-1', 'k4');
  const keys = calls.map(([kind, request, deletion]) => ((kind === 'record' ? request : deletion) as V.Mutation).idempotencyKey);
  expect(calls.map(call => call[0])).toEqual(['record', 'record', 'cancel', 'cancelRule']);
  expect(calls[0]![1]).toMatchObject({ programmeId: 'p1', series: true });
  expect(calls[1]![1]).toMatchObject({ programmeId: 'p2', series: false });
  expect(calls[2]![1]).toBe('rec-1');
  expect(calls[3]![1]).toBe('rule-1');
  expect(keys.every(key => typeof key === 'string' && key.length > 0)).toBe(true);
  expect(new Set(keys).size).toBe(4);
  expect(calls[2]![3]).toBe(false);
  expect(calls[3]![3]).toBe(false);

  const v2Flags = { available: true, series: true, rules: true, bodylessDelete: true };
  const unversioned = (await access(v2Flags))!.recordings!;
  await unversioned.api.record('p1', true, 'unversioned');
  expect(calls.at(-1)?.[0]).toBe('record');
  const v2 = (await access({ ...v2Flags, version: 2 }))!.recordings!;
  expect(await v2.api.record('p1', true, 'v2-rule')).toEqual({
    kind: 'rule', rule: { id: 'rule-1', name: 'News' }, outcome: 'already_recorded',
  });
  expect(calls.at(-1)).toEqual(['createRule', { programmeId: 'p1', idempotencyKey: 'v2-rule' }]);
  await v2.api.cancel('rec-1', 'v2-delete');
  expect(calls.at(-1)).toEqual(['cancel', 'rec-1', { idempotencyKey: 'v2-delete' }, true]);
  await v2.api.cancelRule('rule-1', 'v2-delete-rule');
  expect(calls.at(-1)).toEqual(['cancelRule', 'rule-1', { idempotencyKey: 'v2-delete-rule' }, true]);

  const partial = (await access({ available: true, series: true, version: 2, rules: false, bodylessDelete: true }))!.recordings!;
  await partial.api.record('p1', true, 'legacy-create');
  expect(calls.at(-1)?.[0]).toBe('record');

});

test('which recording actions a programme offers', () => {
  const upcoming = { id: 'p1', ended: false, episode: 'S1 E2 · Pilot' };
  const film = { id: 'p1', ended: false, seriesEligible: false };
  const series = { series: true };
  expect(recordingActions(upcoming, undefined, undefined)).toEqual([]);
  expect(recordingActions({ ...upcoming, ended: true }, undefined, series)).toEqual([]);
  expect(recordingActions({ ...upcoming, id: '' }, undefined, series)).toEqual([]);
  expect(recordingActions({ ...upcoming, id: 'archive-range:c1:2026-12-07T10:00:00Z' }, undefined, series)).toEqual([]);
  expect(recordingActions(upcoming, undefined, series)).toEqual(['record', 'recordSeries']);
  expect(recordingActions(upcoming, undefined, { series: false })).toEqual(['record']);
  expect(recordingActions({ id: 'news', ended: false }, undefined, series)).toEqual(['record', 'recordSeries']);
  expect(recordingActions(film, undefined, series)).toEqual(['record']);
  expect(recordingActions({ ...upcoming, guideGap: true }, undefined, series)).toEqual([]);
  expect(recordingActions(upcoming, recording(), series)).toEqual(['cancel']);
  expect(recordingActions(upcoming, recording({ status: 'conflict' }), series)).toEqual(['cancel']);
  expect(recordingActions(upcoming, recording({ status: 'recording' }), series)).toEqual(['stop']);
  expect(recordingActions(upcoming, recording({ ruleId: 'rule-1' }), series, 'rule-1')).toEqual(['cancel', 'cancelSeries']);
  expect(recordingActions(upcoming, recording({ status: 'recording', ruleId: 'rule-1' }), series, 'rule-1')).toEqual(['stop', 'cancelSeries']);
  expect(recordingActions(upcoming, recording({ status: 'recording', ruleId: 'removed' }), series)).toEqual(['stop']);
  expect(recordingActions(upcoming, undefined, series, 'rule-1')).toEqual(['cancelSeries']);
  // A finished or failed job no longer holds the airing: it can be recorded again.
  expect(recordingActions(upcoming, recording({ status: 'failed' }), series)).toEqual(['record', 'recordSeries']);
  expect([recordingMark(recording()), recordingMark(recording({ status: 'recording' })), recordingMark(recording({ status: 'conflict' })),
    recordingMark(recording({ status: 'completed' })), recordingMark(undefined)]).toEqual(['scheduled', 'recording', 'conflict', '', '']);
});

test('a read covers whole three-hour blocks, at most a week', () => {
  const base = Date.parse('2026-12-07T09:00:00Z');
  expect(recordingsWindow(base + 20 * 60000, base + 2 * HOUR)).toEqual({ from: base, until: base + 3 * HOUR });
  expect(recordingsWindow(base + HOUR, base + 4 * HOUR)).toEqual({ from: base, until: base + 6 * HOUR });
  expect(recordingsWindow(base, base + 30 * 24 * HOUR)).toEqual({ from: base, until: base + 7 * 24 * HOUR });
});

function clock(start = T0) {
  let now = start, id = 0;
  const tasks = new Map<number, { at: number; run(): void }>();
  const timing = {
    now: () => now,
    set: (run: () => void, delay: number) => { tasks.set(++id, { at: now + delay, run }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: (timer: ReturnType<typeof setTimeout> | undefined) => { tasks.delete(timer as unknown as number); },
  };
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { timing, settle, pending: () => tasks.size, async advance(delay: number) {
    const until = now + delay;
    while (true) {
      const next = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > until) break;
      now = next[1].at; tasks.delete(next[0]); next[1].run(); await settle();
    }
    now = until; await settle();
  } };
}

function fakeApi(items: V.LiveRecording[] = [], rules: V.LiveRecordingRule[] = []) {
  const reads: V.LiveRecordingsQuery[] = [];
  const changes: string[] = [];
  let failNext = false;
  const keys: string[] = [];
  const state = { items, rules };
  const api: RecordingsApi = {
    list: async query => { reads.push(query); return { items: state.items, rules: state.rules }; },
    record: async (programmeId, series, key) => {
      keys.push(key);
      changes.push(`record ${programmeId}${series ? ' series' : ''}`);
      if (failNext) { failNext = false; throw new Error('refused'); }
      if (series) {
        const rule = { id: 'rule-1', name: 'News', channelId: 'c1' };
        state.rules = [rule];
        return { kind: 'rule', rule };
      }
      const made = recording({ id: `rec-${programmeId}`, programmeId });
      state.items = [...state.items, made];
      return { kind: 'recording', recording: made };
    },
    // As Ether: a running recording is stopped and kept; a scheduled one goes.
    cancel: async id => {
      changes.push(`cancel ${id}`);
      state.items = state.items.flatMap(item => item.id !== id ? [item] : item.status === 'recording' ? [{ ...item, status: 'partial' as const }] : []);
    },
    // The rule and its future airings go; what has started stays.
    cancelRule: async id => {
      changes.push(`cancelRule ${id}`);
      state.rules = state.rules.filter(rule => rule.id !== id);
      state.items = state.items.filter(item => item.ruleId !== id || Date.parse(item.start) <= T0);
    },
  };
  return { api, reads, changes, state, keys, failOnce() { failNext = true; } };
}

test('the store reads once per window, only while the guide is open', async () => {
  const time = clock();
  const server = fakeApi();
  const store = new LiveRecordings(server.api, { series: true }, time.timing);
  store.setWindow(T0, T0 + 2 * HOUR);
  await time.settle();
  expect(server.reads).toEqual([]);
  store.setActive(true);
  await time.settle();
  expect(server.reads).toEqual([{ from: iso(Date.parse('2026-12-07T12:00:00Z')), until: iso(Date.parse('2026-12-07T15:00:00Z')) }]);
  // Scrolling inside the block asks nothing; crossing into the next one reads the new window.
  store.setWindow(T0 + 30 * 60000, T0 + 2.5 * HOUR);
  await time.settle();
  expect(server.reads).toHaveLength(1);
  store.setWindow(T0 + HOUR, T0 + 4 * HOUR);
  await time.settle();
  expect(server.reads.at(-1)).toEqual({ from: iso(T0), until: iso(T0 + 6 * HOUR) });
  // Closing and opening the guide reads the window again.
  store.setActive(false);
  store.setActive(true);
  await time.settle();
  expect(server.reads).toHaveLength(3);
  store.dispose();
});

test('record and cancel change the view at once and read the window again', async () => {
  const time = clock();
  const server = fakeApi();
  const store = new LiveRecordings(server.api, { series: true }, time.timing);
  store.setActive(true);
  store.setWindow(T0, T0 + 3 * HOUR);
  await time.settle();
  const reads = server.reads.length;
  let emits = 0;
  store.subscribe(() => emits++);

  expect(await store.record('p1')).toBe(true);
  expect(server.changes).toEqual(['record p1']);
  expect(store.mark('p1')).toBe('scheduled');
  expect(store.recording('p1')?.id).toBe('rec-p1');
  await time.settle();
  expect(server.reads.length).toBe(reads + 1);
  expect(emits).toBe(2);

  expect(await store.cancel('p1')).toBe(true);
  expect(server.changes.at(-1)).toBe('cancel rec-p1');
  expect(store.mark('p1')).toBe('');
  await time.settle();
  expect(server.reads.length).toBe(reads + 2);
  // Nothing to cancel: no request.
  expect(await store.cancel('p1')).toBe(false);
  expect(server.changes).toHaveLength(2);
  store.dispose();
});

test('stopping a running recording keeps it and a series rule confirms before its airing is planned', async () => {
  const time = clock();
  const running = recording({ id: 'rec-live', programmeId: 'live', start: iso(T0 - HOUR), end: iso(T0 + HOUR), status: 'recording', ruleId: 'rule-1' });
  const next = recording({ id: 'rec-next', programmeId: 'next', start: iso(T0 + HOUR), end: iso(T0 + 2 * HOUR), ruleId: 'rule-1' });
  const server = fakeApi([running, next], [{ id: 'rule-1', name: 'News', channelId: 'c1' }]);
  const store = new LiveRecordings(server.api, { series: true }, time.timing);
  store.setActive(true);
  store.setWindow(T0, T0 + 3 * HOUR);
  await time.settle();
  expect(store.mark('live')).toBe('recording');
  expect(store.view().rules).toHaveLength(1);

  expect(store.mark('next')).toBe('scheduled');
  // Stop keeps what was recorded.
  expect(await store.cancel('live')).toBe(true);
  expect(store.recording('live')?.status).toBe('partial');
  expect(store.mark('live')).toBe('');
  await time.settle();
  expect(store.recording('live')?.status).toBe('partial');
  // Cancel series removes the rule and the airings still to come.
  expect(await store.cancelSeries('next')).toBe(true);
  expect(server.changes).toEqual(['cancel rec-live', 'cancelRule rule-1']);
  expect(store.mark('next')).toBe('');
  await time.settle();
  expect(store.view().rules).toEqual([]);
  expect(store.recording('next')).toBeUndefined();
  expect(store.recording('live')?.status).toBe('partial');

  const before = server.reads.length;
  expect(await store.record('p9', true)).toBe(true);
  expect(server.changes.at(-1)).toBe('record p9 series');
  expect(store.view().rules.map(rule => rule.id)).toEqual(['rule-1']);
  expect(store.ruleFor('p9')).toBe('rule-1');
  expect(store.mark('p9')).toBe('');
  await time.settle();
  expect(server.reads.length).toBe(before + 1);
  await time.advance(5000);
  expect(server.reads.length).toBe(before + 1);
  store.dispose();
});

test('a refused change is reported for its programme until the next change', async () => {
  const time = clock();
  const server = fakeApi();
  const store = new LiveRecordings(server.api, { series: false }, time.timing);
  store.setActive(true);
  store.setWindow(T0, T0 + 3 * HOUR);
  await time.settle();
  const readsBefore = server.reads.length;
  server.failOnce();
  expect(await store.record('p1')).toBe(false);
  expect(store.view().failed).toBe('p1');
  expect(store.view().busy.size).toBe(0);
  expect(server.reads).toHaveLength(readsBefore);
  // Without the series offer a series request is sent as a one-off.
  expect(await store.record('p1', true)).toBe(true);
  expect(server.changes.at(-1)).toBe('record p1');
  expect(store.view().failed).toBe('');
  expect(server.keys[1]).toBe(server.keys[0]);
  store.dispose();
});

test('a status change at an airing edge is read once, then nothing more', async () => {
  const time = clock();
  const server = fakeApi([recording({ start: iso(T0 + HOUR), end: iso(T0 + 2 * HOUR) })]);
  const store = new LiveRecordings(server.api, { series: true }, time.timing);
  store.setActive(true);
  store.setWindow(T0, T0 + 3 * HOUR);
  await time.settle();
  expect(server.reads).toHaveLength(1);
  await time.advance(HOUR + 5000);
  expect(server.reads).toHaveLength(2);
  await time.advance(HOUR);
  expect(server.reads).toHaveLength(3);
  server.state.items = [recording({ status: 'completed' })];
  await time.advance(HOUR);
  expect(server.reads).toHaveLength(3);
  store.setActive(false);
  expect(time.pending()).toBe(0);
  store.dispose();
});

test('an unchanged schedule keeps both snapshots and emits nothing', async () => {
  const time = clock();
  const server = fakeApi();
  const store = new LiveRecordings(server.api, { series: true }, time.timing);
  let emits = 0;
  let markEmits = 0;
  store.subscribe(() => emits++);
  store.subscribeMarks(() => markEmits++);
  const empty = store.view();
  store.setWindow(T0, T0 + 3 * HOUR);
  store.setActive(true);
  await time.settle();
  expect(store.view()).toBe(empty);
  expect(emits).toBe(0);
  await store.record('p1');
  const marks = store.readMarks();
  expect(markEmits).toBe(1);
  const view = store.view();
  server.state.items = server.state.items.map(item => ({ ...item }));
  store.refresh();
  await time.settle();
  expect(store.view()).toBe(view);
  expect(store.readMarks()).toBe(marks);
  expect(emits).toBe(2);
  expect(markEmits).toBe(1);
  store.dispose();
});

test('the Ether adapter sends the v2 rule route and bodyless DELETEs', async () => {
  const answer: V.LiveRecordRuleResult = {
    rule: { id: 'rule-1', name: 'News' }, recording: { ...recording(), ruleId: 'rule-1' },
  };
  const seen = routeFetch({
    'POST /vela/v0/live/recording-rules': answer,
    'DELETE /vela/v0/live/recordings/rec-1': { accepted: true },
    'DELETE /vela/v0/live/recording-rules/rule-1': { accepted: true },
  });
  const adapter = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  const request = { programmeId: 'p1', idempotencyKey: 'create' };
  expect(await adapter.createRecordingRule(request)).toEqual(answer);
  await adapter.cancelRecording('rec-1', { idempotencyKey: 'cancel' }, true);
  await adapter.cancelRecordingRule('rule-1', { idempotencyKey: 'delete-rule' }, true);
  expect(seen.map(call => call.body)).toEqual([request, undefined, undefined]);
  expect(seen.slice(1).map(call => call.headers.get('Idempotency-Key'))).toEqual(['cancel', 'delete-rule']);
});

test('a v2 rule displays its confirmed airing from the mutation response', async () => {
  const time = clock();
  const rule = { id: 'rule-1', name: 'News' };
  const planned = { ...recording(), ruleId: rule.id };
  const base = fakeApi();
  const store = new LiveRecordings({
    ...base.api,
    record: async programmeId => programmeId === 'p1'
      ? { kind: 'rule', rule, recording: planned }
      : { kind: 'rule', rule, outcome: 'not_selected' },
  }, { series: true }, time.timing);
  expect(await store.record('p1', true)).toBe(true);
  expect(store.mark('p1')).toBe('scheduled');
  expect(store.ruleFor('p1')).toBe(rule.id);
  expect(await store.record('other', true)).toBe(true);
  expect(store.mark('other')).toBe('');
  const omission = store.view().pendingRules.get('other')?.outcome;
  expect(omission).toBe('not_selected');
  expect(recordingActions({ id: 'other', ended: false }, undefined, store.offer, store.ruleFor('other'), omission))
    .toEqual(['record', 'cancelSeries']);
  store.dispose();
});

test('an omitted v2 airing can cancel its new rule even with a historical recording', async () => {
  const time = clock();
  const old = recording({ status: 'partial', ruleId: 'old-rule' });
  const rule = { id: 'new-rule', name: 'News' };
  const server = fakeApi([old]);
  const store = new LiveRecordings({
    ...server.api,
    record: async () => {
      server.state.rules = [rule];
      return { kind: 'rule', rule, outcome: 'already_recorded' };
    },
  }, { series: true }, time.timing);
  store.setWindow(T0, T0 + 3 * HOUR);
  store.setActive(true);
  await time.settle();
  expect(store.ruleFor('p1')).toBeUndefined();
  expect(await store.record('p1', true)).toBe(true);
  expect(store.ruleFor('p1')).toBe(rule.id);
  expect(await store.cancelSeries('p1')).toBe(true);
  expect(server.changes).toEqual(['cancelRule new-rule']);
  expect(store.ruleFor('p1')).toBeUndefined();
  store.dispose();
});
