import { expect, test } from 'bun:test';
import type { Channel } from '@vela/protocol/types';
import { launchDestination, liveTvDestination, readLaunchSettings, readLiveTvEntry, saveLaunchSettings, saveLiveTvEntry } from '../src/live/launch';

const live = { destination: 'live', resumeLastChannel: true } as const;
const home = { destination: 'home', resumeLastChannel: false } as const;

test('launch settings default to Home with resume off and persist without a viewer key', () => {
  const values = new Map<string, string>();
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => { values.set(key, value); },
  };
  expect(readLaunchSettings(storage)).toEqual(home);
  saveLaunchSettings(storage, live);
  expect(readLaunchSettings(storage)).toEqual(live);
  expect([...values.keys()]).toEqual(['launch-settings']);
  values.set('launch-settings', '{broken');
  expect(readLaunchSettings(storage)).toEqual(home);
  values.set('launch-settings', '{"destination":"other","resumeLastChannel":"true"}');
  expect(readLaunchSettings(storage)).toEqual(home);
});

test('Home, unsupported servers and the guide do not look up the last channel', async () => {
  let reads = 0;
  const unexpected = () => { reads++; throw new Error('Unexpected channel lookup'); };
  const source = { channels: unexpected };
  expect(await launchDestination(home, source, unexpected)).toEqual({ kind: 'home' });
  expect(await launchDestination(live, null, unexpected)).toEqual({ kind: 'home' });
  expect(await launchDestination({ ...live, resumeLastChannel: false }, source, unexpected)).toEqual({ kind: 'guide' });
  expect(reads).toBe(0);
});

test('the Live TV entry choice defaults to the guide, persists on its own key and ignores bad values', () => {
  const values = new Map<string, string>();
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => { values.set(key, value); },
  };
  expect(readLiveTvEntry(storage)).toBe('guide');
  saveLiveTvEntry(storage, 'last-channel');
  expect(readLiveTvEntry(storage)).toBe('last-channel');
  expect([...values.keys()]).toEqual(['live-tv-entry']);
  values.set('live-tv-entry', 'channel');
  expect(readLiveTvEntry(storage)).toBe('guide');
  // Independent of the startup choice stored beside it.
  saveLaunchSettings(storage, live);
  expect(readLiveTvEntry(storage)).toBe('guide');
  saveLiveTvEntry(storage, 'last-channel');
  expect(readLaunchSettings(storage)).toEqual(live);
});

test('the guide entry choice never looks up the last channel', async () => {
  let reads = 0;
  const unexpected = () => { reads++; throw new Error('Unexpected channel lookup'); };
  expect(await liveTvDestination('guide', { channels: unexpected }, unexpected)).toEqual({ kind: 'guide' });
  expect(await liveTvDestination('last-channel', null, unexpected)).toEqual({ kind: 'guide' });
  expect(reads).toBe(0);
});

test('the last-channel entry choice opens the remembered channel only while it is in the lineup', async () => {
  const second: Channel = { id: 'second', number: '2', name: 'Second', kind: 'channel', artwork: [], favorite: false };
  const source = { channels: async () => ({ items: [second], continuation: 'exhausted' as const }) };
  expect(await liveTvDestination('last-channel', source, () => 'second')).toEqual({ kind: 'channel', id: 'second' });
  expect(await liveTvDestination('last-channel', source, () => 'removed')).toEqual({ kind: 'guide' });
  expect(await liveTvDestination('last-channel', source, () => null)).toEqual({ kind: 'guide' });
  expect(await liveTvDestination('last-channel', { channels: async () => { throw new Error('offline'); } }, () => 'second')).toEqual({ kind: 'guide' });
});

test('a lineup that never answers opens the guide within the bound instead of blocking', async () => {
  const hanging = { channels: () => new Promise<never>(() => {}) };
  const started = Date.now();
  expect(await liveTvDestination('last-channel', hanging, () => 'second', 20)).toEqual({ kind: 'guide' });
  expect(Date.now() - started).toBeLessThan(30_000);
});

test('resume finds the remembered channel on a later lineup page and otherwise opens the guide', async () => {
  const second: Channel = { id: 'second', number: '2', name: 'Second', kind: 'channel', artwork: [], favorite: false };
  const source = {
    channels: async (cursor?: string) => cursor
      ? { items: [second], continuation: 'exhausted' as const }
      : { items: [], nextCursor: 'two', continuation: 'more' as const },
  };
  expect(await launchDestination(live, source, () => 'second')).toEqual({ kind: 'channel', id: 'second' });
  expect(await launchDestination(live, source, () => 'removed')).toEqual({ kind: 'guide' });
  expect(await launchDestination(live, source, () => null)).toEqual({ kind: 'guide' });
  expect(await launchDestination(live, { channels: async () => { throw new Error('offline'); } }, () => 'second')).toEqual({ kind: 'guide' });
});
