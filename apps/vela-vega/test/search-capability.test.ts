import { expect, test } from 'bun:test';
import { NativeSearchView } from '../src/optional';

test('Vega uses the document search when the tvOS search view is unavailable', () => {
  expect(NativeSearchView).toBeUndefined();
});
