import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { launchMock } from './launch';

const poster = '/vela/v0/artwork/title-1-7?kind=poster';

test('mock artwork defaults to SVG', async () => {
  const mock = await launchMock({ VELA_MOCK_RASTER_ART: '0' });
  try {
    const response = await fetch(`${mock.url}${poster}&width=310`);
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await response.text()).toContain('width="310" height="465"');
  } finally {
    await mock.stop();
  }
});

test('raster artwork preserves requested dimensions and reuses cached encodes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vela-raster-artwork-'));
  const env = { VELA_MOCK_RASTER_ART: '1', VELA_MOCK_RASTER_ART_ROOT: directory };
  const request = (url: string, width: number) => fetch(`${url}${poster}&width=${width}`);
  try {
    const first = await launchMock(env);
    let encoded: Uint8Array<ArrayBuffer>;
    try {
      const device = { id: 'raster-test', name: 'Raster Test', platform: 'web', appVersion: '0.1.0' };
      const signedIn = await fetch(`${first.url}/vela/v0/auth/sign-in`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'vela', device, idempotencyKey: 'raster-sign-in' }),
      });
      expect(signedIn.status).toBe(200);
      const { accessToken } = await signedIn.json() as { accessToken: string };
      const detail = await fetch(`${first.url}/vela/v0/titles/title-1-7`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'X-Vela-Device-Id': device.id },
      });
      expect(detail.status).toBe(200);
      expect(await detail.text()).toMatch(/\/vela\/v0\/artwork\/[^"]+&raster=1"/);
      const responses = await Promise.all([request(first.url, 310), request(first.url, 310)]);
      const [a, b] = await Promise.all(responses.map(async response => new Uint8Array(await response.arrayBuffer())));
      expect(responses.map(response => response.headers.get('Content-Type'))).toEqual(['image/jpeg', 'image/jpeg']);
      expect(a.byteLength).toBeGreaterThan(25_000);
      expect(a.byteLength).toBeLessThan(45_000);
      expect(b).toEqual(a);
      expect(await sharp(a).metadata()).toMatchObject({ format: 'jpeg', width: 310, height: 465 });
      encoded = a;
    } finally {
      await first.stop();
    }
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    const cached = join(directory, files[0]!);
    const written = (await stat(cached)).mtimeMs;
    const restarted = await launchMock(env);
    try {
      expect(new Uint8Array(await (await request(restarted.url, 310)).arrayBuffer())).toEqual(encoded);
      expect((await stat(cached)).mtimeMs).toBe(written);
      const smaller = new Uint8Array(await (await request(restarted.url, 160)).arrayBuffer());
      expect(await sharp(smaller).metadata()).toMatchObject({ format: 'jpeg', width: 160, height: 240 });
    } finally {
      await restarted.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
