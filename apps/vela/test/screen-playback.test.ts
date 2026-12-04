import { expect, test } from 'bun:test';
import { screenItemRoute } from '../src/screen-playback';

test('screen item playback opens only an eligible app and otherwise follows its title or video route', () => {
  expect(screenItemRoute('counter', { playTarget: 'counter|app' })).toBe('/play/app/[id]');
  expect(screenItemRoute('counter', { playTarget: '' })).toBe('/title/[id]');
  expect(screenItemRoute('film', { playTarget: 'counter|app' })).toBe('/watch/[id]');
  expect(screenItemRoute('film', {})).toBe('/watch/[id]');
  expect(screenItemRoute('film')).toBe('/watch/[id]');
});
