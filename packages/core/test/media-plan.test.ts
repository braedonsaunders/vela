import { expect, test } from 'bun:test';
import { mediaPlan, scopedPlan } from '../src/protocol/media';
import type * as V from '../src/wire';

const origin = 'https://ether.example';
const plan = (delivery: string) => ({ sessionId: 's', paths: [], audioTracks: [], subtitleTracks: [
  { id: 'found', kind: 'subtitle', language: 'nl', name: 'Dutch', codec: 'webvtt', delivery: { kind: 'external', format: 'webvtt', url: delivery } },
] }) as unknown as V.PlaybackPlan;

test('a sidecar delivered by path is made absolute against the server, so native players can fetch it', () => {
  expect(mediaPlan(plan('/sessions/media/s/t/found-subtitles/a.vtt'), origin).subtitleTracks[0]!.delivery)
    .toEqual({ kind: 'external', format: 'webvtt', url: `${origin}/sessions/media/s/t/found-subtitles/a.vtt` });
  // One somewhere else, or carrying credentials, is left exactly as the server sent it.
  expect((mediaPlan(plan('https://cdn.example/a.vtt'), origin).subtitleTracks[0]!.delivery as { url: string }).url).toBe('https://cdn.example/a.vtt');
  expect((mediaPlan(plan('https://u:p@ether.example/a.vtt'), origin).subtitleTracks[0]!.delivery as { url: string }).url).toBe('https://u:p@ether.example/a.vtt');
});

const empty = { paths: [], audioTracks: [], subtitleTracks: [] };
const valid = '/sessions/media/session-secret/grant-secret/master.m3u8?token=query-secret';
const path = { url: valid, readiness: 'ready', qualities: [], audioRenditions: [] };
const track = { url: valid };
const toPlan = (value: object) => ({ ...empty, ...value }) as unknown as V.PlaybackPlan;

test('a relative grant is resolved without altering the media reference', () => {
  const input = toPlan({ paths: [path] });
  expect(mediaPlan(input, origin).paths[0]!.url).toBe(origin + valid);
  expect(input.paths[0]!.url).toBe(valid);
});

test('broker rejection names every checked field without exposing the grant', () => {
  const outside = 'https://user-secret:pass-secret@other.example:32550/sessions/media/session-secret/grant-secret?token=query-secret#fragment-secret';
  const cases = [
    ['paths[0].url', { paths: [{ ...path, url: outside }] }],
    ['paths[0].qualities[0].url', { paths: [{ ...path, qualities: [{ url: outside }] }] }],
    ['paths[0].audioRenditions[0].url', { paths: [{ ...path, audioRenditions: [{ url: outside }] }] }],
    ['audioTracks[0].url', { audioTracks: [{ ...track, url: outside }] }],
    ['subtitleTracks[0].url', { subtitleTracks: [{ ...track, url: outside }] }],
  ] as const;
  const warnings: string[] = [];
  const warn = console.warn;
  try {
    console.warn = message => { warnings.push(String(message)); };
    for (const [field, fixture] of cases) {
      const message = `Media URL outside bound session broker: ${field} absolute scheme=https host=other.example:32550 path=/sessions/media; bound scheme=https host=ether.example path=/sessions/media`;
      expect(() => mediaPlan(toPlan(fixture), origin)).toThrow(message);
      expect(warnings.pop()).toBe(`[vela] ${message}`);
    }
  } finally {
    console.warn = warn;
  }
});

test('broker diagnostics redact unknown path segments and malformed URL details', () => {
  expect(() => mediaPlan(toPlan({ paths: [{ ...path, url: '/session-secret/grant-secret?token=query-secret' }] }), origin))
    .toThrow('paths[0].url relative scheme=https host=ether.example path=/[redacted]/[redacted]');
  expect(() => mediaPlan(toPlan({ paths: [{ ...path, url: 'http://[host-secret?token=query-secret' }] }), origin))
    .toThrow('paths[0].url absolute scheme=(unavailable) host=(unavailable) path=(unavailable)');
});

test('scoped plans report a credential-bearing sidecar and reject relative references', () => {
  const scope = { origin, pathPrefix: '/library/parts/' };
  const valid = plan(`${origin}/library/parts/123/subtitles.vtt`);
  expect(scopedPlan(valid, scope)).toBe(valid);
  expect(() => scopedPlan(plan(`${origin}/library/parts/123/subtitles.vtt?access_token=query-secret`), scope))
    .toThrow('subtitleTracks[0].delivery.url absolute scheme=https host=ether.example path=/library/parts; bound scheme=https host=ether.example path=/library/parts');
  expect(() => scopedPlan(plan('/library/parts/123/subtitles.vtt'), scope))
    .toThrow('subtitleTracks[0].delivery.url relative scheme=https host=ether.example path=/library/parts');
});

test('a playable original survives an unavailable adaptive offer without a URL', () => {
  const offer = {
    id: 'adaptive-hls', readiness: 'unavailable', transport: 'hls', kind: 'remux',
    adaptiveUnavailable: 'hls_unavailable', qualities: [],
  };
  const original = { ...path, id: 'primary', original: true, transport: 'file' };
  const input = toPlan({ paths: [original, offer], selectedPathId: 'primary' });
  const normalized = mediaPlan(input, origin);
  expect(normalized.paths[0]!.url).toBe(origin + valid);
  expect(normalized.paths[1]).toMatchObject({ id: offer.id, readiness: 'unavailable', adaptiveUnavailable: offer.adaptiveUnavailable });
  expect(Object.hasOwn(normalized.paths[1]!, 'url')).toBe(false);
  expect(scopedPlan(normalized, { origin, pathPrefix: '/sessions/media/' })).toBe(normalized);
});

test('an unavailable offer with a URL still has to stay within scope', () => {
  const url = 'https://other.example/sessions/media/session-secret/grant-secret';
  const input = toPlan({ paths: [{ ...path, readiness: 'unavailable', url }] });
  expect(() => mediaPlan(input, origin)).toThrow('paths[0].url absolute');
  expect(() => scopedPlan(input, { origin, pathPrefix: '/sessions/media/' })).toThrow('paths[0].url absolute');
  const nested = toPlan({ paths: [{ readiness: 'unavailable', qualities: [{ url }] }] });
  expect(() => mediaPlan(nested, origin)).toThrow('paths[0].qualities[0].url absolute');
  expect(() => scopedPlan(nested, { origin, pathPrefix: '/sessions/media/' })).toThrow('paths[0].qualities[0].url absolute');
});

test('a ready or preparing path must have a URL', () => {
  for (const readiness of ['ready', 'preparing']) {
    const input = toPlan({ paths: [{ readiness, qualities: [] }] });
    expect(() => mediaPlan(input, origin)).toThrow('paths[0].url');
    expect(() => scopedPlan(input, { origin, pathPrefix: '/sessions/media/' })).toThrow('paths[0].url');
  }
});
