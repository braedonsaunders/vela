// Every built-in skin document (packages/protocol/fixtures/skins) resolves at a phone, desktop
// and TV width within its budgets, draws the same on every platform, names only icons the
// renderer can draw, and stays within this client's renderer version: the checks
// `bun tools/skin.ts check` reports, as assertions.
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fill, holds, RENDERER_VERSION, prepareDocument, resolveDocument, type ResolvedDocument, type RNode } from '../src/resolve';
import { portabilityReport } from '../src/resolve/portability';
import { SYMBOLS } from '../src/icons';
import { isStillPaint } from '../src/still-paint';
import { pointerPolicy, type PointerMode } from '../src/pointer-policy';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import type { Node, SkinDocument } from '@vela/protocol/skin';
import { floatsAcrossTop, createHeaderPaint, hasHomeHero, headerFill, headerSharesHero, headerTopClearance, heroBehindHeader, heroHeaderMode, sameShellGeometry, shellHeader } from '../src/shell-header';
import { perfReport } from '../../../tools/skin-budget';
import { items } from '../src/screen/items';
import type { Ctx, Env } from '../src/vocabulary';

const fixtures = join(import.meta.dir, '../../protocol/fixtures/skins');
const folders = readdirSync(fixtures, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(fixtures, entry.name, 'document.ts')))
  .map(entry => entry.name)
  .sort();
const documents: [string, SkinDocument][] = [['cinematic', cinematicDoc]];
for (const folder of folders) documents.push([folder, (await import(join(fixtures, folder, 'document.ts'))).default as SkinDocument]);

const WIDTHS = [390, 800, 1440, 1920];

function symbols(resolved: ResolvedDocument): string[] {
  const found = new Set<string>();
  const walk = (node: RNode) => {
    if (node.kind === 'icon' && node.symbol && !node.paths) found.add(node.symbol);
    if (node.kind === 'box') node.children.forEach(walk);
    if (node.kind === 'repeat') walk(node.item);
  };
  if (resolved.shell) walk(resolved.shell);
  for (const tree of Object.values(resolved.routes)) if (tree) walk(tree);
  return [...found];
}

test('the built-in documents are found', () => {
  expect(folders.length).toBeGreaterThanOrEqual(8);
  const ids = documents.map(([, doc]) => doc.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test('title routes get one loading branch and keep an authored replacement', () => {
  const load = { test: 'env.load', is: 'eq', value: 'loading' } as const;
  const legacy = (children: Node[]): SkinDocument => ({ ...cinematicDoc, routes: { ...cinematicDoc.routes, title: { type: 'box', children } } });
  const find = (node: RNode, ready: boolean): RNode[] => {
    const ctx = { index: 0 };
    const env = { route: 'title', load: ready ? 'ready' : 'loading' } as Env;
    if (!holds(node.when, ctx, env)) return [];
    if (node.testId === 'title-loading-skeleton' || node.testId === 'custom-title-loading') return [node];
    return node.kind === 'box' ? node.children.flatMap(child => find(child, ready)) : [];
  };
  const fallback = resolveDocument(legacy([]), 1280).routes.title!;
  const custom = resolveDocument(legacy([{ type: 'box', when: [load], testId: 'custom-title-loading' }]), 1280).routes.title!;
  expect(find(fallback, false).map(node => node.testId)).toEqual(['title-loading-skeleton']);
  expect(find(custom, false).map(node => node.testId)).toEqual(['custom-title-loading']);
  expect(find(fallback, true)).toEqual([]);
});

test('a season heading from its poster is visible while detail loads', () => {
  const tree = resolveDocument(cinematicDoc, 1280).routes.title!;
  const ctx = { index: 0 };
  const headings = (node: RNode, env: Env): string[] => {
    if (!holds(node.when, ctx, env)) return [];
    if (node.kind === 'text' && node.testId === 'title-opening-heading') return [fill(node.text, ctx, env)];
    return node.kind === 'box' ? node.children.flatMap(child => headings(child, env)) : [];
  };
  const env = { route: 'title', load: 'loading' } as Env;
  expect(headings(tree, env)).toEqual([]);
  expect(headings(tree, { ...env, openingTitle: 'Season 2' })).toEqual(['Season 2']);
  expect(headings(tree, { ...env, openingTitle: 'Season 2', load: 'ready' })).toEqual([]);
});

test('every built-in person route reuses its title close and library card', () => {
  const walk = (node: RNode, predicate: (node: RNode) => boolean): boolean => predicate(node)
    || node.kind === 'box' && node.children.some(child => walk(child, predicate))
    || node.kind === 'repeat' && walk(node.item, predicate);
  for (const [, doc] of documents) {
    const resolved = resolveDocument(doc, 1920, 'en');
    const person = resolved.routes.person!;
    expect(person).toBeDefined();
    expect(walk(person, n => n.kind === 'box' && n.press?.action === 'back')).toBe(true);
    expect(walk(person, n => n.kind === 'repeat' && n.over === 'personPage.movies')).toBe(true);
    expect(walk(person, n => n.kind === 'box' && n.press?.action === 'select')).toBe(true);
  }
});

test('cast has a focus target only when its adapter can open the person', async () => {
  const { holds } = await import('../src/resolve');
  const findCast = (node: RNode): RNode | undefined => {
    if (node.kind === 'repeat' && node.over === 'detail.cast') return node.item;
    if (node.kind === 'repeat') return findCast(node.item);
    if (node.kind === 'box') for (const child of node.children) { const found = findCast(child); if (found) return found; }
    return undefined;
  };
  for (const [, doc] of documents) {
    const tile = findCast(resolveDocument(doc, 1920).routes.title!);
    expect(tile).toBeDefined();
    const count = (node: RNode, canOpen: boolean): number => {
      const context = { index: 0, person: { name: 'Mara', role: '', portrait: '', canOpen } };
      if (!holds(node.when, context, {} as never)) return 0;
      return (node.kind === 'box' && node.press?.action === 'person' ? 1 : 0)
        + (node.kind === 'box' ? node.children.reduce((sum, child) => sum + count(child, canOpen), 0) : 0);
    };
    expect(count(tile!, false)).toBe(0);
    expect(count(tile!, true)).toBe(1);
  }
});

test('Mochi has one navigation set across the compact breakpoint and selected states', async () => {
  const { fill, holds } = await import('../src/resolve');
  const { collection } = await import('../src/vocabulary');
  type Env = import('../src/vocabulary').Env;
  type Ctx = import('../src/vocabulary').Ctx;
  const doc = documents.find(([name]) => name === 'mochi')![1];
  const libraries = [{ id: 'movies', name: 'Movies', kind: 'movies', backdrop: '' }, { id: 'live', name: 'Live TV', kind: 'live', backdrop: '' }];
  for (const width of [390, 719, 720, 1280]) for (const section of ['home', 'live', 'movies']) {
    const env = { width, small: width < 640, section, viewer: 'Demo', canLive: true, still: true, flags: [],
      libraries, navigation: libraries,
    } as unknown as Env;
    const names: string[] = [];
    const walk = (node: RNode, ctx: Ctx) => {
      if (!holds(node.when, ctx, env)) return;
      const layer = node.states.find(state => holds(state.when, ctx, env))?.layer ?? node.base;
      if (fill(layer.style.display, ctx, env) === 'none') return;
      if (node.kind === 'box') {
        if (node.press && node.label) names.push(fill(node.label, ctx, env));
        node.children.forEach(child => walk(child, ctx));
      } else if (node.kind === 'repeat') collection(node.over, ctx, env, node.limit).forEach(item => walk(node.item, item));
    };
    walk(resolveDocument(doc, width, 'en').shell!, { index: 0 });
    for (const name of ['Home', 'Movies', 'Live TV']) expect(names.filter(item => item === name)).toHaveLength(1);
  }
});

describe.each(documents)('built-in skin %s', (_folder, doc) => {
  test('is a schema-1 document with a valid id and version', () => {
    expect(doc.schema).toBe(1);
    expect(doc.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
    expect(doc.version).toMatch(/^[0-9A-Za-z.+-]+$/);
    expect(doc.renderer).toBeLessThanOrEqual(RENDERER_VERSION);
  });

  test.each(WIDTHS)('resolves at %ipx within its budgets', width => {
    const resolved = resolveDocument(doc, width, 'en');
    expect(resolved.id).toBe(doc.id);
    expect(Object.keys(resolved.routes).length).toBeGreaterThan(0);
    const failures = perfReport(resolved).findings.filter(f => f.level === 'error');
    expect(failures).toEqual([]);
  });

  test('draws the same on every platform', () => {
    expect(portabilityReport(doc).filter(f => f.level === 'error')).toEqual([]);
  });

  test('names only icons the renderer can draw', () => {
    const missing = symbols(resolveDocument(doc, 1440, 'en')).filter(symbol => !SYMBOLS[symbol]);
    expect(missing).toEqual([]);
  });

  test('a copy that needs a newer renderer is refused on its version', () => {
    expect(() => resolveDocument({ ...doc, renderer: RENDERER_VERSION + 1,
      routes: { title: { type: 'use', template: 'unbuilt-future-part' } },
    }, 1440)).toThrow(`needs renderer ${RENDERER_VERSION + 1}`);
  });
});

describe('portability checker', () => {
  const page = (style: Record<string, string>, extra: Record<string, unknown> = {}) =>
    ({ schema: 1, id: 'probe', name: 'Probe', version: '1', renderer: 1, routes: { home: { type: 'box', children: [{ type: 'box', style, ...extra }] } } }) as unknown as SkinDocument;
  const errors = (doc: SkinDocument) => portabilityReport(doc).filter(f => f.level === 'error').map(f => f.row);

  test('refuses rows native cannot draw', () => {
    expect(errors(page({ 'position': 'fixed' }))).toEqual(['position']);
    expect(errors(page({ 'display': 'inline-block' }))).toEqual(['display']);
    expect(errors(page({ 'text-shadow': '0 1px red, 0 2px blue' }))).toEqual(['text-shadow']);
    expect(errors(page({ '-webkit-text-stroke': '1px red' }))).toEqual(['-webkit-text-stroke']);
    expect(errors(page({ 'grid-area': 'a' }))).toEqual(['grid-area']);
    expect(errors(page({ 'mask-image': 'url(a.png)' }))).toEqual(['mask-image']);
  });

  test('passes and approximates portable rows', () => {
    const report = portabilityReport(page({ 'display': 'grid', 'text-shadow': '0 1px rgba(0, 0, 0, 0.5)', 'filter': 'blur(2px)' }));
    expect(report.every(f => f.level === 'warning')).toBe(true);
    expect(report.map(f => f.row).sort()).toEqual(['display', 'filter']);
  });

  test('sticky pins only a direct child of a page root or a vertical scroll box', () => {
    expect(errors(page({ position: 'sticky' }))).toEqual([]);
    const nested = { schema: 1, id: 'probe', name: 'Probe', version: '1', renderer: 1, routes: { home: { type: 'box', children: [
      { type: 'box', children: [{ type: 'box', style: { position: 'sticky' } }] },
      { type: 'box', style: { 'overflow-y': 'auto' }, children: [{ type: 'box', style: { position: 'sticky' } }] },
    ] } } } as unknown as SkinDocument;
    expect(portabilityReport(nested).filter(f => f.level === 'error').map(f => f.at)).toEqual(['routes.home.children[0].children[0].style']);
  });

  test('checks state, hover and width-keyed styles', () => {
    const doc = page({}, { hover: { position: 'fixed' }, below: { 600: { display: 'table' } }, states: [{ style: { 'box-sizing': 'content-box' } }] });
    expect(errors(doc).sort()).toEqual(['box-sizing', 'display', 'position']);
  });
});

test('inherited library reserves header space only for overlay navigation', async () => {
  const { overlayHeaderOffset, withBase } = await import('../src/resolve/inherit');
  const { velaBase } = await import('../src/resolve/base');
  const broadcast = documents.find(([name]) => name === 'broadcast')![1];
  const lateNight = documents.find(([name]) => name === 'latenight')![1];
  const kids = documents.find(([name]) => name === 'kids')![1];
  const topPadding = (doc: SkinDocument) => {
    const route = withBase(doc, velaBase).routes!.library!;
    if (route.type !== 'box' || route.children?.[3]?.type !== 'box') throw new Error('missing toolbar');
    return [route.children[3].style?.['padding-top'], route.children[3].small?.['padding-top']];
  };
  expect(topPadding(broadcast)).toEqual(['0px', '0px']);
  // Overlay routes use the measured bar bottom. Declared sizes are the first-layout fallback.
  expect(topPadding(lateNight)).toEqual(['env(vela-page-header-bottom)', 'env(vela-page-header-bottom)']);
  expect(overlayHeaderOffset(kids.slots?.shell)).toEqual({ wide: '100px', small: '68px' });
  expect(topPadding(kids)).toEqual(['env(vela-page-header-bottom)', 'env(vela-page-header-bottom)']);
});

test('app-drawn section pages read where the shell navigation ends from the document', async () => {
  const { withBase } = await import('../src/resolve/inherit');
  const { velaBase } = await import('../src/resolve/base');
  const inset = (name: string) => withBase(documents.find(([n]) => n === name)![1], velaBase).traits?.headerInset;
  expect(inset('broadcast')).toEqual({ wide: '0px', small: '0px' });
  expect(inset('latenight')).toEqual({ wide: '78px', small: '94px' });
  expect(inset('kids')).toEqual({ wide: '100px', small: '68px' });
  // Lounge's floating bar has no height of its own: its bar row's.
  expect(inset('lounge')).toEqual({ wide: 'calc(clamp(84px, 7vw, 132px) + max(0px, env(safe-area-inset-top)))', small: '64px' });
});

test('an overlay bar without a height of its own is as tall as its in-flow rows', async () => {
  const { overlayHeaderOffset } = await import('../src/resolve/inherit');
  const button: Node = { type: 'box', style: { height: '36px' } };
  const shell = (nav: Partial<Extract<Node, { type: 'box' }>>, slot: Partial<Extract<Node, { type: 'slot' }>> = {}): Node => ({ type: 'box', children: [
    { type: 'box', role: 'navigation', ...nav, style: { position: 'absolute', top: '0px', ...nav.style } },
    { type: 'slot', slot: 'children', ...slot },
  ] });
  // A column adds its rows and gaps; a row takes its tallest item (a repeat stands for its item).
  expect(overlayHeaderOffset(shell({ style: { gap: '4px' }, children: [
    { type: 'box', style: { height: '58px' } },
    { type: 'box', style: { 'flex-direction': 'row', 'padding-bottom': '6px' }, children: [button, { type: 'repeat', over: 'nav.destinations', item: { type: 'box', style: { height: '40px' } } }] },
  ] }))).toEqual({ wide: '108px', small: '108px' });
  // Layers drawn absolutely and rows hidden at a width take no room; other units are left to calc().
  expect(overlayHeaderOffset(shell({ style: { 'padding-top': 'env(safe-area-inset-top)' }, children: [
    { type: 'box', style: { position: 'absolute', top: '0px', bottom: '0px' } },
    { type: 'box', style: { height: '7vw' }, small: { height: '58px' } },
    { type: 'box', style: { display: 'none' }, small: { display: 'flex', 'flex-direction': 'row' }, children: [button] },
  ] }))).toEqual({ wide: 'calc(7vw + env(safe-area-inset-top))', small: 'calc(94px + env(safe-area-inset-top))' });
  // A bar level with the route's top padding (a bezel) starts where the route does.
  expect(overlayHeaderOffset(shell({ style: { top: '12px' }, small: { top: '0px' }, children: [{ type: 'box', style: { height: '78px' } }] },
    { style: { 'padding-top': '12px' }, small: { 'padding-top': '0px' } }))).toEqual({ wide: '78px', small: '78px' });
  // What only layout knows (a line of text, a column of an unknown count) leaves the default.
  const fallback = { wide: 'calc(56px + env(safe-area-inset-top))', small: 'calc(56px + env(safe-area-inset-top))' };
  expect(overlayHeaderOffset(shell({ children: [{ type: 'text', text: 'Vela' }] }))).toEqual(fallback);
  expect(overlayHeaderOffset(shell({ children: [{ type: 'repeat', over: 'nav.destinations', item: button }] }))).toEqual(fallback);
  // A bar lower than the route's top is not the header.
  expect(overlayHeaderOffset(shell({ style: { top: '40px' }, children: [button] }))).toEqual(fallback);
});

test('live library tabs use the catalogue grid without an empty alternative-view spacer', async () => {
  const { holds, resolveDocument } = await import('../src/resolve');
  const { velaBase } = await import('../src/resolve/base');
  const route = resolveDocument(velaBase, 1440).routes.library!;
  const find = (node: RNode): RNode | undefined => node.id === 'vela-library-alternative' ? node
    : node.kind === 'box' ? node.children.map(find).find(Boolean)
    : node.kind === 'repeat' ? find(node.item) : undefined;
  const alternative = find(route);
  expect(alternative).toBeDefined();
  const env = { load: 'ready', library: { view: 'live' } } as unknown as import('../src/vocabulary').Env;
  expect(holds(alternative?.when, { index: 0 }, env)).toBe(false);
});

test('a custom library route inherits the shared view switch and alternative views', async () => {
  const { withBase } = await import('../src/resolve/inherit');
  const { velaBase } = await import('../src/resolve/base');
  const own = documents.find(([name]) => name === 'index')![1];
  const custom = { ...own, routes: { ...own.routes, library: { type: 'box' as const, children: [] } } };
  const route = withBase(custom, velaBase).routes!.library!;
  expect(route.type).toBe('box');
  if (route.type !== 'box') throw new Error('expected library frame');
  expect(route.children?.slice(0, 2)).toEqual([
    { type: 'use', template: 'velaLibraryViews' },
    { type: 'use', template: 'velaLibraryAlternative' },
  ]);
  expect(route.children?.[2]?.when).toEqual([{ test: 'library.view', is: 'eq', value: 'library' }]);
});

test('every detail header is field-driven for movies, episodes and plugin media, with or without logos', async () => {
  const { detailModel } = await import('../../core/src/discovery/models');
  const { fill, holds } = await import('../src/resolve');
  const { collection } = await import('../src/vocabulary');
  type Env = import('../src/vocabulary').Env;
  type Ctx = import('../src/vocabulary').Ctx;
  type Title = import('../../core/src/wire').Title;
  const headers = documents.flatMap(([, doc]) => [390, 1440].map(width => ({
    width, header: resolveDocument(doc, width, 'en').routes.title!,
  })));
  for (const kind of ['movie', 'episode', 'plugin-audiobook']) {
    for (const logo of [false, true]) {
      for (const context of [false, true]) {
        const name = `${kind} title`;
        const data: Title = { id: 'probe', kind: kind as Title['kind'], name, summary: '', genres: [],
          ...(context ? { showId: 'show', seasonId: 'season', showName: 'A series', seasonNumber: 2, episodeNumber: 3 } : {}),
          artwork: logo ? [{ id: 'logo', kind: 'logo', tag: '', sizes: [{ width: 500, height: 120, url: 'https://media.example/logo.svg' }] }] : [],
        };
        const model = detailModel({ title: data, extras: [], chapters: [], cast: [] });
        expect(model.title[0]?.name).toBe(name);
        expect(model.title[0]?.logo).toBe(logo ? 'https://media.example/logo.svg' : '');
        expect(model.title[0]?.episodeContext).toBe(context ? 'A series · Season 2, Episode 3' : '');
        for (const { width, header } of headers) {
          const env = { detail: model, load: 'ready', route: 'title', entry: 'probe', small: width < 640, tv: false, still: true, flags: [], season: '' } as unknown as Env;
          const headings: RNode[] = [], contexts: string[] = [];
          const walk = (n: RNode, c: Ctx) => {
            if (!holds(n.when, c, env)) return;
            if (n.role === 'heading' && n.level === 1 && ((n.kind === 'text' && fill(n.text, c, env) === name) || (n.kind === 'image' && fill(n.alt, c, env) === name))) headings.push(n);
            if (n.kind === 'box' && n.role === 'link' && n.press) contexts.push(fill(n.press.arg, c, env));
            if (n.kind === 'box') n.children.forEach(child => walk(child, c));
            if (n.kind === 'repeat') collection(n.over, c, env, n.limit).forEach(item => walk(n.item, item));
          };
          walk(header, { index: 0 });
          expect(headings.length).toBeGreaterThan(0);
          expect(contexts.length > 0).toBe(context);
          if (context) expect(contexts).toEqual(expect.arrayContaining(['show|', 'season|season||show', 'probe|']));
          for (const heading of headings) if (heading.kind === 'image') {
            const css = Object.fromEntries(Object.entries(heading.base.style).map(([k, v]) => [k, fill(v, { index: 0 }, env)]));
            expect(css.width).toBeDefined();
            expect(css.width).not.toBe('auto');
            expect(css.width).not.toBe('0px');
          }
        }
      }
    }
  }
});

test('every skin receives only the selected season episodes from the shared collection', async () => {
  const { collection, accessor } = await import('../src/vocabulary');
  const { detailModel } = await import('../../core/src/discovery/models');
  type Env = import('../src/vocabulary').Env;
  const base = { name: 'Show', summary: '', genres: [], artwork: [] };
  const detail = detailModel({ title: { ...base, id: 'show', kind: 'show' },
    seasons: ['s1','s2'].map(id => ({ ...base, id, kind: 'season' })),
    episodes: ['s1','s2'].flatMap(seasonId => [1,2].map(n => ({ ...base, id: `${seasonId}-${n}`, kind: 'episode', seasonId }))), extras: [], chapters: [], cast: [],
  });
  for (const [, doc] of documents) {
    // All built-in detail lists use the same resolved collection contract.
    const readsEpisodes = (node: RNode): boolean => node.kind === 'repeat'
      ? node.over === 'detail.episodes' || readsEpisodes(node.item)
      : node.kind === 'box' && node.children.some(readsEpisodes);
    expect(readsEpisodes(resolveDocument(doc, 1440).routes.title!)).toBe(true);
    for (const season of ['', 's1', 's2', 'another-show-season']) {
      const env = { detail, season } as Env;
      expect(collection('detail.episodes', { index: 0 }, env, 100).map(c => c.card!.id)).toEqual(season === 's2' ? ['s2-1','s2-2'] : ['s1-1','s1-2']);
      expect(accessor('season.on')!({ index: 0, card: detail.seasons[season === 's2' ? 1 : 0] }, env)).toBe('true');
    }
  }
});

describe('the brand mark', () => {
  const brands = (node: RNode | undefined): number => !node ? 0
    : node.kind === 'box' ? (node.brand ? 1 : 0) + node.children.reduce((n, child) => n + brands(child), 0)
    : node.kind === 'repeat' ? brands(node.item) : 0;
  // A logo that presses home is a pointer shortcut, never a keyboard or TV focus stop.
  test.each(documents)('%s marks a logo that presses home as the brand', (_name, doc) => {
    const shell = resolveDocument(doc, 1920, 'en').shell;
    // A skin's own shell labels a pressable logo Vela home (Index's masthead is text and presses
    // nothing); a skin without its own shell inherits the base's, which has one.
    const hasLogo = doc.slots?.shell ? /velaHome\}/.test(JSON.stringify(doc.slots.shell)) : true;
    expect(brands(shell) > 0).toBe(hasLogo);
  });
});

test('every built-in title synopsis uses the shared expandable part at every width', () => {
  for (const [, doc] of documents) for (const width of WIDTHS) {
    const summaries: Extract<RNode, { kind: 'text' }>[] = [];
    const walk = (node: RNode) => {
      if (node.kind === 'text' && node.summary) summaries.push(node);
      if (node.kind === 'box') node.children.forEach(walk);
      if (node.kind === 'repeat') walk(node.item);
    };
    walk(resolveDocument(doc, width, 'en').routes.title!);
    expect(summaries.length).toBeGreaterThan(0);
    for (const summary of summaries) expect(Number(summary.base.style['line-clamp'])).toBeGreaterThan(0);
  }
});

test('legacy summary bindings expand too, and shared parts retain caller typography and states', () => {
  const doc: SkinDocument = { schema: 1, renderer: 16, id: 'synopsis', name: 'Synopsis', version: '1', swatches: [], routes: {
    title: { type: 'box', children: [
      { type: 'text', text: '{detail.summary}' },
      { type: 'use', template: 'velaSummary', style: { 'font-size': '20px' }, small: { 'font-size': '14px' },
        above: { '1800': { 'font-size': '28px' } }, states: [{ when: [{ test: 'env.tv' }], style: { 'line-clamp': '4' } }] },
    ] },
  } };
  expect(resolveDocument({ ...doc, renderer: 15, routes: { title: { type: 'text', text: '{detail.summary}' } } }, 1440).routes.title)
    .toMatchObject({ kind: 'text', summary: true });
  for (const [width, font] of [[390, '14px'], [1440, '20px'], [1920, '28px']] as const) {
    const tree = resolveDocument(doc, width, 'en').routes.title!;
    if (tree.kind !== 'box') throw new Error('Expected synopsis container');
    expect(tree.children[0]).toMatchObject({ kind: 'text', summary: true });
    expect(tree.children[1]).toMatchObject({ kind: 'text', summary: true, base: { style: { 'font-size': font, 'line-clamp': '3' } } });
    expect(tree.children[1]!.states[0]!.layer.style['line-clamp']).toBe('4');
  }
});

test('every skin opens episode details from the row artwork or title, with a separate Play target', () => {
  for (const [, doc] of documents) {
    const title = resolveDocument(doc, 1920, 'en').routes.title;
    let episodes = 0;
    const walk = (n: RNode) => {
      if (n.kind === 'repeat') {
        expect(n.over).not.toBe('detail.upNext');
        if (n.over === 'detail.episodes') {
          episodes++;
          expect(n.item.kind).toBe('box');
          if (n.item.kind === 'box') {
            expect(n.item.press).toBeUndefined();
            expect(n.item.motion).toBeUndefined();
            const controls = n.item.children.filter(child => child.kind === 'box' && child.press);
            expect(controls.filter(child => child.kind === 'box' && child.press?.action === 'select').length, doc.id).toBeGreaterThan(0);
            const plays = controls.filter(child => child.kind === 'box' && child.press?.action === 'play');
            expect(plays.length, doc.id).toBe(1);
            expect(plays[0]?.base.style.width).toBe('44px');
            expect(n.item.base.style.width).toBe('100%');
            expect(n.item.base.style['padding-left']).toBe('16px');
            expect(n.item.base.style['padding-right']).toBe('16px');
            expect(n.item.base.focus).toBeDefined();
          }
        }
        walk(n.item);
      } else if (n.kind === 'box') n.children.forEach(walk);
    };
    if (title) walk(title);
    expect(episodes).toBeGreaterThan(0);
  }
});

test('the shared shell offers Live TV on a library page without a live library', async () => {
  const { holds } = await import('../src/resolve');
  type Env = import('../src/vocabulary').Env;
  const shell = resolveDocument(cinematicDoc, 1920).shell!;
  const live: RNode[] = [];
  const walk = (node: RNode) => {
    if (node.kind === 'box') {
      if (node.press?.action === 'live') live.push(node);
      node.children.forEach(walk);
    } else if (node.kind === 'repeat') walk(node.item);
  };
  walk(shell);
  expect(live.length).toBeGreaterThan(0);
  const env = (canLive: boolean, libraries: { kind: string }[], navOut: string[] = []) => ({ canLive, libraries, navigation: libraries, navOut }) as unknown as Env;
  for (const node of live) {
    // In the bar, or in its More menu while the bar has no room for it.
    const movies = [{ kind: 'movies' }, { kind: 'shows' }];
    expect(holds(node.when, { index: 0 }, env(true, movies)) || holds(node.when, { index: 0 }, env(true, movies, ['live']))).toBe(true);
    expect(holds(node.when, { index: 0 }, env(false, []))).toBe(false);
    expect(holds(node.when, { index: 0 }, env(true, [{ kind: 'live' }]))).toBe(false);
  }
});

test('every skin provides library tabs, facets and card shapes at phone, desktop and TV widths', async () => {
  const { fill, holds } = await import('../src/resolve');
  const { libraryCardRatio } = await import('../../core/src/library-presentation');
  const walk = (node: RNode, visit: (node: RNode) => void) => {
    visit(node);
    if (node.kind === 'box') node.children.forEach(child => walk(child, visit));
    if (node.kind === 'repeat') walk(node.item, visit);
  };
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const tree = resolveDocument(doc, width).routes.library!;
    const widgets: string[] = [];
    let shapes = 0;
    walk(tree, node => {
      if (node.kind === 'widget') widgets.push(node.widget);
      if (!node.states.some(state => state.when.some(test => test.value === 'landscape'))) return;
      for (const card of ['landscape', 'square'] as const) {
        const env = { library: { model: { presentation: { card } } } } as any;
        const style = Object.assign({}, node.base.style, ...node.states.filter(s => holds(s.when, { index: 0 }, env)).map(s => s.layer.style));
        if (style['aspect-ratio']) {
          expect(fill(style['aspect-ratio'], { index: 0 }, env), `${name} ${width} ${card}`).toBe(libraryCardRatio(card));
          shapes++;
        }
      }
    });
    expect(widgets.filter(widget => widget === 'libraryToolbar'), name).toHaveLength(1);
    expect(shapes, `${name} ${width}`).toBeGreaterThan(0);
  }
});

test('library identity precedes shared search and facets in every skin', async () => {
  const { fill } = await import('../src/resolve');
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const sequence: string[] = [];
    const env = { library: { model: { name: 'Library identity' } } } as any;
    const visit = (node: RNode) => {
      if (node.kind === 'widget' && node.widget === 'libraryToolbar') sequence.push('filters');
      if (node.kind === 'text' && node.role === 'heading' && fill(node.text, { index: 0 }, env) === 'Library identity') sequence.push('header');
      if (node.kind === 'box') node.children.forEach(visit);
    };
    visit(resolveDocument(doc, width).routes.library!);
    expect(sequence.indexOf('header'), `${name} ${width}`).toBeGreaterThanOrEqual(0);
    expect(sequence.indexOf('header'), `${name} ${width}`).toBeLessThan(sequence.indexOf('filters'));
  }
});

test('every skin includes a focusable people grid and shared continuation at phone and TV widths', () => {
  const find = (node: RNode, predicate: (node: RNode) => boolean): RNode | undefined => {
    if (predicate(node)) return node;
    if (node.kind === 'box') for (const child of node.children) { const found = find(child, predicate); if (found) return found; }
    if (node.kind === 'repeat') return find(node.item, predicate);
    return undefined;
  };
  for (const [, doc] of documents) for (const width of [390, 1920]) {
    const library = resolveDocument(doc, width).routes.library!;
    const people = find(library, n => n.kind === 'repeat' && n.over === 'library.people');
    expect(people).toBeDefined();
    expect(find(people!, n => n.kind === 'box' && n.press?.action === 'select')).toBeDefined();
    expect(find(people!, n => n.kind === 'image')).toBeDefined();
    expect(find(library, n => n.kind === 'widget' && n.widget === 'sentinel' && n.params.on === 'library')).toBeDefined();
  }
});

test('every built-in skin shows the viewer in a badge that can carry their avatar', () => {
  // Index has no profile control, only the reader's name in its rail; the others put the badge in the
  // control that opens the profile menu (Kids: its grown-ups gate).
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const badges: { pressed: boolean; style: Record<string, unknown> }[] = [];
    const walk = (node: RNode, pressed: boolean) => {
      if (node.kind === 'text' && node.avatar) badges.push({ pressed, style: node.base.style });
      if (node.kind === 'box') node.children.forEach(child => walk(child, pressed || !!node.press));
      if (node.kind === 'repeat') walk(node.item, pressed);
    };
    walk(resolveDocument(doc, width, 'en').shell!, false);
    expect(badges.length, `${name} ${width}`).toBeGreaterThan(0);
    if (name !== 'index') expect(badges.some(badge => badge.pressed), `${name} ${width}`).toBe(true);
    for (const badge of badges) {
      expect(badge.style.width, `${name} ${width}`).toBeDefined();
      expect(badge.style.height, `${name} ${width}`).toBeDefined();
    }
  }
});

test('every person page scrolls in its frame and shows a close at every width', async () => {
  const { holds, resolveDocument } = await import('../src/resolve');
  type Env = import('../src/vocabulary').Env;
  for (const [name, doc] of documents) for (const width of [390, 1440]) {
    const person = resolveDocument(doc, width, 'en').routes.person!;
    const env = { width, small: width < 640, load: 'ready', personPage: {} } as unknown as Env;
    // The path from the route down to the filmography grid.
    const path = (node: RNode, trail: RNode[]): RNode[] | undefined => {
      if (node.kind === 'repeat' && node.over === 'personPage.movies') return trail;
      if (node.kind === 'box') for (const child of node.children) { const found = path(child, [...trail, node]); if (found) return found; }
      if (node.kind === 'repeat') return path(node.item, [...trail, node]);
      return undefined;
    };
    const trail = path(person, [])!;
    expect(trail, name).toBeDefined();
    // The grid is never inside the close strip: an overlay with no height of its own to scroll in.
    for (const ancestor of trail) expect(JSON.stringify(ancestor.base).includes('"pointer-events":"box-none"'), name).toBe(false);
    const holdsClose = (node: RNode): boolean => node.kind === 'box' && node.press?.action === 'back';
    const visibleClose = (node: RNode): boolean => holds(node.when, { index: 0 }, env)
      && (holdsClose(node) || node.kind === 'box' && node.children.some(visibleClose));
    expect(visibleClose(person), `${name} at ${width}`).toBe(true);
    // The region the page scrolls in is on the path.
    expect(trail.some(node => node.role === 'region'), `${name} at ${width}`).toBe(true);
  }
});

test('Home artwork frames use the declared row aspect at TV width', async () => {
  const { fill } = await import('../src/resolve');
  const { feedRow } = await import('../../core/src/discovery/models');
  const row = feedRow({
    id: 'collections', name: 'Collections', purpose: 'collection', receiptToken: '', continuation: 'exhausted',
    items: [{ id: 'collection', kind: 'collection', targetId: 'collection', name: 'Collection', artwork: [], receiptToken: '' }],
  });
  const context = { index: 0, row, card: { ...row.items[0]!, poster: 'fixture-poster', backdrop: 'fixture-backdrop' } };
  // Only call bindings in the row's artwork subtree. The URLs identify the box that frames them.
  const hasArt = (node: RNode): boolean => node.kind === 'image'
    ? ['fixture-poster', 'fixture-backdrop'].includes(fill(node.src, context, {} as never))
    : node.kind === 'box' && node.children.some(hasArt);
  for (const [name, doc] of documents) {
    const frames: Extract<RNode, { kind: 'box' }>[] = [];
    const visit = (node: RNode, rowItem = false) => {
      if (node.kind === 'repeat') visit(node.item, node.over === 'row.items');
      if (node.kind !== 'box') return;
      if (rowItem && node.base.style['aspect-ratio'] && node.children.some(hasArt)) frames.push(node);
      node.children.forEach(child => visit(child, rowItem));
    };
    visit(resolveDocument(doc, 1920).routes.home!);
    // Index uses a text catalogue with no artwork.
    if (name === 'index') {
      expect(frames).toHaveLength(0);
      continue;
    }
    expect(frames.length, name).toBeGreaterThan(0);
    for (const [card, ratio] of [['poster', '2 / 3'], ['landscape', '16 / 9'], ['square', '1 / 1']] as const) {
      for (const frame of frames) {
        const aspect = fill(frame.base.style['aspect-ratio'], { ...context, row: { ...row, card } }, {} as never);
        expect(aspect, name).toBe(ratio);
        const levelAspect = fill(frame.base.style['aspect-ratio'], {
          ...context, row: { ...row, card }, card: { ...context.card, cardShape: 'landscape' },
        }, {} as never);
        expect(levelAspect, name).toBe('16 / 9');
      }
    }
  }
});

test.each([
  ['phone', 390], ['tablet', 1024], ['desktop', 1440], ['TV', 1920],
] as const)('the %s shell recognizes top bars and skips rails, drawers and docks', (_device, width) => {
  const overlays = new Set(['cinematic', 'gallery', 'kids', 'latenight', 'lounge']);
  for (const [name, doc] of documents) {
    const resolved = resolveDocument(doc, width);
    const { headers } = shellHeader(resolved.shell!, { index: 0 }, { small: width < 600, flags: [] } as unknown as Env);
    if (name === 'prism' || name === 'starlit' || (name === 'index' && width > 390) || (name === 'gallery' && width >= 980)) {
      expect(headers, name).toHaveLength(0);
      continue;
    }
    expect(headers, name).toHaveLength(1);
    const [header] = headers;
    expect(header?.base.style.position === 'absolute').toBe(overlays.has(name));
    if (overlays.has(name) || name === 'mochi') expect(header?.children.some(headerFill)).toBe(true);
    if (header && hasHomeHero(resolved.routes.home)) {
      const { position, 'z-index': zIndex } = header.base.style;
      expect(headerSharesHero(header, { position: typeof position === 'string' ? position : undefined, zIndex }), name)
        .toBe(name !== 'mochi' && name !== 'index');
    }
  }
});

test.each([['phone', 390], ['Fold', 707], ['desktop', 1440], ['TV', 1920]] as const)(
  'on a %s only the looks with nothing over the page start it at the top edge', (_device, width) => {
    const open = documents.filter(([, doc]) => {
      const root = resolveDocument(doc, width).shell!;
      const ctx = { index: 0 };
      const env = { small: width < 600, width, viewer: 'Alex', navigation: [], libraries: [], flags: [] } as unknown as Env;
      return !shellHeader(root, ctx, env).headers.length && !floatsAcrossTop(root, ctx, env);
    }).map(([name]) => name).sort();
    expect(open).toEqual(width === 390 ? ['starlit'] : width === 707 ? ['index', 'starlit']
      : ['gallery', 'index', 'prism', 'starlit']);
  });

test('system TV focus keeps pointer-transparent shell decoration below the navigation', () => {
  const document = documents.find(([id]) => id === 'latenight')![1];
  const root = resolveDocument(document, 1920).shell!;
  const ctx = { index: 0 };
  const env = { small: false, flags: [] } as unknown as Env;
  const { headers, decorationLimits } = shellHeader(root, ctx, env, true);
  const [navigation] = headers;
  const level = Number(navigation.base.style['z-index']);
  expect(decorationLimits.size).toBeGreaterThan(0);
  for (const [overlay, limit] of decorationLimits) {
    expect(overlay.base.style['pointer-events']).toBe('none');
    expect(Number(overlay.base.style['z-index'])).toBeGreaterThan(level);
    expect(limit).toBe(level - 1);
  }
  expect(decorationLimits.has(navigation)).toBe(false);
  if (root.kind !== 'box') throw new Error('Expected the Late Night shell box');
  const channelFlip = root.children.find(node => node.kind === 'repeat' && node.over === 'nav.destinations');
  if (channelFlip?.kind !== 'repeat') throw new Error('Expected the per-library tuning overlay');
  expect(decorationLimits.get(channelFlip.item)).toBe(level - 1);
  expect(sameShellGeometry({ headers, decorationLimits }, shellHeader(root, ctx, { ...env, flags: ['keep-hero-rail-focused'] }, true))).toBe(true);
  expect(sameShellGeometry({ headers, decorationLimits }, shellHeader(root, ctx, env))).toBe(false);
  expect(shellHeader(root, ctx, env).decorationLimits.size).toBe(0);
});

function stillPaintBoxes(document: SkinDocument, width: number, tv = false): string[] {
  const { shell, routes } = resolveDocument(document, width, 'en', undefined, { tv });
  const picks: string[] = [];
  function walk(node: RNode, path: string, inherited: PointerMode) {
    const pointer = pointerPolicy(node.base.style['pointer-events'], inherited).content;
    if (isStillPaint(node, inherited)) {
      picks.push(path);
      return; // This texture also covers the descendants.
    }
    if (node.kind === 'box' || node.kind === 'sections') node.children.forEach((child, i) => walk(child, `${path}/${i}`, pointer));
    if (node.kind === 'repeat' || node.kind === 'shelf' || node.kind === 'grid' || node.kind === 'marquee') {
      walk(node.item, `${path}/item`, pointer);
    }
  }
  if (shell) walk(shell, 'shell', 'auto');
  for (const [route, tree] of Object.entries(routes)) if (tree) walk(tree, route, 'auto');
  return picks.sort();
}

// Paths name the resolved draw roots. The glass also appears in Late Night's title frame.
// Home picks are hero scrims. The other title picks are backdrop scrims.
const stillPaintInventory: Record<string, string[]> = {
  cinematic: [],
  broadcast: [],
  gallery: [],
  hubline: [],
  index: [],
  jellytwin: [],
  kids: [],
  latenight: ['home/0/item/1', 'shell/6/0', 'title/0/2/1/3', 'title/2/0'],
  lounge: ['home/2/1', 'title/1/2'],
  marquee: ['title/1/2/1'],
  mochi: ['home/3/item/0/1/2'],
  prism: [],
  ribbon: [],
  starlit: [],
};

test('still paint inventory across built-in skins and widths', () => {
  expect(Object.keys(stillPaintInventory).sort()).toEqual(documents.map(([name]) => name).sort());
  for (const [name, document] of documents) {
    for (const width of WIDTHS) {
      const expected = name === 'mochi' && width === 390 ? [] : stillPaintInventory[name]!;
      expect(stillPaintBoxes(document, width), `${name} at ${width}`).toEqual(expected);
    }
    expect(stillPaintBoxes(document, 1920, true), `${name} on TV`).toEqual(stillPaintInventory[name]!);
  }
});

test('Late Night keeps the flash and tracking band outside the still glass', () => {
  const document = documents.find(([id]) => id === 'latenight')![1];
  const root = resolveDocument(document, 1920).shell!;
  if (root.kind !== 'box') throw new Error('Expected a shell box');
  const glass = root.children.find(node => node.kind === 'box' && node.base.style['z-index'] === '40');
  if (glass?.kind !== 'box') throw new Error('Expected the glass above the route');
  const [still, animated] = glass.children;
  if (still?.kind !== 'box' || animated?.kind !== 'box') throw new Error('Expected two glass layers');
  expect(isStillPaint(still, 'none')).toBe(true);
  expect(isStillPaint(animated, 'none')).toBe(false);
  expect(isStillPaint(glass)).toBe(false);
  const aperture = still.children[0];
  if (aperture?.kind !== 'box') throw new Error('Expected a still aperture');
  expect(aperture.base.style['box-shadow']).toBeDefined();
  expect(aperture.children.every(node => !node.motion)).toBe(true);
  expect(aperture.base.style['border-radius']).toBe(animated.base.style['border-radius']);
  expect(animated.children.every(node => !!node.motion)).toBe(true);
  expect(animated.children).toHaveLength(2);
});

test('the still glass keeps its cache eligibility as the aperture responds to the window', () => {
  const document = documents.find(([id]) => id === 'latenight')![1];
  const read = prepareDocument(document, 'en', undefined, { lazy: true });
  function apertureAt(width: number) {
    const shell = read(width).shell!;
    if (shell.kind !== 'box') throw new Error('Expected a shell box');
    const surround = shell.children.find(node => node.kind === 'box' && node.base.style['z-index'] === '40');
    if (surround?.kind !== 'box') throw new Error('Expected the glass surround');
    const glass = surround.children[0]!;
    expect(isStillPaint(glass, 'none')).toBe(true);
    if (glass.kind !== 'box') throw new Error('Expected a glass box');
    return glass.children[0]!.base.style;
  }
  expect(apertureAt(1920).top).toBe('18px');
  expect(apertureAt(390).top).toBe('0px');
  expect(apertureAt(1920)['border-radius']).toBe('38px');
  expect(stillPaintBoxes(cinematicDoc, 1920)).toEqual([]);
});

test('Home header paint follows hero visibility and row focus', () => {
  const broadcast = documents.find(([id]) => id === 'broadcast')![1];
  expect(hasHomeHero(resolveDocument(broadcast, 1440).routes.home)).toBe(false);
  expect(hasHomeHero(resolveDocument(cinematicDoc, 1440).routes.home)).toBe(true);
  expect(heroHeaderMode(false, true, false)).toBe('skin');
  expect(heroHeaderMode(true, true, false)).toBe('scrim');
  expect(heroHeaderMode(true, false, false)).toBe('solid');
  expect(heroHeaderMode(true, true, true)).toBe('solid');
});

test('Mochi keeps its tilted poster at TV logical widths and clears room for compact copy', () => {
  const mochi = documents.find(([id]) => id === 'mochi')![1];
  function sticker(node: RNode): RNode | undefined {
    if (node.kind === 'repeat') return sticker(node.item);
    if (node.kind !== 'box') return undefined;
    return node.base.style.rotate === '5' ? node : node.children.map(sticker).find(Boolean);
  }
  for (const width of [390, 844, 960, 1440, 1920]) {
    const poster = sticker(resolveDocument(mochi, width).routes.home!);
    expect(poster, `${width}px`).toBeDefined();
    expect(poster?.base.style.display === 'none', `${width}px`).toBe(width < 900);
  }
});

test('header paint listeners run only when the displayed mode changes', () => {
  const paint = createHeaderPaint();
  const changes: string[] = [];
  const unsubscribe = paint.subscribe(() => changes.push(paint.snapshot()));
  expect(paint.snapshot()).toBe('scrim');

  paint.setRowFocused(true);
  paint.setHeroBehind(false);
  paint.setRowFocused(false);
  paint.setHeroBehind(true);
  expect(changes).toEqual(['solid', 'scrim']);

  unsubscribe();
  paint.setRowFocused(true);
  expect(paint.snapshot()).toBe('solid');
  expect(changes).toEqual(['solid', 'scrim']);
});

test('moving focus within shelves keeps the header solid across the blur', () => {
  const frames: (() => void)[] = [];
  const paint = createHeaderPaint(run => frames.push(run));
  const changes: string[] = [];
  paint.subscribe(() => changes.push(paint.snapshot()));
  paint.setRowFocused(true);
  paint.releaseRowFocus();
  paint.setRowFocused(true);
  frames.shift()?.();
  expect(changes).toEqual(['solid']);
  paint.releaseRowFocus();
  frames.shift()?.();
  expect(changes).toEqual(['solid', 'scrim']);
});

test('the header switches to solid when the hero bottom clears it and restores on return', () => {
  expect(heroBehindHeader(700, 25, 98)).toBe(true);
  expect(heroBehindHeader(700, 601, 98)).toBe(true);
  expect(heroBehindHeader(700, 602, 98)).toBe(false);
  expect(heroBehindHeader(700, 0, 98)).toBe(true);
  expect(heroBehindHeader(0, 0, 98)).toBe(true);
});

test('iPad header clearance accounts for the authored position and padding', () => {
  expect(headerTopClearance(24, 0, 10)).toBe(14);
  expect(headerTopClearance(36, 12, 8)).toBe(16);
  expect(headerTopClearance(24, 0, 30)).toBe(0);
  expect(headerTopClearance(24, undefined, undefined)).toBe(24);
});

test('built-in title action rows expose one capability-gated Disc menu beside Play', async () => {
  const { holds } = await import('../src/resolve');
  const find = (node: RNode): RNode[] => {
    if (node.kind !== 'box' && node.kind !== 'sections') return [];
    const actions = node.children.filter(child => child.kind === 'box' && child.press?.action === 'openDiscMenu');
    if (actions.length) {
      expect(actions).toHaveLength(1);
      const index = node.children.indexOf(actions[0]!);
      const previous = node.children[index - 1];
      expect(previous?.kind === 'box' && previous.press?.action === 'play').toBe(true);
    }
    return [...actions, ...node.children.flatMap(find)];
  };
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const actions = find(resolveDocument(doc, width).routes.title!);
    expect(actions.length, `${name} at ${width}px`).toBeGreaterThan(0);
    for (const action of actions) {
      expect(holds(action.when, { index: 0 }, { detail: {} } as Env)).toBe(false);
      expect(holds(action.when, { index: 0 }, { detail: { canOpenDiscMenu: true } } as Env)).toBe(true);
    }
  }
});

test('Vela base adds Versions after the trailer and all stable actions', () => {
  const find = (node: RNode): RNode[] | undefined => {
    if (node.kind !== 'box' && node.kind !== 'sections') return;
    if (node.children.some(child => child.kind === 'box' && child.testId === 'detail-trailer')) return node.children;
    return node.children.map(find).find(Boolean);
  };
  for (const width of WIDTHS) {
    const row = find(resolveDocument(cinematicDoc, width).routes.title!)!;
    expect(row.slice(0, 6).map(node => node.kind === 'widget' ? node.widget : 'testId' in node ? node.testId : '')).toEqual([
      'detail-play', 'detail-client-launch-unavailable', 'detail-client-restart', 'detail-disc-menu', 'detail-trailer', 'titleActions',
    ]);
    expect(row.at(-1)?.testId).toBe('detail-versions');
  }
});

test('every built-in title action row explains why a plugin app cannot play', async () => {
  const { holds } = await import('../src/resolve');
  const check = (node: RNode, name: string): number => {
    if (node.kind !== 'box' && node.kind !== 'sections') return 0;
    const childRows = node.children.reduce((count, child) => count + check(child, name), 0);
    if (!node.children.some(child => child.kind === 'box' && child.press?.action === 'openDiscMenu')) return childRows;
    const notes = node.children.filter(child => child.testId === 'detail-client-launch-unavailable');
    expect(notes, name).toHaveLength(1);
    expect(holds(notes[0]!.when, { index: 0 }, { detail: {} } as Env), name).toBe(false);
    expect(holds(notes[0]!.when, { index: 0 }, { detail: { clientLaunchUnavailable: true } } as Env), name).toBe(true);
    return childRows + 1;
  };
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    expect(check(resolveDocument(doc, width, 'en', undefined, { tv: width === 1920 }).routes.title!, name), name).toBeGreaterThan(0);
  }
});

test('built-in title actions offer at most one trailer, even with several ready extras', async () => {
  const { detailModel } = await import('../../core/src/discovery/models');
  const model = detailModel({
    title: { id: 'movie', name: 'Film', kind: 'movie', summary: '', genres: [], artwork: [] },
    extras: [], chapters: [], cast: [],
  });
  const extras: typeof model.extras = ['first', 'primary', 'third'].map(id => ({ id, name: id, kind: 'trailer', ready: true }));
  function trailers(node: RNode, ctx: Ctx, env: Env): string[] {
    if (node.kind === 'repeat') {
      if (node.over === 'detail.extras') return [];
      return items(node, ctx, env).filter(item => holds(node.when, item, env)).flatMap(item => trailers(node.item, item, env));
    }
    if (!holds(node.when, ctx, env) || (node.kind !== 'box' && node.kind !== 'sections')) return [];
    const layer = node.states.find(state => holds(state.when, ctx, env))?.layer ?? node.base;
    if (layer.style.display === 'none') return [];
    if (node.kind === 'box' && node.press?.action === 'playExtra') return [fill(node.press.arg, ctx, env)];
    return node.children.flatMap(child => trailers(child, ctx, env));
  }
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const title = resolveDocument(doc, width).routes.title!;
    const env = {
      width, small: width < 600, flags: [], route: 'title', load: 'ready',
      detail: { ...model, extras, trailerId: 'primary', trailerReady: true, canPlay: true },
    } as unknown as Env;
    const actions = trailers(title, { index: 0 }, env);
    expect(actions.length, `${name} at ${width}px`).toBeLessThanOrEqual(1);
    for (const id of actions) expect(id, name).toBe('primary');
    if (name === 'mochi' || name === 'marquee' || name === 'jellytwin') expect(actions, name).toEqual(['primary']);
    expect(trailers(title, { index: 0 }, { ...env, detail: { ...env.detail!, trailerReady: false } }), name).toEqual([]);
  }
});

test('Versions is placed after stable title actions so arriving versions cannot move the trailer', () => {
  const play: Node = { type: 'box', press: { action: 'play', arg: '{detail.id}' } };
  const disc: Node = { type: 'box', press: { action: 'openDiscMenu', arg: '{detail.id}' } };
  const versions: Node = { type: 'box', press: { action: 'openVersions' } };
  const anchor: Node = { type: 'box', press: { action: 'playExtra', arg: '{detail.trailerId}' } };
  const actions = (children: Node[]) => {
    const doc: SkinDocument = { ...cinematicDoc, id: 'older-skin', routes: { title: { type: 'box', children } } };
    const tree = resolveDocument(doc, 390).routes.title!;
    return tree.kind === 'box' ? tree.children.flatMap(child => child.kind === 'box' && child.press ? [child.press.action] : []) : [];
  };
  expect(actions([play, anchor])).toEqual(['play', 'openDiscMenu', 'playExtra', 'openVersions']);
  expect(actions([play, anchor, disc])).toEqual(['play', 'playExtra', 'openDiscMenu', 'openVersions']);
  expect(actions([versions, play, disc])).toEqual(['play', 'openDiscMenu', 'openVersions']);
});

function versionsNodes(node: RNode): Extract<RNode, { kind: 'box' }>[] {
  if (node.kind !== 'box' && node.kind !== 'sections') return [];
  if (node.kind === 'box' && node.press?.action === 'openVersions') return [node];
  return node.children.flatMap(versionsNodes);
}

test('every built-in title supplies exactly one Versions action at each width', () => {
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const context = `${name} at ${width}px`;
    const title = resolveDocument(doc, width, 'en', undefined, { tv: width === 1920 }).routes.title!;
    const versions = versionsNodes(title);
    expect(versions, context).toHaveLength(1);
    expect(holds(versions[0]!.when, { index: 0 }, {} as Env), context).toBe(false);
    expect(holds(versions[0]!.when, { index: 0 }, { hasVersions: true } as Env), context).toBe(true);
  }
});

test('a hidden authored Versions action does not suppress the visible fallback', () => {
  const doc: SkinDocument = { ...cinematicDoc, id: 'responsive-title', routes: { title: { type: 'box', children: [
    { type: 'box', small: { display: 'none' }, children: [
      { type: 'box', testId: 'wide-versions', press: { action: 'openVersions' } },
    ] },
    { type: 'box', style: { display: 'none' }, small: { display: 'flex' }, children: [
      { type: 'box', press: { action: 'play', arg: '{detail.id}' } },
    ] },
  ] } } };
  expect(versionsNodes(resolveDocument(doc, 800).routes.title!).map(node => node.testId)).toEqual(['wide-versions']);
  expect(versionsNodes(resolveDocument(doc, 390).routes.title!).map(node => node.testId))
    .toEqual(['wide-versions', 'detail-versions']);
});

test('library letter template is inherited, can be omitted, and resolves lazily', () => {
  for (const options of [{}, { lazy: true }]) {
    for (const [name, doc] of documents) {
      expect(resolveDocument(doc, 1440, 'en', undefined, options).libraryLetters, name).toMatchObject({ kind: 'widget', widget: 'libraryLetters' });
    }
    const omitted = resolveDocument({
      ...cinematicDoc, templates: { ...cinematicDoc.templates, velaLibraryLetters: { type: 'box' } },
    }, 1440, 'en', undefined, options);
    expect(omitted.libraryLetters).toMatchObject({ kind: 'box', children: [] });
  }
});

test('every built-in title uses one shared crew rail at phone, tablet, desktop and TV widths', () => {
  for (const [name, doc] of documents) for (const width of WIDTHS) {
    const walk = (node: RNode): number => {
      if (node.kind === 'repeat') return node.over === 'detail.crewCards' ? 1 : walk(node.item);
      if (node.kind === 'box') return node.children.reduce((count, child) => count + walk(child), 0);
      return 0;
    };
    expect(walk(resolveDocument(doc, width, 'en').routes.title!), `${name} at ${width}px`).toBe(1);
  }
});

test('hero pause changes only when entering or leaving the shelves', () => {
  const paint = createHeaderPaint(run => run());
  expect(paint.railChanged(true)).toBe(true);
  paint.releaseRowFocus();
  expect(paint.railChanged(true)).toBe(false);
  expect(paint.railChanged(false)).toBe(true);
  expect(paint.railChanged(false)).toBe(false);
});
