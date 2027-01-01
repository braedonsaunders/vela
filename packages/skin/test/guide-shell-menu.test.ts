import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement, useContext, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import type { RNode } from '../src/resolve';
import { ShellPageOnly, shellPagePath, shellPageShows } from '../src/shell-page';
import { useSidewaysGuideMenu } from '../src/widgets/guide/shell-menu';
import { COMPACT_PHONE_GUIDE_RULER, landscapeGuideRow, TOUCH_GUIDE_TOOLBAR } from '../src/widgets/guide/phone-layout';

mock.module('react-native', () => ({ Platform: { OS: 'web', isTV: false } }));
const { resolveDocument } = await import('../src/resolve');

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const documents = [cinematicDoc];
for (const entry of readdirSync(fixtures, { withFileTypes: true })) {
  const path = join(fixtures, entry.name, 'document.ts');
  if (entry.isDirectory() && existsSync(path)) documents.push((await import(path)).default as SkinDocument);
}

const sideways = { width: 844, height: 390, phoneLayout: true, landscapePhone: true };
const upright = { ...sideways, width: 390, height: 844, landscapePhone: false };

test('all fourteen looks draw just the page path and keep at least five full channel rows', () => {
  expect(documents).toHaveLength(14);
  const table = [];
  for (const skin of documents) {
    const counts = [];
    for (const [width, height] of [[844, 390], [812, 375]]) {
      // Subtract the sides before resolving the document, as the section host does.
      const shell = resolveDocument(skin, width - 94, 'en', undefined, { lazy: true, platform: 'web' }).shell!;
      const path = shellPagePath(shell);
      let node = shell;
      let wrappers = 0;
      while (node.kind === 'box') {
        const pageBranch = node.children.filter(child => shellPageShows(path, child));
        expect(pageBranch).toHaveLength(1);
        node = pageBranch[0]!;
        wrappers++;
      }
      expect(node.kind === 'slot' && node.slot).toBe('children');
      expect(path.size).toBe(wrappers + 1);
      const fullRows = (safeTop: number, safeBottom: number) =>
        Math.floor((height - safeTop - safeBottom - TOUCH_GUIDE_TOOLBAR - COMPACT_PHONE_GUIDE_RULER - 1) / landscapeGuideRow(1));
      expect(fullRows(0, 21)).toBe(6);
      expect(fullRows(24, 24)).toBeGreaterThanOrEqual(5);
      counts.push(fullRows(0, 21));
    }
    table.push(`${skin.name}: ${counts.join(' / ')}`);
  }
  if (process.env.VELA_GUIDE_LAYOUT_TABLE) console.log(table.join('\n'));
});

test('toggling the shell and rotating keep one mounted page, and leaving or turning upright resets the menu', async () => {
  // React DOM only needs a container for this tree because the probes render no host elements.
  const document = { addEventListener() {}, documentElement: { namespaceURI: 'http://www.w3.org/1999/xhtml' } };
  const window = { document, HTMLIFrameElement: class {} };
  const container = { nodeType: 1, tagName: 'DIV', namespaceURI: document.documentElement.namespaceURI,
    ownerDocument: { ...document, defaultView: window }, addEventListener() {} };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  const root = createRoot(container as unknown as Element);
  const shell = resolveDocument(cinematicDoc, sideways.width, 'en', undefined, { lazy: true }).shell!;
  const portraitShell = resolveDocument(cinematicDoc, upright.width, 'en', undefined, { lazy: true }).shell!;
  const path = shellPagePath(shell);
  let mounts = 0, unmounts = 0;
  let menu!: ReturnType<typeof useSidewaysGuideMenu>;
  function Page() {
    useEffect(() => { mounts++; return () => { unmounts++; }; }, []);
    return null;
  }
  function Node({ node }: { node: RNode }): ReactNode {
    if (!shellPageShows(useContext(ShellPageOnly), node)) return null;
    if (node.kind === 'box') return node.children.map((child, index) => createElement(Node, { key: index, node: child }));
    if (node.kind === 'slot' && node.slot === 'children') return createElement(Page);
    return null;
  }
  function Section({ live, env }: { live: boolean; env: typeof sideways }) {
    menu = useSidewaysGuideMenu(live, env, env);
    return createElement(ShellPageOnly.Provider, { value: menu.pageOnly ? path : null }, createElement(Node, { node: env.landscapePhone ? shell : portraitShell }));
  }
  const show = (live: boolean, env = sideways) => act(() => root.render(createElement(Section, { live, env })));
  try {
    await show(true);
    expect(menu.pageOnly).toBe(true);
    await act(menu.toggle);
    expect(menu.open).toBe(true);
    await act(menu.dismiss);
    expect(menu.pageOnly).toBe(true);
    await act(menu.toggle);
    await show(true, upright);
    expect(menu.available).toBe(false);
    expect(menu.pageOnly).toBe(false);
    await show(true);
    expect(menu.pageOnly).toBe(true);
    await act(menu.toggle);
    await show(false);
    expect(menu.pageOnly).toBe(false);
    await show(true);
    expect(menu.pageOnly).toBe(true);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
  } finally {
    await act(() => root.unmount());
    for (const [key, previous] of [['window', previousWindow], ['IS_REACT_ACT_ENVIRONMENT', previousAct]] as const) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
