import { expect, test } from 'bun:test';
import { askedEditor } from '../src/widgets/common/asked-editor';

test('a remote move onto the bare editor is not a request to type', () => {
  const editor = askedEditor();
  expect(editor.landed()).toBe(false);
  editor.ask();
  expect(editor.landed()).toBe(true);
  // The next arrival needs its own request.
  expect(editor.landed()).toBe(false);
});
