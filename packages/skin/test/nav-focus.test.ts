import { expect, test } from 'bun:test';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import { resolveDocument, type RNode } from '../src/resolve';

function* descendants(node: RNode): Generator<RNode> {
  yield node;
  if (node.kind === 'box') {
    for (const child of node.children) yield* descendants(child);
  } else if (node.kind === 'repeat') {
    yield* descendants(node.item);
  }
}

test('Cinematic destinations keep their marker mounted and hide it during keyboard or remote focus', () => {
  const shell = resolveDocument(cinematicDoc, 1440).shell!;
  const nodes = [...descendants(shell)];
  for (const id of ['nav-Home', 'nav-more']) {
    const tab = nodes.find(node => node.testId === id);
    expect(tab?.kind).toBe('box');
    if (tab?.kind !== 'box') throw new Error(`Missing navigation item ${id}`);
    expect(tab.group).toBe(true);
    expect(tab.base.focus?.['background-color']).toBeDefined();
    expect(tab.base.focus?.['box-shadow']).toBeUndefined();
    expect(tab.base.focus?.outline).toBe('none');
    expect(tab.base.focus?.['background-color']).not.toEqual(tab.base.hover?.['background-color']);

    const marker = tab.children.find(child => child.base.groupFocus?.opacity === '0');
    expect(marker?.when).toEqual(tab.a11y?.current);
    expect(marker?.base.style.opacity).toBeUndefined();
  }
});

test('filled navigation controls use the skin focus token independently of hover', () => {
  const focusFill = '#805d51';
  const controlHover = '#282c32';
  const skin = { ...cinematicDoc, ui: { ...cinematicDoc.ui, focusFill, controlHover } };
  const nodes = [...descendants(resolveDocument(skin, 1440).shell!)];
  const search = nodes.find(node => node.testId === 'header-search-disc');
  const profile = nodes.find(node => node.testId === 'profile-menu');
  const compact = nodes.find(node => node.testId === 'mobile-navigation');

  expect(search?.base.groupFocus?.['background-color']).toBe(focusFill);
  expect(profile?.base.focus?.['background-color']).toBe(focusFill);
  expect(nodes.some(node => node.base.groupFocus?.['background-color'] === focusFill &&
    node.base.groupHover?.['background-color'] === controlHover)).toBe(true);
  expect(compact?.kind === 'box' && compact.children[0]?.base.groupFocus?.['background-color']).toBe(focusFill);
});

test('TV Search paints focus on an avatar-sized disc inside the header hit target', () => {
  const nodes = [...descendants(resolveDocument(cinematicDoc, 1440).shell!)];
  const target = nodes.find(node => node.kind === 'box' && node.press?.action === 'search');
  const disc = nodes.find(node => node.testId === 'header-search-disc');
  const avatar = nodes.find(node => node.testId === 'header-profile-avatar');
  const tv = disc?.states[0]?.layer.style;

  expect(target?.base.style).toMatchObject({ width: '44px', outline: 'none' });
  expect(target?.base.style['background-color']).toBeUndefined();
  expect(tv).toMatchObject({ width: '32px', height: '32px' });
  expect([tv?.width, tv?.height]).toEqual([avatar?.base.style.width, avatar?.base.style.height]);
  expect(disc?.base.groupFocus?.border).toBeDefined();
  expect(disc?.base.groupFocus?.scale).toBeUndefined();
  expect(disc?.base.groupFocus?.width).toBeUndefined();
  expect(disc?.base.groupFocus?.height).toBeUndefined();
});
