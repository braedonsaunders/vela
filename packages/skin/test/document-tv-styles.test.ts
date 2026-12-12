import { afterEach, expect, test } from 'bun:test';
import type { Node, SkinDocument } from '@vela/protocol/skin';
import mochi from '@vela/protocol/fixtures/skins/mochi/document';
import { resolveDocument } from '../src/resolve';
import { resolvesTvStyles, setTvHostFacts } from '../src/tv-focus';

// A library route with a `tv` style, resolved as the app resolves documents (vela.tsx).
const library = mochi.routes!.library as Node & { tv?: Record<string, string> };
const doc = { ...mochi, routes: { ...mochi.routes, library: { ...library, tv: { opacity: '0.5' } } } } as SkinDocument;
const opacity = () => (resolveDocument(doc, 1920, 'en', undefined, { tv: resolvesTvStyles() }).routes.library as { base: { style: { opacity?: unknown } } }).base.style.opacity;

afterEach(() => setTvHostFacts({ tvFocus: 'none', tvKeyboard: false }));

test('a ten-foot web host resolves a document\'s tv styles', () => {
  setTvHostFacts({ tvFocus: 'none', tvFormFactor: true, tvKeyboard: false });
  expect(opacity()).toBe('0.5');
});

test('a native TV build resolves them too', () => {
  setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
  expect(opacity()).toBe('0.5');
});

test('an ordinary desktop browser does not, even at 1920 wide', () => {
  setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  expect(opacity()).toBeUndefined();
});
