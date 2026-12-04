import { expect, test } from 'bun:test';
import type { TitleDetail, Tokens, WatchResponse } from '../../packages/protocol/types';
import { launchMock } from './launch';

test('the second viewer has separate watch state on the same mock device', async () => {
  const mock = await launchMock();
  const device = { id: 'multi-viewer-device', name: 'Test', platform: 'web', appVersion: '0.2.0' };
  const title = '/titles/title-1-1';
  const request = (path: string, token?: string, body?: object) =>
    fetch(mock.url + '/vela/v0' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Vela-Device-Id': device.id, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    const signIn = async (username: string) => (await request('/auth/sign-in', undefined, {
      device, username, password: 'vela', idempotencyKey: username,
    })).json() as Promise<Tokens>;
    const [first, second] = await Promise.all([signIn('demo'), signIn('second-viewer')]);
    const read = async (tokens: Tokens) => (await (await request(title, tokens.accessToken)).json() as TitleDetail).title.watch;
    const original = await read(first);
    const originalSecond = await read(second);
    expect(originalSecond?.played).toBe(false);
    const response = await request(title + '/watch', second.accessToken, { played: true, idempotencyKey: 'watch' });
    expect(((await response.json()) as WatchResponse).watch?.played).toBe(true);
    expect((await read(second))?.played).toBe(true);
    expect(await read(first)).toEqual(original);
    await request(title + '/watch', second.accessToken, { played: false, idempotencyKey: 'restore' });
  } finally {
    await mock.stop();
  }
});
