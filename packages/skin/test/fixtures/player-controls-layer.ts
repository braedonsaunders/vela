import { expect, mock, test } from 'bun:test';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
mock.module('react-native', () => ({ View: 'View' }));
const { PlayerControlsLayer } = await import('../../src/widgets/player/controls-layer');

test('native wake preserves one layout containing both the backdrop and the controls', () => {
  const gradient = createElement('gradient');
  const transport = createElement('transport');
  const Layer = () => null;
  for (const shown of [true, false, true]) {
    const layer = PlayerControlsLayer({
      Layer, shown, armed: true, still: true, diagnostics: false, backdrop: gradient, children: transport,
    });
    expect(layer.type).toBe(Layer);
    expect(layer.props.shown).toBe(shown);
    const nativeChildren = Children.toArray(layer.props.children);
    expect(nativeChildren).toHaveLength(1);
    const content = nativeChildren[0];
    if (!isValidElement<{ collapsable: boolean; children: ReactNode }>(content)) throw new Error('Missing layout view');
    expect(content.props.collapsable).toBe(false);
    expect(Children.toArray(content.props.children).map(child => isValidElement(child) && child.type)).toEqual(['gradient', 'transport']);
  }
});
