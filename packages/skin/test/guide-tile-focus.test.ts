import { expect, test } from 'bun:test';
import { createTileFocus } from '../src/widgets/guide/tile';

test('the drawn preview follows the control that has the remote', () => {
  const focus = createTileFocus();
  let changes = 0;
  const stop = focus.observe(() => { changes += 1; });
  focus.set('action', true);
  expect(focus.current()).toBe('action');
  // Android reports the new control's focus before the old one's blur.
  focus.set('speaker', true);
  focus.set('action', false);
  expect(focus.current()).toBe('speaker');
  focus.set('speaker', false);
  expect(focus.current()).toBeNull();
  expect(changes).toBe(3);
  stop();
  focus.set('action', true);
  expect(changes).toBe(3);
});
