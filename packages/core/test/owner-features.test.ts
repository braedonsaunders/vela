import { expect, test } from 'bun:test';
import type { ServerCapabilities } from '@vela/protocol/types';
import { ownerFeatures, sameOwnerFeatures } from '../src/store/owner-features';
import { Session } from '../src/store/session';
import type { VelaPlatform } from '../src/store/platform';
import { MemoryStore } from './helpers';

test('owner switches preserve each feature’s legacy default', () => {
  expect(ownerFeatures()).toEqual({ favoritesAllowed: true, playlistsAvailable: undefined, calendarAvailable: false, watchlistAvailable: false });
  expect(ownerFeatures({ favoritesList: { available: false } }).favoritesAllowed).toBe(true);
  expect(ownerFeatures({ favorites: { available: true }, playlists: { available: true }, calendar: { available: true } }))
    .toEqual({ favoritesAllowed: true, playlistsAvailable: true, calendarAvailable: true, watchlistAvailable: false });
  expect(ownerFeatures({ favorites: { available: false }, playlists: { available: false } }))
    .toEqual({ favoritesAllowed: false, playlistsAvailable: false, calendarAvailable: false, watchlistAvailable: false });
});

test('the same session applies new capability revisions and ignores stale answers', () => {
  const updates: ReturnType<typeof ownerFeatures>[] = [];
  const session = new Session({
    secrets: new MemoryStore(), device: { name: 'Browser', platform: 'web' }, appVersion: '0.2.90',
    media: Promise.resolve({}), artWidth: 640,
  } as unknown as VelaPlatform, next => updates.push(next));
  const capabilities = (revision: number, available: boolean) => ({
    revision, features: { favorites: { available }, playlists: { available }, calendar: { available } },
  } as ServerCapabilities);
  session.adoptCapabilities(capabilities(1, true));
  session.adoptCapabilities(capabilities(2, false), true);
  session.adoptCapabilities(capabilities(1, true));
  session.adoptCapabilities(capabilities(3, true), true);
  expect(updates).toEqual([
    { favoritesAllowed: true, playlistsAvailable: true, calendarAvailable: true, watchlistAvailable: false },
    { favoritesAllowed: false, playlistsAvailable: false, calendarAvailable: false, watchlistAvailable: false },
    { favoritesAllowed: true, playlistsAvailable: true, calendarAvailable: true, watchlistAvailable: false },
  ]);
});

test('a server that starts to offer reminders after an update is noticed over the remembered offers', () => {
  const calendar = { calendar: { available: true } };
  const before = ownerFeatures(calendar as never);
  const after = ownerFeatures({ ...calendar, liveReminders: { available: true } } as never);
  expect(sameOwnerFeatures(before, after)).toBe(false);
  expect(sameOwnerFeatures(after, before)).toBe(false);
  expect(sameOwnerFeatures(after, ownerFeatures({ liveReminders: { available: true }, ...calendar } as never))).toBe(true);
});

test('each single offer and the diagnostics limits count as a change', () => {
  const none = ownerFeatures();
  for (const features of [{ calendar: { available: true } }, { watchlist: { available: true } }, { liveReminders: { available: true } },
    { playlists: { available: true } }, { favorites: { available: false } }, { clientDiagnostics: { available: true, maxBytes: 1, minIntervalSeconds: 2 } }])
    expect(sameOwnerFeatures(none, ownerFeatures(features as never))).toBe(false);
  expect(sameOwnerFeatures(none, ownerFeatures())).toBe(true);
});
