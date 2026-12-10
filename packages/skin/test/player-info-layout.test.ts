import { expect, test } from 'bun:test';
import { playbackInfoLayout } from '../src/widgets/player/info-layout';

test('compact playback info borrows only the title space its measured source needs', () => {
  expect(playbackInfoLayout(259, 12, 101, 140)).toEqual({ top: 101, maxHeight: 146 });
  expect(playbackInfoLayout(259, 12, 101, 155)).toEqual({ top: 92, maxHeight: 155 });
  expect(playbackInfoLayout(259, 12, 101, 180)).toEqual({ top: 67, maxHeight: 180 });
  expect(playbackInfoLayout(259, 12, 101, 247)).toEqual({ top: 0, maxHeight: 247 });
});

test('a shorter controls band keeps the card scrollable or hides it', () => {
  expect(playbackInfoLayout(111, 12, 61, 155)).toEqual({ top: 61, maxHeight: 38 });
  expect(playbackInfoLayout(70, 12, 61, 155)).toBeUndefined();
  expect(playbackInfoLayout(undefined, 12, 61, 155)).toBeUndefined();
});
