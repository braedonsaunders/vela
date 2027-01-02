import { expect, mock, test } from 'bun:test';

const events: string[] = [];
let entered = 0;
mock.module('../src/router', () => ({
  router: { push: (target: unknown) => { events.push(`push:${typeof target === 'string' ? target : (target as { pathname: string }).pathname}`); } },
}));
mock.module('../src/data/preferences', () => ({ preferences: { get: () => null, set: () => {} } }));
const { openLiveTv } = await import('../src/live-tv-entry');
type Live = Parameters<typeof openLiveTv>[0];

(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (run: () => void) => setTimeout(run, 1);
/** The path on show, following the pushes once the app has drawn them. */
let shown = '/';
const home = () => { if (events.includes('push:/live')) shown = '/live'; return shown; };
const fakeLive = (destination: { kind: string; id?: string }) => ({
  liveTvDestination: async () => destination,
  enterGuide: () => { entered += 1; },
  holdGuide: () => { events.push('hold'); },
  watchOverGuide: (id: string) => { events.push(`watch:${id}`); },
}) as unknown as Live;

test('the guide choice opens the guide at once without deciding a channel', () => {
  events.length = 0; shown = '/';
  entered = 0;
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'guide', home);
  expect(events).toEqual(['push:/live']);
  // A guide kept from an earlier visit learns that it was chosen again.
  expect(entered).toBe(1);
});

test('the last-channel choice opens the channel full screen with the guide underneath it', async () => {
  events.length = 0; shown = '/';
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'last-channel', home);
  await Bun.sleep(20);
  // The guide's page is on show, held empty, before the channel covers it, so Back lands on it.
  expect(events).toEqual(['hold', 'push:/live', 'watch:second']);
});

test('no usable channel, and no Live TV, both open the guide as today', async () => {
  events.length = 0; shown = '/';
  openLiveTv(fakeLive({ kind: 'guide' }), 'last-channel', home);
  await Bun.sleep(0);
  openLiveTv(null, 'last-channel', home);
  expect(events).toEqual(['push:/live', 'push:/live']);
});

test('going elsewhere while the channel is decided leaves the viewer there', async () => {
  events.length = 0; shown = '/';
  let path = '/';
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'last-channel', () => path);
  path = '/library/movies';
  await Bun.sleep(0);
  expect(events).toEqual([]);
});

test('choosing Live TV twice opens the channel once', async () => {
  events.length = 0; shown = '/';
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'last-channel', home);
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'last-channel', home);
  await Bun.sleep(20);
  expect(events).toEqual(['hold', 'push:/live', 'watch:second']);
});

test('leaving the guide before the channel covers it keeps the channel away', async () => {
  events.length = 0; shown = '/';
  let path = '/';
  openLiveTv(fakeLive({ kind: 'channel', id: 'second' }), 'last-channel', () => path);
  await Bun.sleep(0);
  path = '/library/movies';
  await Bun.sleep(20);
  expect(events).toEqual(['hold', 'push:/live']);
});
