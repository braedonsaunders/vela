import { expect, test } from 'bun:test';
import type { ServerAdapter } from '../src/adapter';
import { VelaError } from '../src/adapter/errors';
import { signInFailure } from '../src/store/auth';
import { hasPasswordSignIn } from '../src/adapter/capabilities';
import { nativeConnection } from '../src/adapter/connection';
import { EtherAdapter } from '../src/adapter/ether';
import { FakeCredentials } from './helpers';

const origin = 'https://media.example';
const credentials = new FakeCredentials(null);

test.each(['jellyfin', 'emby', 'silo', 'plex'] as const)('%s advertises its password sign-in requirements', kind => {
  const { adapter } = nativeConnection({ id: kind, kind, name: kind, origin, basePath: '/' }, credentials, () => {});
  expect(hasPasswordSignIn(adapter)).toBe(kind !== 'plex');
  expect(hasPasswordSignIn(adapter) && adapter.allowsEmptyPassword === true).toBe(kind === 'jellyfin' || kind === 'emby');
});

test('Ether requires a password', () => {
  const adapter: ServerAdapter = new EtherAdapter(origin, credentials, 'test');
  expect(hasPasswordSignIn(adapter)).toBe(true);
  expect(hasPasswordSignIn(adapter) && adapter.allowsEmptyPassword === true).toBe(false);
});

test.each([
  ['password', 401, 'unauthorized', 'Incorrect username or password.'],
  ['password', 429, 'rate_limited', 'Too many sign-in attempts. Wait a moment and try again.'],
  ['plex', 401, 'unauthorized', 'Plex could not complete sign-in. Try again.'],
  ['code', 410, 'expired_token', 'Code expired. Go back to request another.'],
  ['password', 500, 'internal_error', 'Could not sign in. Try again.'],
] as const)('%s sign-in presents HTTP %i as a retryable message', (method, status, code, expected) => {
  const error = new VelaError({ class: status === 401 ? 'auth' : 'request', code, message: code, retry: { allowed: false } }, status);
  expect(signInFailure(error, method)).toBe(expected);
});

test('fetch errors give actionable copy for network and TLS failures', () => {
  for (const error of [new TypeError('Failed to fetch'), new TypeError('Load failed'), new TypeError('Network request failed')]) {
    expect(signInFailure(error, 'password')).toBe("Couldn't reach the server. Check the address and connection. If it uses HTTPS, check its certificate.");
  }
});
