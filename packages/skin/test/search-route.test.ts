import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import type { SkinDocument } from '@vela/protocol/skin';
import { holds, resolveDocument, type RNode } from '../src/resolve';
import { searchView } from '../src/widgets/search/view';
import { initialSearch } from '../../core/src/store/search';
import type { Card } from '../../core/src/models';
import type { Ctx, Env } from '../src/vocabulary';
import { velaBase } from '../src/resolve/base';
import { withBase } from '../src/resolve/inherit';
import { search } from '../src/resolve/vela-base/search';

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const documents: [string, SkinDocument][] = [['cinematic', cinematicDoc]];
for (const folder of readdirSync(fixtures, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(fixtures, entry.name, 'document.ts')))
  .map(entry => entry.name).sort()) {
  documents.push([folder, (await import(join(fixtures, folder, 'document.ts'))).default as SkinDocument]);
}

const c = { index: 0 } as Ctx;
const env = (query: string, all: boolean): Env => ({
  query,
  search: searchView({
    ...initialSearch,
    query,
    filtering: true,
    searchKinds: ['movie', 'show'],
    fast: { ...initialSearch.fast, status: 'ready', items: [{ id: 'match', name: 'Match' } as Card] },
    ...(all ? { sections: [] } : {}),
  }, true),
}) as Env;

const presses = (node: RNode): string[] => {
  if (node.kind === 'repeat') return presses(node.item);
  if (node.kind === 'widget') return node.params?.action ? [node.params.action] : [];
  if (node.kind !== 'box') return [];
  return [...(node.press ? [node.press.action] : []), ...node.children.flatMap(presses)];
};

const tvSearch = (skin: SkinDocument) => {
  const route = resolveDocument(skin, 1920, 'en', undefined, { tv: true, platform: 'tv', lazy: true }).routes.search;
  if (route?.kind !== 'box') throw new Error('Search needs a results scroller');
  return route;
};

const filterActions = ['searchKind', 'searchLibrary', 'searchSort', 'searchDirection', 'searchScope'];

test.each(documents)('%s: the resolved search route contains results without separate filter rows', (_, skin) => {
  const route = tvSearch(skin);
  for (const all of [false, true]) {
    const shown = route.children.filter(node => holds(node.when, c, env('James Bond', all)));
    expect(shown).toHaveLength(1);
    const actions = shown.flatMap(presses);
    expect(actions).toContain(all ? 'openSearchResult' : 'select');
    expect(actions.filter(action => filterActions.includes(action))).toEqual([]);
  }
});

test.each(documents)('%s: the TV search route shows nothing until the text is non-blank', (_, skin) => {
  const route = tvSearch(skin);
  for (const all of [false, true]) {
    for (const query of ['', ' \t ']) {
      expect(route.children.some(band => holds(band.when, c, env(query, all)))).toBe(false);
    }
  }
});

test('an authored search results heading survives inheritance while the base one is off the layout', () => {
  const heading = { type: 'text', text: 'Matches', role: 'heading' } as const;
  const custom = { ...cinematicDoc, routes: { ...cinematicDoc.routes, search: heading } };
  const route = withBase(custom, velaBase).routes?.search;
  const currentServer = route?.type === 'box' ? route.children?.at(-1) : undefined;
  expect(currentServer?.type === 'box' && currentServer.children?.[0]).toEqual(heading);
  const baseHeading = search.type === 'box' && search.children?.find(node => node.type === 'text' && node.role === 'heading');
  expect(baseHeading).toMatchObject({
    text: '{t:ui.resultsForQuery|query=env.query}', role: 'heading', style: { position: 'absolute', color: 'transparent' },
  });
});
