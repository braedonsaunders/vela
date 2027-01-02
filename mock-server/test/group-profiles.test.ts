import { expect, test } from 'bun:test';
import type { Library, Page, ProfileChoices, Tokens } from '@vela/protocol/types';
import { launchMock } from './launch';

test('profile switching authorizes the device and PIN, rotates the grant and applies the new viewer policy', async () => {
  const mock = await launchMock({ VELA_MOCK_PROFILE_GROUPS: '2' });
  const device = { id: 'group-picker-device', name: 'Test', platform: 'web', appVersion: '0.2.0' };
  const request = (path: string, bearer?: string, body?: object, key?: string, deviceId = device.id) =>
    fetch(mock.url + '/vela/v0' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'X-Vela-Device-Id': deviceId, 'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    const signIn = async (username: string) => (await request('/auth/sign-in', undefined, {
      device, username, password: 'vela', idempotencyKey: username,
    })).json() as Promise<Tokens>;
    const [demo, outsider] = await Promise.all([signIn('demo'), signIn('outsider')]);
    const choices = async (token: Tokens) => (await request('/profiles', token.accessToken)).json() as Promise<ProfileChoices>;
    const offered = (await choices(demo)).switchable;
    expect(offered.map(profile => [profile.id, profile.pinRequired])).toEqual([
      ['viewer-second', true], ['viewer-library', false],
    ]);
    const avatar = (id: string) => ({ id, kind: 'person' as const, tag: '1', sizes: [{ width: 240, height: 240, url: `/vela/v0/images/plexavatar-${id}` }] });
    const group = await choices(demo);
    expect(group.active.avatar).toEqual(avatar('viewer-demo'));
    expect(group.switchable.map(profile => profile.avatar)).toEqual([avatar('viewer-second'), avatar('viewer-library')]);
    expect((await choices(outsider)).active.avatar).toEqual(avatar('viewer-outsider'));
    const picture = await fetch(mock.url + '/vela/v0/images/plexavatar-viewer-second');
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toBe('image/svg+xml');
    expect((await choices(outsider)).switchable).toEqual([]);

    const target = { profileId: 'viewer-second', pin: '1234' };
    const path = '/profiles/switch';
    expect((await request(path, outsider.accessToken, target, 'unshared')).status).toBe(403);
    expect((await request(path, demo.accessToken, target, 'wrong-device', 'another-device')).status).toBe(401);
    expect((await request(path, demo.accessToken, { profileId: target.profileId }, 'no-pin')).status).toBe(403);
    const libraries = async (bearer: string) =>
      ((await (await request('/libraries', bearer)).json()) as Page<Library>).items.map(library => library.id);
    expect(await libraries(demo.accessToken)).toContain('shows');

    const switched = await request(path, demo.accessToken, target, 'switch');
    expect(switched.status).toBe(200);
    const next = await switched.json() as Tokens;
    expect(next.viewer.id).toBe(target.profileId);
    expect(await libraries(next.accessToken)).not.toContain('shows');
    expect((await request('/profiles', demo.accessToken)).status).toBe(401);
    expect((await request(path, demo.accessToken, { ...target, pin: '1235' }, 'switch')).status).toBe(409);
    expect(await (await request(path, demo.accessToken, target, 'switch')).json()).toEqual(next);
    expect((await choices(next)).switchable.map(profile => profile.id)).toEqual([demo.viewer.id]);
    expect((await choices(next)).active.avatar).toEqual(avatar('viewer-second'));
    expect((await request(path, next.accessToken, { profileId: 'viewer-library' }, 'other-group')).status).toBe(403);
  } finally {
    await mock.stop();
  }
});
