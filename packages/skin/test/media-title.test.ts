// A music, book or audiobook title opens in the document's own title page: the media page takes
// the frame's scroll region, the frame and its close control stay (resolve/media-title.ts).
import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDocument, type RNode } from '../src/resolve';
import { inlineMediaTitleCloseTargets, mediaTitleTree, pluginPageTree, TITLE_SCROLL_ID, withInlineMediaTitleActions } from '../src/resolve/media-title';
import { cinematicDoc } from '../../protocol/fixtures/skins/cinematic';
import type { Node, SkinDocument } from '../../protocol/skin';

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const documents: [string, SkinDocument][] = [['cinematic', cinematicDoc]];
for (const folder of readdirSync(fixtures, { withFileTypes: true }).filter(e => e.isDirectory() && existsSync(join(fixtures, e.name, 'document.ts'))).map(e => e.name).sort())
  documents.push([folder, (await import(join(fixtures, folder, 'document.ts'))).default as SkinDocument]);

function find(node: RNode, test: (node: RNode) => boolean): RNode[] {
  const own = test(node) ? [node] : [];
  if (node.kind === 'box') return [...own, ...node.children.flatMap(child => find(child, test))];
  if (node.kind === 'repeat') return [...own, ...find(node.item, test)];
  return own;
}
const testId = (node: RNode) => typeof node.testId === 'string' ? node.testId : '';

test('the scroll region holds the media page and keeps a close control, nothing of the film page', () => {
  const close: Node = { type: 'box', press: { action: 'back' }, testId: 'detail-close' };
  const title: Node = { type: 'box', testId: 'detail-route', children: [
    { type: 'box', testId: 'detail-frame', motion: 'velaOpen', children: [
      { type: 'box', id: TITLE_SCROLL_ID, children: [
        { type: 'text', text: '{detail.name}' },
        { type: 'box', children: [{ type: 'widget', widget: 'titleActions' }] },
        { type: 'box', when: [{ test: 'env.load', is: 'eq', value: 'failed' }], children: [close] },
        { type: 'box', when: [{ test: 'env.small' }], children: [close] },
      ] },
    ] },
  ] };
  const tree = mediaTitleTree(title) as Extract<Node, { type: 'box' }>;
  const frame = tree.children![0] as Extract<Node, { type: 'box' }>;
  expect(frame.motion).toBe('velaOpen');
  const region = frame.children![0] as Extract<Node, { type: 'box' }>;
  expect(region.children!.map(child => child.type === 'widget' ? child.widget : 'box')).toEqual(['mediaPage', 'box']);
  expect(JSON.stringify(region.children![1])).toContain('detail-close');
  // The document's own tree is left as it was.
  expect((title.children![0] as Extract<Node, { type: 'box' }>).children![0]).not.toBe(region);
});

test('a title page without a scroll region gives no media tree', () => {
  expect(mediaTitleTree({ type: 'box', children: [{ type: 'text', text: 'x' }] })).toBeUndefined();
  expect(mediaTitleTree(undefined)).toBeUndefined();
});

test('every built-in document opens media titles in its own title page, with its close control', () => {
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const resolved = resolveDocument(doc, width);
    const media = resolved.mediaTitle;
    expect(media, `${name} @${width}`).toBeDefined();
    expect(find(media!, node => node.kind === 'widget' && node.widget === 'mediaPage').length, name).toBe(1);
    expect(find(media!, node => ['detail-close', 'detail-back'].includes(testId(node))).length, name).toBeGreaterThan(0);
    // The frame's motion and testIds are the title page's own.
    const frames = (tree: RNode) => find(tree, node => testId(node) === 'detail-frame').map(node => node.motion?.keyframes ?? '');
    expect(frames(media!), name).toEqual(frames(resolved.routes.title!));
    expect(find(media!, node => node.kind === 'widget' && node.widget === 'titleActions').length, name).toBe(0);
  }
});

test('the inline media slot preserves modal framing and close controls for the active skin', () => {
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const { mediaTitle, mediaTitleSlot } = resolveDocument(doc, width);
    expect(mediaTitleSlot, name).toBeDefined();
    const slotCount = (tree: RNode) => find(tree, node => node.kind === 'slot' && node.slot === 'children').length;
    expect(slotCount(mediaTitleSlot!), name).toBe(slotCount(mediaTitle!) + 1);
    expect(find(mediaTitleSlot!, node => node.kind === 'widget' && node.widget === 'mediaPage')).toEqual([]);
    const closeControls = (tree: RNode) => find(tree, node => ['detail-close', 'detail-back'].includes(testId(node)));
    expect(closeControls(mediaTitleSlot!).map(testId)).toEqual(closeControls(mediaTitle!).map(testId));
    expect(inlineMediaTitleCloseTargets(mediaTitleSlot!).length, name).toBeGreaterThan(0);
  }
});


test('Gallery actions share the close row without changing other media frames', () => {
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const frame = resolveDocument(doc, width).mediaTitleSlot!;
    const augmented = withInlineMediaTitleActions(frame);
    const actionRows = find(augmented, node => node.kind === 'box'
      && node.children.some(child => child.kind === 'slot' && child.slot === 'mediaTitleActions'));
    expect(actionRows.length, name).toBeGreaterThan(0);
    for (const row of actionRows) {
      expect(row.base.style['flex-direction'], name).toBe('row');
      expect(row.base.style['pointer-events'], name).toBe('auto');
      expect(row.kind === 'box' && row.children.some(child => ['detail-close', 'detail-back'].includes(testId(child))), name).toBe(true);
    }
    expect(inlineMediaTitleCloseTargets(augmented), name).toEqual(inlineMediaTitleCloseTargets(frame));
    expect(find(frame, node => node.kind === 'slot' && node.slot === 'mediaTitleActions'), name).toEqual([]);
  }
});

test('plugin pages inherit the active detail geometry and close controls and own their scrolling', () => {
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const resolved = resolveDocument(doc, width);
    const plugin = resolved.pluginPage;
    const title = resolved.routes.title!;
    for (const id of ['detail-route', 'detail-frame', 'detail-close', 'detail-back']) {
      const layers = (tree: RNode) => find(tree, node => testId(node) === id)
        .map(({ base, states, motion, when }) => ({ base, states, motion, when }));
      expect(layers(plugin), name).toEqual(layers(title));
    }
    const outlets = find(plugin, node => node.kind === 'slot' && node.slot === 'children');
    expect(outlets, name).toHaveLength(1);
    expect(outlets[0].base.style.flex, name).toBe('1');
    expect(find(plugin, node => node.kind === 'widget' && node.widget === 'titleActions'), name).toEqual([]);
  }
});

test('a title frame without a close control gives the plugin page the same bare frame', () => {
  const title: Node = { type: 'box', testId: 'detail-route', children: [
    { type: 'box', testId: 'detail-frame', children: [{ type: 'text', text: 'Title contents' }] },
  ] };
  const page = pluginPageTree(title);
  expect(page?.type === 'box' && page.children?.[0]).toMatchObject({
    testId: 'detail-frame', children: [{ type: 'slot', slot: 'children' }],
  });
  expect(JSON.stringify(page)).not.toContain('detail-close');
});
