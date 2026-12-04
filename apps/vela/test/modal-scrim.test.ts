import { expect, test } from 'bun:test';
import { detailFrames, previousRouteKey } from '../src/modal-scrim';

test('consecutive detail frames keep one scrim until the stack is dismissed', () => {
  const frames = detailFrames();
  const unmountPage = frames.mount('plugin-page');
  const unmountTitle = frames.mount('title');
  expect(frames.needsScrim('library')).toBe(true);
  expect(frames.needsScrim('plugin-page')).toBe(false);
  expect(frames.needsScrim('title')).toBe(false);
  expect(frames.needsScrim('player')).toBe(true);
  unmountTitle();
  expect(frames.needsScrim('plugin-page')).toBe(false);
  unmountPage();
  expect(frames.needsScrim('plugin-page')).toBe(true);
});

test('an Expo wrapper does not hide the preceding detail in the nested stack', () => {
  const root = { routes: [{ key: 'generated-root', state: {
    routes: [{ key: 'library' }, { key: 'plugin-page' }, { key: 'title' }],
  } }] };
  expect(previousRouteKey(root, 'title')).toBe('plugin-page');
  expect(previousRouteKey(root, 'plugin-page')).toBe('library');
  expect(previousRouteKey(root, 'library')).toBeNull();
  expect(previousRouteKey(root, 'other')).toBeUndefined();
});
