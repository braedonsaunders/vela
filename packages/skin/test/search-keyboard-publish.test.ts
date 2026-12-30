import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { SEARCH_KEYBOARD_PAUSE_MS, searchKeyboardPublish } from '../src/widgets/search/search-keyboard-publish';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('publishes only the latest edit once typing pauses', () => {
  const publish = jest.fn();
  const keyboard = searchKeyboardPublish('', publish);
  keyboard.edit('a');
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS - 1);
  keyboard.edit('ab');
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS - 1);
  expect(publish).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(publish.mock.calls).toEqual([['ab']]);
});

test('publishes an empty edit and skips the last published query on close', () => {
  const publish = jest.fn();
  const close = jest.fn();
  const keyboard = searchKeyboardPublish('observ', publish);
  keyboard.edit('observe');
  keyboard.edit('observ');
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS);
  expect(publish).not.toHaveBeenCalled();
  keyboard.edit('');
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS);
  keyboard.finish(close);
  expect(publish.mock.calls).toEqual([['']]);
  expect(close.mock.calls).toEqual([['']]);
});

test.each(['Done', 'Back'])('%s flushes a pending edit before closing', action => {
  const events: string[] = [];
  const keyboard = searchKeyboardPublish('', text => events.push(`publish:${text}`));
  const close = (text: string) => events.push(`${action}:${text}`);
  keyboard.edit('observ');
  keyboard.finish(close);
  expect(events).toEqual(['publish:observ', `${action}:observ`]);
  keyboard.edit('observatory');
  keyboard.finish(close);
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS);
  expect(events).toEqual(['publish:observ', `${action}:observ`]);
});

test('disposing discards pending edits and prevents later publication', () => {
  const publish = jest.fn();
  const close = jest.fn();
  const keyboard = searchKeyboardPublish('', publish);
  keyboard.edit('ab');
  keyboard.dispose();
  keyboard.edit('abc');
  keyboard.finish(close);
  jest.advanceTimersByTime(SEARCH_KEYBOARD_PAUSE_MS);
  expect(publish).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});
