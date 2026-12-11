import { expect, test } from 'bun:test';
import { guardRemoteFocus, reportsFocusGuard, setRemoteFocusGuard } from '../src/tv-focus';
import { PICTURE_TEST_ID, SCRUBBER_TEST_ID } from '../src/widgets/player/remote-actions';

test('the focus guard reaches the host only once the host has installed it', () => {
  const guarded: unknown[] = [];
  const controls = [SCRUBBER_TEST_ID, 'player-toggle'];
  try {
    expect(reportsFocusGuard()).toBe(false);
    guardRemoteFocus(PICTURE_TEST_ID);
    expect(guarded).toEqual([]);
    setRemoteFocusGuard((id, handoff, ids) => guarded.push([id, handoff, ids]));
    expect(reportsFocusGuard()).toBe(true);
    guardRemoteFocus(PICTURE_TEST_ID, SCRUBBER_TEST_ID, controls);
    guardRemoteFocus(null);
    expect(guarded).toEqual([[PICTURE_TEST_ID, SCRUBBER_TEST_ID, controls], [null, null, []]]);
  } finally {
    setRemoteFocusGuard(undefined);
  }
});
