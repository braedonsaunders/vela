import { expect, test } from 'bun:test';
import { screenContentSize } from '../src/screen/content-size';

test('an implicit flex basis leaves room for a card’s wrapped content above its minimum', () => {
  const card = { minHeight: 220, flexGrow: 1, flexShrink: 1, flexBasis: '0%' } as const;
  expect<unknown>(screenContentSize(card, { flex: '1' }, 'column')).toEqual({
    minHeight: 220, flexGrow: 1, flexShrink: 0, flexBasis: undefined,
  });
  expect(screenContentSize(card, { flex: '1' }, 'row')).toBe(card);
  expect(screenContentSize(card, { flex: '1 1 0%' }, 'column')).toBe(card);
  const fixed = { ...card, height: 300 };
  expect(screenContentSize(fixed, { flex: '1' }, 'column')).toBe(fixed);
});

test('a pane with a zero minimum keeps shrinking, so a bar under it stays on screen', () => {
  for (const minHeight of [0, '0%'] as const) {
    const pane = { minHeight, flexGrow: 1, flexShrink: 1, flexBasis: '0%' } as const;
    expect(screenContentSize(pane, { flex: '1', 'min-height': '0px' }, 'column')).toBe(pane);
  }
});
