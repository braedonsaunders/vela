import { expect, mock, test } from 'bun:test';
import { collectionFetchEnd, collectionPageBounds } from '../../src/collection/contract';
import type { RNode } from '../../src/resolve';
import type { SkinHost } from '../../src/host';
import type { Card, Ctx, Env } from '../../src/vocabulary';

// @ts-expect-error React Native Web does not ship declarations.
const native = await import('react-native-web');
mock.module('react-native', () => ({ ...native, Platform: { OS: 'android', isTV: true } }));
mock.module('expo-asset', () => ({ Asset: {} }));
mock.module('expo-font', () => ({ loadAsync: async () => {} }));
mock.module('react-native-reanimated', () => ({ default: {}, cubicBezier: () => {}, Easing: { cubicBezier: () => {} } }));



const { compileCollectionCard } = await import('../../src/collection/compile');
const { resolveDocument } = await import('../../src/resolve');

const skins = ['broadcast', 'cinematic', 'gallery', 'hubline', 'index', 'jellytwin', 'kids',
  'latenight', 'lounge', 'marquee', 'mochi', 'prism', 'ribbon', 'starlit'];
const cardSources = new Set(['row.items', 'library.items', 'detail.episodes', 'live.channels', 'live.favorites']);

function visit(node: RNode | undefined, draw: (node: Extract<RNode, { kind: 'repeat' }>) => void): void {
  if (!node) return;
  if (node.kind === 'repeat') {
    if (cardSources.has(node.over)) draw(node);
    else visit(node.item, draw);
  } else if (node.kind === 'box') {
    for (const child of node.children) visit(child, draw);
  }
}

test.each(skins)('%s collection templates report unsupported drawing features', async id => {
  const module = await import(id === 'cinematic' ? '@vela/protocol/fixtures/skins/cinematic' : `@vela/protocol/fixtures/skins/${id}/document`);
  const fallbacks = new Set<string>();
  let count = 0;
  for (const width of [390, 960, 1920]) {
    const { routes } = resolveDocument(module.cinematicDoc ?? module.default, width);
    for (const route of ['home', 'library', 'title', 'live'] as const) {
      visit(routes[route], node => {
        const compiler = compileCollectionCard(node.item);
        if ('unsupported' in compiler) fallbacks.add(`${route}/${node.over}: ${compiler.unsupported}`);
        count++;
      });
    }
  }
  expect(count).toBeGreaterThan(0);
  expect([...fallbacks].sort()).toEqual([]);
});

test('binds progress and focus without recompiling the template', async () => {
  const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
  const { routes } = resolveDocument(cinematicDoc, 1920);
  const items: RNode[] = [];
  visit(routes.library, node => { if (node.over === 'library.items') items.push(node.item); });
  const compiler = compileCollectionCard(items[0]!);
  expect(compileCollectionCard(items[0]!)).toBe(compiler);
  if ('unsupported' in compiler) throw Error(compiler.unsupported);
  const context = { index: 0, card: { id: 'one', kind: 'movie', name: 'One', poster: '/art',
    progressSeconds: 30, durationSeconds: 100, contextParts: [] } as Partial<Card> as Card } satisfies Ctx;
  const drawing = compiler.bind('one', context, { route: 'library', tv: true } as Env, {
    viewport: { width: 1920, height: 1080, insets: { top: 0, bottom: 0, left: 0, right: 0 } },
    image: uri => ({ uri, headers: { Authorization: 'fixture-auth' } }),
  });
  expect(drawing.rest.find(command => command.kind === 'image' && command.uri === '/art')).toMatchObject({
    headers: { Authorization: 'fixture-auth' },
  });
  expect(drawing.rest.some(command => command.style.width === '30%')).toBe(true);
  expect(drawing.focused).toBeDefined();
});

test('cards and shared text take a font that arrives after they were first drawn', async () => {
  const { default: document } = await import('@vela/protocol/fixtures/skins/latenight/document');
  const { loadFonts } = await import('../../src/fonts');
  const { textTranslation } = await import('../../src/render-shared');
  const viewport = { width: 1920, height: 1080, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
  const family = Object.values(document.fonts!)[0]!.family, stack = `'${family}', monospace`;
  const items: Extract<RNode, { kind: 'box' }>[] = [];
  visit(resolveDocument(document, 1920).routes.library, node => { if (node.over === 'library.items' && node.item.kind === 'box') items.push(node.item); });
  const pressed = items[0]!;
  const line: RNode = { ...pressed, kind: 'text', text: 'One', when: [], states: [], base: { style: { 'font-family': stack } } };
  const card: RNode = { ...pressed, when: [], states: [], base: { style: {} }, children: [line] };
  const compiler = compileCollectionCard(card);
  if ('unsupported' in compiler) throw Error(compiler.unsupported);
  const cardFont = () => compiler.bind('one', { index: 0 }, { route: 'library', tv: true } as Env, { viewport, image: uri => ({ uri }) })
    .rest.flatMap(command => command.kind === 'text' ? [String(command.style.fontFamily)] : []);
  const shared = () => textTranslation({ 'font-family': stack }, 16)(viewport).style.fontFamily;
  const waiting = { card: cardFont(), shared: shared() };
  await loadFonts(document.fonts, path => path);
  expect(waiting).toEqual({ card: ['monospace'], shared: 'monospace' });
  expect(shared()).toStartWith(`${family}-`);
  expect(cardFont()).toEqual([String(shared())]);
});

test('range requests align to pages and stop at the real end', () => {
  expect(collectionPageBounds(51, 23, 60)).toEqual([
    { start: 0, end: 24 }, { start: 24, end: 48 }, { start: 48, end: 51 },
  ]);
  expect(collectionPageBounds(51, 12, 12)).toEqual([]);
});

test('look further ahead during a fast forward scroll', () => {
  expect(collectionFetchEnd(48)).toBe(56);
  expect(collectionFetchEnd(48, 30)).toBe(138);
  expect(collectionFetchEnd(48, 150)).toBe(248);
});

const { planCollection } = await import('../../src/collection/plan');
const { ROOT_TEXT } = await import('../../src/text-inheritance');

test('TV poster shelves share their heading gutter at every interface size', async () => {
  const { velaBase } = await import('../../src/resolve/base');
  const { boxTranslation, filled } = await import('../../src/render-shared');
  const { tvPixelScale } = await import('../../src/tv-pixel-scale');
  const doc = resolveDocument({ ...velaBase, routes: { ...velaBase.routes, library: { type: 'use', template: 'velaRow' } } },
    1920, 'en', undefined, { tv: true });
  const shelf = doc.routes.library;
  if (shelf?.kind !== 'box') throw Error('expected a shelf');
  const [heading, rail] = shelf.children;
  if (heading?.kind !== 'widget' || heading.widget !== 'rowLink' || rail?.kind !== 'box') throw Error('expected a heading and poster rail');
  const card = { id: 'one', kind: 'movie', name: 'One', poster: '/poster', contextParts: [], genres: [] } as Partial<Card> as Card;
  const row = { id: 'row', name: 'Continue Watching', items: [card], presentation: '' } as NonNullable<Ctx['row']>;
  const ctx = { index: 0, row };
  const env = { route: 'library', load: 'ready', tv: true } as Env;
  const translateHeading = boxTranslation(filled(heading.base.style, ctx, env, false), ROOT_TEXT.fontSize);
  for (const width of [960, 1920]) {
    const height = width * 9 / 16;
    for (const [tvInterfaceSize, multiplier] of [['small', 1], ['normal', 1.2], ['large', 1.4]] as const) {
      const viewport = { width, height, tvInterfaceSize, pxScale: tvPixelScale(width, height, tvInterfaceSize),
        insets: { top: 0, bottom: 0, left: 0, right: 0 } };
      const host = { doc, env, viewport, nativeCollections: { NativeRows: () => null, NativeGrid: () => null },
        image: (uri: string) => ({ uri }), dispatch() {}, setQuery() {}, setFlag() {}, loadMore() {} } satisfies SkinHost;
      const lane = planCollection(rail, ctx, host, ROOT_TEXT, width, 1, false, true, true)?.lanes[0]?.lane;
      const headingStyle = translateHeading(viewport).style;
      expect(headingStyle.paddingLeft).toBe(lane?.leading);
      expect(headingStyle.paddingRight).toBe(lane?.trailing);
      expect(lane?.cardWidth).toBeCloseTo(width * 0.124 * multiplier, 1);
      expect(lane?.columnGap).toBeCloseTo(18 * viewport.pxScale);
    }
  }
});

test.each(skins)('%s preserves the Home shell and plans compatible shelves and a sparse grid', async id => {
  const module = await import(id === 'cinematic' ? '@vela/protocol/fixtures/skins/cinematic' : `@vela/protocol/fixtures/skins/${id}/document`);
  const doc = resolveDocument(module.cinematicDoc ?? module.default, 1920);
  const card = { id: 'one', kind: 'movie', name: 'One', poster: '/poster', contextParts: [], genres: [] } as Partial<Card> as Card;
  const row = { id: 'row', name: 'Row', items: [card], nextCursor: '', presentation: '', layout: 'standard' };
  const common = { load: 'ready', tv: true, isTV: true, width: 1920, flags: [], query: '',
    navigation: [], libraries: [], rowLoading: [], home: { rows: [row], hero: [], nextCursor: '' },
    library: { layout: 'grid', view: 'library', viewLoad: 'ready', model: { id: 'movies', items: [card], more: true, total: 20000 } } };
  const host = {
    doc,
    viewport: { width: 1920, height: 1080, insets: { top: 0, bottom: 0, left: 0, right: 0 } },
    nativeCollections: { NativeRows: () => null, NativeGrid: () => null },
    image: (uri: string) => ({ uri }),
    env: common as unknown as Env,
    dispatch() {}, setQuery() {}, setFlag() {}, loadMore() {},
  } satisfies import('../../src/host').SkinHost;
  const root = { index: 0 };
  const home = doc.routes.home;
  const library = doc.routes.library;
  if (home?.kind !== 'box' || library?.kind !== 'box') throw Error('expected route box');
  const plannedHome = planCollection(home, root, { ...host, env: { ...common, route: 'home' } as unknown as Env }, ROOT_TEXT, 1920, 1, true, false, true);
  const plannedLibrary = planCollection(library, root, { ...host, env: { ...common, route: 'library' } as unknown as Env }, ROOT_TEXT, 1920, 1, true, false, true);
  expect(plannedHome).toBeUndefined();
  {
    const rails: Extract<RNode, { kind: 'box' }>[] = [];
    const collect = (node: RNode) => {
      if (node.kind === 'box') {
        if (node.children.some(child => child.kind === 'repeat' && child.over === 'row.items')) rails.push(node);
        node.children.forEach(collect);
      } else if (node.kind === 'repeat') collect(node.item);
    };
    collect(home);
    const homeHost = { ...host, env: { ...common, route: 'home' } as unknown as Env };
    const sampleRow = row as Partial<NonNullable<Ctx['row']>> as NonNullable<Ctx['row']>;
    const ctx = { ...root, row: sampleRow };
    const planFor = (row: NonNullable<Ctx['row']>, host: SkinHost = homeHost) => rails
      .map(rail => planCollection(rail, { ...ctx, row }, host, ROOT_TEXT, 1920, 1, false, true, true))
      .find(candidate => candidate !== undefined);
    const plan = planFor(sampleRow);
    if (id === 'cinematic') {
      expect(plan?.lanes[0]?.bind(0)?.id).toBe('one:0');
      expect(plan?.lanes[0]?.bind(0)?.rest.some(op => op.style.aspectRatio === 2 / 3 && op.style.flexShrink === 0)).toBe(true);
    }
    const sample = (cardShape: 'poster' | 'landscape' | 'square', kind: Card['kind'] = 'movie'): Card =>
      ({ ...card, id: cardShape, cardShape, kind, backdrop: '/still', durationSeconds: 100, progressSeconds: 20 });
    const mixed = { ...sampleRow, purpose: 'continue' as const, items: [
      sample('poster'), sample('landscape', 'episode'), sample('square'),
    ] };
    const mixedPlan = planFor(mixed);
    if (id === 'index') {
      expect(plan).toBeUndefined(); // The Index catalogue is a vertical list in the Home shell.
      expect(mixedPlan).toBeUndefined();
    } else {
      expect(plan?.lanes[0]?.lane.total).toBe(1);
      expect(mixedPlan?.lanes[0]?.lane.total).toBe(3);
    }
    if (id === 'cinematic') {
      const lane = mixedPlan?.lanes[0];
      expect(lane?.lane.total).toBe(3);
      expect(lane?.lane.tracks?.[0]?.height).toBeGreaterThan(lane?.lane.tracks?.[2]?.height ?? Infinity);
      expect(lane?.lane.tracks?.[2]?.height).toBeGreaterThan(lane?.lane.tracks?.[1]?.height ?? Infinity);
      expect(lane?.bind(1)?.rest.some(op => op.style.aspectRatio === 16 / 9)).toBe(true);
      expect(lane?.bind(2)?.rest.some(op => op.style.aspectRatio === 1)).toBe(true);
      const reordered = planFor({ ...mixed, items: [mixed.items[2]!, mixed.items[0]!, mixed.items[0]!] })?.lanes[0];
      expect(reordered?.itemId(0)).toBe(lane?.itemId(2));
      expect(reordered?.itemId(1)).toBe(lane?.itemId(0));
      expect(reordered?.itemId(2)).not.toBe(reordered?.itemId(1));
      const preview = { ...mixed, previewOnFocus: true };
      expect(planFor(preview)).toBeDefined();
      expect(planFor(preview, { ...homeHost, env: { ...homeHost.env, trailerPreviews: true } })).toBeUndefined();
      expect(planFor({ ...sampleRow, items: mixed.items.map(item => ({ ...item, cardShape: 'landscape' })) })
        ?.lanes[0]?.lane.tracks).toBeUndefined();
      const enlarged = planFor(sampleRow, { ...homeHost, viewport: { ...homeHost.viewport, pxScale: 1.2 } });
      expect(enlarged?.lanes[0]?.lane.cardWidth).toBeGreaterThan(plan?.lanes[0]?.lane.cardWidth ?? Infinity);
    }
  }
  expect(plannedLibrary?.lanes[0]?.lane.total).toBe(20000);
  expect(plannedLibrary?.lanes[0]?.bind(19999)).toBeNull();
});

test('unsupported authored paint returns a React fallback reason', async () => {
  const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
  const { routes } = resolveDocument(cinematicDoc, 960);
  const cards: RNode[] = [];
  visit(routes.library, repeat => { if (repeat.over === 'library.items') cards.push(repeat.item); });
  const card = cards[0]!;
  const withUnsupportedPaint = {
    ...card,
    base: { ...card.base, style: { ...card.base.style, perspective: '800px' } },
  };
  expect(compileCollectionCard(withUnsupportedPaint)).toEqual({ unsupported: 'style perspective' });
});

test('a drawing reports active image blur as a shelf fallback reason', async () => {
  const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
  const { routes } = resolveDocument(cinematicDoc, 960);
  const cards: RNode[] = [];
  visit(routes.library, repeat => { if (repeat.over === 'library.items') cards.push(repeat.item); });
  const card = cards[0]!;
  if (card.kind !== 'box') throw Error('expected a card box');
  const image: RNode = { kind: 'image', src: '/still', when: [], order: 0, states: [], group: false, fade: false,
    base: { style: { 'object-fit': 'cover', filter: 'blur(18px)' } } };
  const compiler = compileCollectionCard({ ...card, children: [...card.children, image] });
  if ('unsupported' in compiler) throw Error(compiler.unsupported);
  expect(compiler.bind('one', { index: 0 }, { route: 'home', tv: true } as Env, {
    viewport: { width: 960, height: 540, insets: { top: 0, bottom: 0, left: 0, right: 0 } },
    image: uri => ({ uri }),
  }).unsupported).toBe('image blur');
});

test('the fixed track reserves focus-only captions and ignores absolute artwork', async () => {
  const { collectionCardHeight } = await import('../../src/collection/plan');
  expect(collectionCardHeight([
    { kind: 'box', parent: -1, style: { rowGap: 8 } },
    { kind: 'box', parent: 0, style: { width: '100%', aspectRatio: 2 / 3 } },
    { kind: 'image', parent: 1, style: { position: 'absolute', height: 1000 }, uri: '/art', fit: 'cover' },
    { kind: 'text', parent: 0, style: { lineHeight: 12 }, text: 'Title', lines: 2 },
  ], 100, 1.5)).toBe(194);
});

test('a card title keeps the line limit its skin gives it', async () => {
  const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
  const card = { id: 'one', kind: 'movie', name: 'Coastal Anthology: Five Years of Driftwood', contextParts: [], genres: [] } as Partial<Card> as Card;
  for (const [width, lines] of [[390, 2], [1024, 1]] as const) {
    const cards: RNode[] = [];
    visit(resolveDocument(cinematicDoc, width).routes.library, repeat => { if (repeat.over === 'library.items') cards.push(repeat.item); });
    const compiler = compileCollectionCard(cards[0]!);
    if ('unsupported' in compiler) throw Error(compiler.unsupported);
    const drawn = compiler.bind('one', { index: 0, card }, { route: 'library', tv: false } as Env, {
      viewport: { width, height: 800, insets: { top: 0, bottom: 0, left: 0, right: 0 } }, image: uri => ({ uri }) });
    expect(drawn.rest.flatMap(command => command.kind === 'text' && command.text === card.name ? [command.lines] : [])).toContain(lines);
  }
});

test('a shelf reserves the lines its titles need, and a grid the most they may take', async () => {
  const { collectionCardHeight } = await import('../../src/collection/plan');
  const card = (text: string) => [{ kind: 'text' as const, parent: -1, style: { fontSize: 10, lineHeight: 12 }, text, lines: 2 }];
  expect(collectionCardHeight(card('Short'), 100, 1, true)).toBe(12);
  expect(collectionCardHeight(card('A much longer title'), 100, 1, true)).toBe(24);
  expect(collectionCardHeight(card('A title that would take three lines or more'), 100, 1, true)).toBe(24);
  expect(collectionCardHeight(card('海岸選集漂流木の五年間'), 100, 1, true)).toBe(24);
  expect(collectionCardHeight(card('Short'), 100, 1)).toBe(24);
});

test('the fixed track reserves every line of a caption that wraps', async () => {
  const { collectionCardHeight } = await import('../../src/collection/plan');
  const context = (width: number) => collectionCardHeight([
    { kind: 'box', parent: -1, style: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, columnGap: 22 } },
    { kind: 'box', parent: 0, style: { position: 'relative', maxWidth: '100%' } },
    { kind: 'text', parent: 1, style: { fontSize: 12, lineHeight: 15 }, text: 'Meridian Station' },
    { kind: 'box', parent: 0, style: { position: 'relative', maxWidth: '100%' } },
    { kind: 'text', parent: 3, style: { position: 'absolute', width: 22, fontSize: 12, lineHeight: 15 }, text: '·' },
    { kind: 'text', parent: 3, style: { fontSize: 12, lineHeight: 15 }, text: 'Season 1' },
    { kind: 'box', parent: 0, style: { position: 'relative', maxWidth: '100%' } },
    { kind: 'text', parent: 6, style: { fontSize: 12, lineHeight: 15 }, text: 'Episode 2' },
  ], width, 1);
  expect(context(400)).toBe(15);
  expect(context(160)).toBe(40);
  expect(context(90)).toBe(65);
});

test('the search plan keeps its React header and accesses a distant card by index', async () => {
  const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
  const doc = resolveDocument(cinematicDoc, 960);
  const base = doc.routes.library!;
  const templates: Extract<RNode, { kind: 'repeat' }>[] = [];
  visit(base, repeat => { if (repeat.over === 'library.items') templates.push(repeat); });
  const template = templates[0]!;
  const grid: RNode = { ...base, kind: 'box', when: [], base: { style: { display: 'grid', 'grid-template-columns': 'repeat(4, 1fr)' } },
    children: [{ ...template, over: 'search.titles', when: [], implicitLimit: true }], controlStates: false };
  const header: RNode = { ...grid, kind: 'text', text: 'Search', base: { style: {} } };
  const inactiveHeader: RNode = { ...header, when: [{ read: (_, env) => env.load, is: 'eq', value: 'loading', not: false }] };
  const section = { ...grid, children: [inactiveHeader, grid], base: { style: { 'padding-top': '26px', 'padding-bottom': '80px' } } };
  const route = { ...grid, children: [header, section], base: { style: {} } };
  const lookups: number[] = [];
  const card = (index: number) => ({
    id: `movie-${index}`, kind: 'movie', name: 'Movie', contextParts: [], genres: [],
  } as Partial<Card> as Card);
  const titles = new Proxy([] as Card[], {
    get(_, key) {
      if (key === 'length') return 20_000;
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        lookups.push(Number(key));
        return card(Number(key));
      }
      throw new Error('Search plan tried to enumerate the list');
    },
  });
  const env = { route: 'search', load: 'ready', tv: true, flags: [], query: 'movie',
    search: { titles: { state: 'ready', items: titles } } } as unknown as Env;
  const host = { doc, env, viewport: { width: 960, height: 540, insets: { top: 0, bottom: 0, left: 0, right: 0 } },
    nativeCollections: { NativeGrid: () => null, NativeRows: () => null },
    image: () => undefined, dispatch() {}, setQuery() {}, setFlag() {}, loadMore() {} };
  const plan = planCollection(route, { index: 0 }, host, ROOT_TEXT, 960, 1, true, false, true);
  expect(plan?.header).toEqual([header]);
  expect(plan?.insetTop).toBeGreaterThan(0);
  expect(plan?.lanes[0]?.lane.total).toBe(20_000);
  expect(plan?.lanes[0]?.bind(19_500)?.id).toBe('movie-19500:19500');
  expect(new Set(lookups)).toEqual(new Set([0, 19_500]));
});
