import { expect, test } from 'bun:test';
import { boxPointerPolicy, pointerPolicy, pressPointerEvents, type PointerMode } from '../src/pointer-policy';
import lateNightDoc from '@vela/protocol/fixtures/skins/latenight/document';
import { resolveDocument, type RNode } from '../src/resolve';

test('a disabled CSS container permits explicitly enabled descendants', () => {
  const parent = pointerPolicy('none', 'auto');
  expect(parent.box).toBe('box-none');
  expect(pointerPolicy(undefined, parent.content).content).toBe('none');
  expect(pointerPolicy('auto', parent.content).content).toBe('auto');
  expect(pointerPolicy(undefined, 'auto').box).toBe('auto');
  expect(pointerPolicy('box-none', 'none').content).toBe('auto');
});

test('Late Night profile is interactive while its decorative glass stays transparent', () => {
  const shell = resolveDocument(lateNightDoc, 1280).shell!;
  let profile: PointerMode | undefined;
  let decorative = 0;
  function visit(node: RNode, inherited: PointerMode) {
    const policy = pointerPolicy(node.base.style['pointer-events'], inherited);
    if (node.testId === 'profile-menu') profile = policy.content;
    if (node.base.style['pointer-events'] === 'none') {
      expect(policy.box).toBe('box-none');
      decorative++;
    }
    if (node.kind === 'box') node.children.forEach(child => visit(child, policy.content));
  }
  visit(shell, 'auto');
  expect(profile).toBe('auto');
  expect(decorative).toBeGreaterThan(2);
});

test('plain and interactive box frames preserve CSS inheritance on web and carry native policy', () => {
  expect(boxPointerPolicy('none', 'auto', true)).toEqual({ style: {}, content: 'none' });
  expect(boxPointerPolicy(undefined, 'none', true)).toEqual({ style: {}, content: 'none' });
  expect(boxPointerPolicy('auto', 'none', true)).toEqual({ style: {}, content: 'auto' });
  expect(boxPointerPolicy('none', 'auto', false)).toEqual({ style: { pointerEvents: 'box-none' }, content: 'none' });
  expect(boxPointerPolicy('auto', 'none', false)).toEqual({ style: { pointerEvents: 'auto' }, content: 'auto' });
});

test('TV focus regions and buttons stay interactive under a pointer-disabled box', () => {
  const region = boxPointerPolicy('none', 'auto', false, true);
  expect(region).toEqual({ style: { pointerEvents: 'auto' }, content: 'none' });
  expect(boxPointerPolicy(undefined, region.content, false, true)).toEqual(region);
  expect(boxPointerPolicy(undefined, region.content, false).style.pointerEvents).toBe('box-none');
  expect(pressPointerEvents(region.content, false, true)).toBe('auto');
  expect(pressPointerEvents(region.content, false, false)).toBe('none');
  expect(pressPointerEvents(region.content, true, false)).toBeUndefined();
});

test('a decorative box excludes its paint children from native hit testing', () => {
  const text: RNode = { kind: 'text', text: 'Channel', base: { style: {} }, states: [], when: [], group: false, order: 0 };
  const overlay: Extract<RNode, { kind: 'box' }> = {
    kind: 'box', base: { style: { 'pointer-events': 'none' } }, states: [], when: [],
    children: [text], group: false, controlStates: false, order: 0,
  };
  expect(boxPointerPolicy('none', 'auto', false, false, overlay)).toEqual({ style: { pointerEvents: 'none' }, content: 'none' });
  expect(boxPointerPolicy('none', 'auto', true, false, overlay)).toEqual({ style: {}, content: 'none' });
  expect(boxPointerPolicy('none', 'auto', false, true, overlay).style.pointerEvents).toBe('auto');
});

test('pointer-disabled boxes leave a path to a nested opt-in or a route slot', () => {
  const button: Extract<RNode, { kind: 'box' }> = {
    kind: 'box', base: { style: {} }, states: [{ when: [], layer: { style: { 'pointer-events': 'auto' } } }],
    when: [], children: [], group: false, controlStates: false, order: 0,
  };
  const slots: RNode = { kind: 'slot', slot: 'children', base: { style: {} }, states: [], when: [], group: false, order: 0 };
  for (const child of [button, slots]) {
    const nested = { ...button, states: [], children: [child] };
    const overlay = { ...nested, children: [nested] };
    expect(boxPointerPolicy('none', 'auto', false, false, overlay).style.pointerEvents).toBe('box-none');
  }
});
