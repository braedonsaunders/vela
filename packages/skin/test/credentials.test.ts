import { expect, test } from 'bun:test';
import { credentialsReady, addressComplete, openingServer, type ServerOption } from '../src/widgets/auth/connect/model';

test('a blank password is ready only when the server supports it', () => {
  expect(credentialsReady('demo', '', true)).toBe(true);
  expect(credentialsReady('demo', '', false)).toBe(false);
  expect(credentialsReady('demo', 'secret', false)).toBe(true);
  expect(credentialsReady('  ', '', true)).toBe(false);
});

test('a remote opens the server list on a server that answers', () => {
  const server = (id: string, status: ServerOption['status'], selected = false): ServerOption =>
    ({ id, name: id, kind: 'ether', kindLabel: 'Ether', selected, status, viewer: '', message: '' });
  // The one last used no longer answers.
  expect(openingServer([server('a', 'unreachable'), server('b', 'ready'), server('c', 'unreachable', true)])).toBe('b');
  expect(openingServer([server('a', 'unreachable'), server('c', 'signed-out', true)])).toBe('c');
  expect(openingServer([server('a', 'unreachable')])).toBe('a');
  expect(openingServer([])).toBeUndefined();
});

test('an address is checked once it can be a whole one', () => {
  for (const typed of ['', '1', '10.', '10.77', '10.77.0', '10.77.0.', '10.77.0:7860', '10.77.0.1:', 'plex.', 'http://', 'http://10.77.0'])
    expect([typed, addressComplete(typed)]).toEqual([typed, false]);
  for (const typed of ['10.77.0.1', '10.77.0.1:7860', 'http://10.77.0.1:7860/vela', 'nas', 'plex.example.com', 'nas:8096', '[fe80::1]:8096'])
    expect([typed, addressComplete(typed)]).toEqual([typed, true]);
});
