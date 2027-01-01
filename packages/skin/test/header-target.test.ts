import { expect, test } from 'bun:test';
import { headerTarget } from '../src/header-target';

test('a header control grows to finger size around its content', () => {
  const label: Record<string, string | undefined> = { 'flex-direction': 'column', padding: '4px' };
  headerTarget(label, false);
  expect(label).toMatchObject({ 'min-height': 'max(44, 44px, 0px)', 'justify-content': 'center' });
  const row: Record<string, string | undefined> = { 'flex-direction': 'row' };
  headerTarget(row, true);
  expect(row).toMatchObject({ 'min-height': 'max(44px, 0px)', 'align-items': 'center' });
});

test("a document's own placement in a header control is kept", () => {
  const tab: Record<string, string | undefined> = { 'flex-direction': 'row', 'align-items': 'baseline', 'min-height': '50px' };
  headerTarget(tab, true);
  expect(tab['align-items']).toBe('baseline');
  expect(tab['min-height']).toBe('max(44px, 50px)');
  const column: Record<string, string | undefined> = { 'justify-content': 'flex-end' };
  headerTarget(column, false);
  expect(column['justify-content']).toBe('flex-end');
});
