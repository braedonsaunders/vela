import { expect, test } from 'bun:test';
import { focusStyle, hasGroupLook, insetFocusBorders, supportsGroupFocusPaint } from '../src/focus-style';

test('focus has a paired inset ring and preserves the control transform', () => {
  const transform = [{ translateY: -2 }];
  const focused = focusStyle(transform);
  expect(focused.outlineColor).toBe('#ffffff');
  expect(focused.outlineWidth).toBe(3);
  expect(focused.outlineOffset).toBe(-3);
  expect(focused.boxShadow).toContain('#101216');
  expect(focused.transform).toEqual([{ translateY: -2 }, { scale: 1.025 }]);
  expect(transform).toEqual([{ translateY: -2 }]);
});

test('reduced motion retains the ring without adding scale', () => {
  const focused = focusStyle(undefined, true);
  expect(focused.outlineWidth).toBe(3);
  expect(focused.transform).toBeUndefined();
});

test('a marked reading stop (an About line) wears its ring around it, clear of the text', () => {
  const around = focusStyle(undefined, false, true);
  expect(around.outlineColor).toBe('#ffffff');
  expect(around.outlineOffset).toBeGreaterThan(0);
  // No inset band: on a box without padding it fell on the glyphs.
  expect(around.boxShadow).toBeUndefined();
  expect(around.transform).toEqual([{ scale: 1.025 }]);
  expect(focusStyle(undefined, true, true).transform).toBeUndefined();
});

test('controls keep the inset ring', () => {
  expect(focusStyle().outlineOffset).toBeLessThan(0);
  expect(focusStyle().boxShadow).toContain('#101216');
});

test('only authored group overlays need group interaction updates', () => {
  const base = { style: {}, focus: { opacity: '1' }, hover: { opacity: '0.9' } };
  expect(hasGroupLook({ base, states: [] })).toBe(false);
  expect(hasGroupLook({ base: { ...base, groupHover: { opacity: '0.9' } }, states: [] })).toBe(true);
  expect(hasGroupLook({
    base,
    states: [{ when: [], layer: { style: {}, groupFocus: { opacity: '1' } } }],
  })).toBe(true);
});

test('native group paint admits a complete visual look and leaves layout or text looks to the renderer', () => {
  const base = { style: {}, groupFocus: { scale: '1.045', translate: '0px -6px', 'box-shadow': '0px 0px 0px 3px #fff' } };
  expect(supportsGroupFocusPaint({ base, states: [] })).toBe(true);
  expect(supportsGroupFocusPaint({ base: { style: {} }, states: [] })).toBe(false);
  for (const [property, value] of [['width', '24px'], ['color', '#fff']]) {
    const groupFocus = { [property]: value };
    expect(supportsGroupFocusPaint({ base, states: [{ when: [], layer: { style: {}, groupFocus } }] })).toBe(false);
  }
});

test('the inset ring uses two nested borders without changing the control layout', () => {
  const [light, dark] = insetFocusBorders({ borderRadius: 12, borderTopRightRadius: 4 });
  expect(light).toMatchObject({ position: 'absolute', top: 0, borderTopLeftRadius: 12, borderTopRightRadius: 4, borderWidth: 3, borderColor: '#ffffff' });
  expect(dark).toMatchObject({ position: 'absolute', top: 3, borderTopLeftRadius: 9, borderTopRightRadius: 1, borderWidth: 2, borderColor: '#101216' });
  expect(insetFocusBorders({ borderBottomLeftRadius: 1 })[1].borderBottomLeftRadius).toBe(0);
});
