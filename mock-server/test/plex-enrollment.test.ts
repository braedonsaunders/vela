import { expect, test } from 'bun:test';
import type { PlexHomeSelection, ServerCapabilities, Tokens } from '../../packages/protocol/types';
import { launchMock } from './launch';

test('Plex Home enrollment enforces PINs and keeps the initiating grant independent', async () => {
  const mock = await launchMock({ VELA_MOCK_PLEX_HOME: '1', VELA_MOCK_PLEX_ENROLL: '1' });
  const device = { id: 'plex-enrollment-device', name: 'Test', platform: 'web', appVersion: '0.2.0' };
  const url = (path: string) => mock.url + '/vela/v0' + path;
  const headers = (accessToken?: string) => ({
    'Content-Type': 'application/json', 'X-Vela-Device-Id': device.id,
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  });
  const post = (path: string, body: object, accessToken?: string) =>
    fetch(url(path), { method: 'POST', headers: headers(accessToken), body: JSON.stringify(body) });
  try {
    const capability = await fetch(url('/capabilities')).then(response => response.json()) as ServerCapabilities;
    expect(capability.plexHomeProfileEnroll).toBe(true);
    const start = await post('/auth/sign-in', { username: 'demo', password: 'vela', device, idempotencyKey: 'sign-in' });
    const outgoing = await start.json() as Tokens;
    const challenge = await post('/auth/plex/profiles/challenge', { device, idempotencyKey: 'challenge' }, outgoing.accessToken);
    const { selectionToken } = await challenge.json() as PlexHomeSelection;
    const enroll = (pin: string, key: string) => post('/auth/plex/profile/enroll',
      { selectionToken, profileId: 'owner', pin, device, idempotencyKey: key }, outgoing.accessToken);
    expect((await enroll('0000', 'wrong-pin')).status).toBe(401);
    const response = await enroll('1234', 'right-pin');
    expect(response.status).toBe(200);
    const member = await response.json() as Tokens;
    expect(member.viewer.id).toBe('owner');
    expect(await (await enroll('1234', 'right-pin')).json()).toEqual(member);
    const read = (token: string) => fetch(url('/capabilities'), { headers: headers(token) });
    expect((await read(outgoing.accessToken)).status).toBe(200);
    expect((await post('/auth/revoke', { idempotencyKey: 'revoke', refreshToken: member.refreshToken }, member.accessToken)).ok).toBe(true);
    expect((await read(member.accessToken)).status).toBe(401);
    expect((await read(outgoing.accessToken)).status).toBe(200);
  } finally {
    await mock.stop();
  }
});
