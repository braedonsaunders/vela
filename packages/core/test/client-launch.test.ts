import { expect, test } from 'bun:test';
import { ClientLaunchPreparation, clientLaunchEligible, clientLaunchOrigin, parseClientLaunch } from '../src/client-launch';
import type { ClientLaunch } from '../src/wire';

const origin = 'https://ether.test/proxy';
const base = origin + '/vela/v0/launch/scoped-ticket';
const expiresAt = '2035-01-02T00:00:00Z';
const now = Date.parse('2035-01-01T00:00:00Z');

function fixture(): ClientLaunch {
  return {
    version: 1, titleId: 'interactive-counter', expiresAt, playerUrl: base + '/player/',
    companion: { firstSlot: 2, lastSlot: 3, pageUrl: base + '/companion/index.html', assets: ['counter.js'] },
    menuActions: [{ id: 'reset', label: 'Reset', parameter: { label: 'Value', min: 0, max: 5, default: 0 } }],
    payload: { arbitraryPluginData: { nested: ['kept', 123] } },
  };
}

test('only the declared launch version and the host capability enable Play', () => {
  expect(clientLaunchEligible({ version: 1 }, true)).toBe(true);
  expect(clientLaunchEligible({ version: 1 }, false)).toBe(false);
  expect(clientLaunchEligible({ version: 2 }, true)).toBe(false);
  expect(clientLaunchEligible(undefined, true)).toBe(false);
});

test('a launch opts into suspend explicitly', () => {
  const launch = fixture();
  expect(parseClientLaunch(launch, origin, launch.titleId, now).supportsSuspend).toBeUndefined();
  expect(parseClientLaunch({ ...launch, supportsSuspend: true }, origin, launch.titleId, now).supportsSuspend).toBe(true);
  expect(() => parseClientLaunch({ ...launch, supportsSuspend: 'true' }, origin, launch.titleId, now)).toThrow('Invalid client launch');
});

test('only the registered desktop scheme and exact HTTP(S) origins may embed', () => {
  expect(clientLaunchOrigin('vela-app://app')).toBe('vela-app://app');
  expect(clientLaunchOrigin('http://vela.localhost')).toBe('http://vela.localhost');
  expect(clientLaunchOrigin('https://vela.example')).toBe('https://vela.example');
  expect(clientLaunchOrigin('vela-app://another-app')).toBeUndefined();
  expect(clientLaunchOrigin('another-app://app')).toBeUndefined();
  expect(clientLaunchOrigin('https://vela.example/path')).toBeUndefined();
});

test('preserves the opaque plugin payload and binds the companion bundle to the same ticket', () => {
  const launch = fixture();
  expect(parseClientLaunch(launch, origin, launch.titleId, now)).toEqual(launch);
  expect(() => parseClientLaunch({ ...launch, titleId: 'another' }, origin, launch.titleId, now)).toThrow('Invalid client launch');
  expect(() => parseClientLaunch(launch, origin, launch.titleId, Date.parse(expiresAt))).toThrow('Invalid client launch');
  for (const playerUrl of ['https://other.test/vela/v0/launch/scoped-ticket/player/', base + '/player?query=yes', base + '/player/%2e%2e/']) {
    expect(() => parseClientLaunch({ ...launch, playerUrl }, origin, launch.titleId, now)).toThrow('Invalid client launch');
  }
  for (const companion of [
    { ...launch.companion!, assets: ['../counter.js'] },
    { ...launch.companion!, assets: ['counter.js', 'counter.js'] },
    { ...launch.companion!, pageUrl: launch.companion!.pageUrl.replace('scoped-ticket', 'other-ticket') },
  ]) {
    expect(() => parseClientLaunch({ ...launch, companion }, origin, launch.titleId, now)).toThrow('Invalid client launch');
  }
});

test('Play consumes the matching in-flight title preparation once', async () => {
  const preparation = new ClientLaunchPreparation();
  const launch = fixture();
  const response = Promise.withResolvers<ClientLaunch>();
  let signal: AbortSignal | undefined;
  const leave = preparation.prepare('viewer/origin/item', requestSignal => {
    signal = requestSignal;
    return response.promise;
  });
  preparation.prepare('viewer/origin/item', async () => { throw new Error('Duplicate'); });
  expect(await preparation.take('other viewer/origin/item')).toBeUndefined();
  preparation.claim('viewer/origin/item');
  leave?.();
  expect(signal?.aborted).toBe(false);
  expect(preparation.prepare('another title', async () => launch)).toBeUndefined();
  const play = preparation.take('viewer/origin/item');
  response.resolve(launch);
  expect(await play).toBe(launch);
  expect(await preparation.take('viewer/origin/item')).toBeUndefined();
});

test('a warmup-only ticket cannot be consumed for playback', async () => {
  const preparation = new ClientLaunchPreparation();
  const launch = { ...fixture(), prefetchOnly: true as const, expiresAt: new Date(Date.now() + 10_000).toISOString() };
  expect(parseClientLaunch(launch, origin, launch.titleId)).toEqual(launch);
  preparation.prepare('cold title', async () => launch);
  preparation.claim('cold title');
  expect(await preparation.take('cold title')).toBeUndefined();
  expect(await preparation.take('cold title')).toBeUndefined();
});

test('switching or leaving titles aborts unused preparation and Play refreshes an expired ticket', async () => {
  const preparation = new ClientLaunchPreparation();
  const signals: AbortSignal[] = [];
  const launch = { ...fixture(), expiresAt: new Date(Date.now() - 10_000).toISOString() };
  const request = async (signal: AbortSignal) => { signals.push(signal); return launch; };
  preparation.prepare('first title', request);
  preparation.prepare('second title', request);
  expect(signals[0]?.aborted).toBe(true);
  expect(await preparation.take('second title')).toBeUndefined();
  const leave = preparation.prepare('third title', request);
  leave?.();
  expect(signals[2]?.aborted).toBe(true);
  expect(await preparation.take('third title')).toBeUndefined();
});
