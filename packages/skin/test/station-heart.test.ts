// Every built-in skin's card carries both station hearts: the browser's pressable widget and the
// plain saved-state mark that native collection cards and TV draw without adding a focus target.
import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDocument } from '../src/resolve';
import type { Node, SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const documents: [string, SkinDocument][] = [['cinematic', cinematicDoc]];
for (const folder of readdirSync(fixtures).sort()) {
  if (existsSync(join(fixtures, folder, 'document.ts'))) documents.push([folder, (await import(join(fixtures, folder, 'document.ts'))).default as SkinDocument]);
}

const CARD_SOURCES = new Set(['row.items', 'library.items', 'collection.items', 'search.titles', 'search.sectionResults']);
const whens = (node: Node) => [...(node.when ?? []), ...(node.states ?? []).flatMap(state => state.when)];
const hasCondition = (node: Node, test: string) => whens(node).some(condition => condition.test === test && !condition.not && (condition.is ?? 'set') === 'set');

function hasWidget(node: Node | undefined, seen: Set<string>, doc: SkinDocument): boolean {
  if (!node) return false;
  if (node.type === 'widget' && node.widget === 'cardFavorite' && hasCondition(node, 'card.station')) return true;
  if (node.type === 'use') return !seen.has(node.template) && hasWidget(doc.templates?.[node.template], new Set([...seen, node.template]), doc);
  if (node.type === 'repeat') return false;
  return node.type === 'box' && !!node.children?.some(child => hasWidget(child, seen, doc));
}

function hasMark(node: Node | undefined, seen: Set<string>, doc: SkinDocument): boolean {
  if (!node) return false;
  if (node.type === 'box' && hasCondition(node, 'card.favorite') && hasCondition(node, 'card.station') && hasCondition(node, 'env.stationHeartMark')) return true;
  if (node.type === 'use') return !seen.has(node.template) && hasMark(doc.templates?.[node.template], new Set([...seen, node.template]), doc);
  if (node.type === 'repeat') return false;
  return node.type === 'box' && !!node.children?.some(child => hasMark(child, seen, doc));
}

function cards(doc: SkinDocument): { where: string; widget: boolean; mark: boolean }[] {
  const found: { where: string; widget: boolean; mark: boolean }[] = [];
  const walk = (node: Node | undefined, where: string, seen: Set<string>) => {
    if (!node) return;
    if (node.type === 'use') {
      if (!seen.has(node.template)) walk(doc.templates?.[node.template], `${where}>${node.template}`, new Set([...seen, node.template]));
      return;
    }
    if (node.type === 'repeat') {
      if (CARD_SOURCES.has(node.over)) found.push({ where: `${where} over ${node.over}`, widget: hasWidget(node.item, new Set(), doc), mark: hasMark(node.item, new Set(), doc) });
      else walk(node.item, `${where}>${node.over}`, seen);
      return;
    }
    if (node.type === 'box') for (const child of node.children ?? []) walk(child, where, seen);
  };
  walk(doc.slots?.home ?? doc.routes?.home, 'home', new Set());
  for (const [route, tree] of Object.entries(doc.routes ?? {})) if (route !== 'home') walk(tree as Node | undefined, route, new Set());
  if (doc.slots?.shell) walk(doc.slots.shell, 'shell', new Set());
  return found;
}

test('every built-in skin card has the browser heart and the native/TV saved-state mark', () => {
  for (const [name, own] of documents) {
    const all = cards(resolveDocument(own, 1920, 'en').document);
    expect({ skin: name, cards: all.length }).toMatchObject({ cards: expect.any(Number) });
    expect({ skin: name, missing: all.filter(card => !card.widget || !card.mark).map(card => card.where) })
      .toEqual({ skin: name, missing: [] });
  }
});
