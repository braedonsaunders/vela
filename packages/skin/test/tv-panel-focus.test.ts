import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { restoreTvPanelFocus } from '../src/widgets/guide/tv-panel-focus';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('a TV panel waits for dismissal and retries until the returning control actually has focus', () => {
  let requests = 0;
  let focused = false;
  restoreTvPanelFocus(() => { requests++; }, () => focused);
  expect(requests).toBe(0);
  jest.advanceTimersByTime(16);
  expect(requests).toBe(1);
  jest.advanceTimersByTime(48);
  expect(requests).toBe(2);
  focused = true;
  jest.advanceTimersByTime(300);
  expect(requests).toBe(2);
});

test('reopening the panel cancels any pending focus restoration', () => {
  let requests = 0;
  const cancel = restoreTvPanelFocus(() => { requests++; }, () => false);
  jest.advanceTimersByTime(16);
  cancel();
  jest.advanceTimersByTime(300);
  expect(requests).toBe(1);
});

test('automatic focus still restores the requested grid position once', () => {
  let requests = 0;
  restoreTvPanelFocus(() => { requests++; }, () => true);
  jest.advanceTimersByTime(300);
  expect(requests).toBe(1);
});
