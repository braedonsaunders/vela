import { expect, test } from 'bun:test';
import { afterKeyboardReturn, keyboardOpened, RETURN_FOCUS_MS } from '../src/widgets/common/keyboard-return';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a move asked for by Done follows the return of a sheet that is slow to close', async () => {
  const order: string[] = [];
  const closed = keyboardOpened();
  afterKeyboardReturn(() => order.push('result'));
  await wait(RETURN_FOCUS_MS + 80);
  expect(order).toEqual([]);
  closed(() => order.push('field'));
  await wait(RETURN_FOCUS_MS + 80);
  expect(order).toEqual(['field', 'result']);
});

test('a cancelled move never runs, and a move after the sheet has gone needs no sheet', async () => {
  const order: string[] = [];
  const closed = keyboardOpened();
  const cancel = afterKeyboardReturn(() => order.push('cancelled'));
  cancel();
  closed();
  await wait(RETURN_FOCUS_MS + 30);
  afterKeyboardReturn(() => order.push('late'));
  await wait(RETURN_FOCUS_MS + 80);
  expect(order).toEqual(['late']);
});
