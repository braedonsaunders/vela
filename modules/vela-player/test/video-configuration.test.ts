import { expect, test } from 'bun:test';
import { sameVideoConfiguration } from '../web/engine/core/decode/video-configuration';
import type { VideoTrack } from '../web/engine/core/types';

const track = (over: Partial<VideoTrack> = {}, description = [1, 100, 0, 31]): VideoTrack => ({
  id: 'video:1', kind: 'video', containerTrackId: 1, sourceIndex: null, codec: 'h264', language: 'und',
  width: 1024, height: 576, rotation: 0, fieldOrder: null, color: {},
  config: { codec: 'avc1.64001f', description: new Uint8Array(description) }, ...over,
});

test('the same picture from another encoder needs its own decoder setup', () => {
  expect(sameVideoConfiguration(track(), track())).toBe(true);
  expect(sameVideoConfiguration(track(), track({}, [1, 100, 0, 30]))).toBe(false);
  expect(sameVideoConfiguration(track(), track({}, [1, 100, 0, 31, 0]))).toBe(false);
  expect(sameVideoConfiguration(track(), track({ height: 540 }))).toBe(false);
  expect(sameVideoConfiguration(track(), track({ color: { transfer: 'pq' } } as unknown as Partial<VideoTrack>))).toBe(false);
});
