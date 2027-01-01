import { expect, test } from 'bun:test';
import { isRowCardFrame, rowCardAspect } from '../src/resolve/row-presentation';
import { fill, holds, resolveDocument, type RNode } from '../src/resolve';
import { luminance } from '../src/screen/colour';
import type { Ctx, Env } from '../src/vocabulary';
import type { Card, Row } from '@vela/core';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import broadcast from '@vela/protocol/fixtures/skins/broadcast/document';
import hubline from '@vela/protocol/fixtures/skins/hubline/document';
import index from '@vela/protocol/fixtures/skins/index/document';
import jellytwin from '@vela/protocol/fixtures/skins/jellytwin/document';
import kids from '@vela/protocol/fixtures/skins/kids/document';
import lateNight from '@vela/protocol/fixtures/skins/latenight/document';
import lounge from '@vela/protocol/fixtures/skins/lounge/document';
import prism from '@vela/protocol/fixtures/skins/prism/document';
import marquee from '@vela/protocol/fixtures/skins/marquee/document';
import mochi from '@vela/protocol/fixtures/skins/mochi/document';
import type { BoxNode } from '@vela/protocol/skin';

test('only supported row shapes override the skin aspect', () => {
  expect(['poster', 'landscape', 'square'].map(rowCardAspect)).toEqual(['2 / 3', '16 / 9', '1 / 1']);
  expect([undefined, '', 'round', 'unknown'].map(rowCardAspect)).toEqual([undefined, undefined, undefined, undefined]);
});

test('network tiles show one brand name and keep captions for square icons only', () => {
  const env = {} as Env;
  const name = 'Harbor TV';
  const skins = [cinematicDoc, broadcast, index, jellytwin, kids, lateNight, lounge, marquee, mochi];
  for (const { document, width } of skins.flatMap(document => [390, 1920].map(width => ({ document, width })))) {
    const tile = resolveDocument(document, width).networkTile;
    if (tile?.kind !== 'box') throw new Error('Expected a network tile');
    const art = tile.children.find(node => node.kind === 'box');
    const image = art?.children.find(node => node.kind === 'image');
    if (image?.fallback?.kind !== 'text') throw new Error('Expected a text wordmark fallback');

    for (const [logo, isWordmark, caption] of [
      ['', undefined, false],
      ['wordmark.png', true, false],
      ['older-wide-logo.png', undefined, false],
      ['provider-icon.jpg', false, true],
    ] as const) {
      const card = { id: 'harbor', kind: 'collection', name, logo, network: true, networkLogoIsWordmark: isWordmark } as Card;
      const ctx = { index: 0, card } satisfies Ctx;
      const captions = tile.children.filter(node => node.kind === 'text' && holds(node.when, ctx, env) && fill(node.text, ctx, env) === name);
      expect(captions).toHaveLength(caption ? 1 : 0);
      expect(holds(image.fallback.when, ctx, env)).toBe(!caption);
      expect(fill(tile.label, ctx, env)).toBe(`Open ${name}`);
    }
  }
});

test('lite ranked numerals retain their shape and have ink without a text shadow', () => {
  const card = { kind: 'movie' } as Card;
  const ctx = { index: 0, card, row: { items: [card], presentation: 'ranked', card: 'landscape' } as Row } satisfies Ctx;
  for (const width of [600, 960, 1920]) {
    const document = resolveDocument({
      ...cinematicDoc,
      routes: { ...cinematicDoc.routes, home: { type: 'use', template: 'velaRow' } },
    }, width);
    const env = { small: width < 640 } as Env;
    function rank(node: RNode): Extract<RNode, { kind: 'text' }> | undefined {
      if (!holds(node.when, ctx, env)) return undefined;
      if (node.kind === 'repeat') return rank(node.item);
      if (node.kind === 'box') return node.children.map(rank).find(Boolean);
      return node.kind === 'text' && fill(node.text, ctx, env) === '1' ? node : undefined;
    }
    const numeral = rank(document.routes.home!)!;
    const style = (lite: boolean) => numeral.states.find(s => holds(s.when, ctx, { ...env, lite }))?.layer.style ?? numeral.base.style;
    const full = style(false);
    const lite = style(true);
    expect(fill(lite['font-size'], ctx, env)).toBe(fill(full['font-size'], ctx, env));
    expect(fill(lite['margin-right'], ctx, env)).toBe(fill(full['margin-right'], ctx, env));
    const background = luminance(fill(full.color, ctx, env));
    const ink = luminance(fill(lite.color, ctx, env));
    expect((ink + 0.05) / (background + 0.05)).toBeGreaterThan(3);
  }
});

test('the frame can wrap an animated artwork layer, but decorative boxes keep their own ratio', () => {
  const style = { 'aspect-ratio': '2 / 3' };
  const frame: BoxNode = {
    type: 'box', style,
    children: [{ type: 'box', children: [{ type: 'image', src: '{card.poster}' }] }],
  };
  expect(isRowCardFrame(frame, style)).toBe(true);
  expect(isRowCardFrame(frame, {})).toBe(false);
  expect(isRowCardFrame({ ...frame, children: [{ type: 'image', src: '{card.logo}' }] }, style)).toBe(false);
});

test('only TV recommendations default standard episode progress shelves to landscape stills', () => {
  const document = resolveDocument({
    ...cinematicDoc,
    routes: { ...cinematicDoc.routes, home: { type: 'use', template: 'velaRow' }, live: { type: 'use', template: 'velaLibraryRow' } },
  }, 1440);
  const episode = { kind: 'episode', poster: 'poster.jpg', backdrop: 'still.jpg' } as Card;
  const row = { items: [episode], layout: 'standard', purpose: 'nextUp' } as Row;
  const library = { kind: 'shows', view: 'recommended' };
  function artwork(overrides: Partial<Row> = {}, route = 'library', page = library) {
    const env = { flags: [], route, load: 'ready', library: { view: page.view, model: { kind: page.kind } } } as unknown as Env;
    const ctx = { index: 0, card: episode, row: { ...row, ...overrides } } satisfies Ctx;
    const aspects: string[] = [];
    const sources: string[] = [];
    function visit(node: RNode) {
      if (!holds(node.when, ctx, env)) return;
      if (node.kind === 'repeat' && node.over === 'row.items') visit(node.item);
      if (node.kind === 'box') {
        const aspect = node.base.style['aspect-ratio'];
        if (aspect) aspects.push(fill(aspect, ctx, env));
        node.children.forEach(visit);
      }
      if (node.kind === 'image') sources.push(fill(node.src, ctx, env));
    }
    visit(route === 'home' ? document.routes.home! : document.routes.live!);
    return { aspects, sources };
  }

  const poster = { aspects: ['2 / 3'], sources: ['poster.jpg'] };
  const landscape = { aspects: ['16 / 9'], sources: ['still.jpg'] };
  expect(artwork()).toEqual(landscape);
  expect(artwork({ purpose: 'continue' })).toEqual(landscape);
  expect(artwork({}, 'home')).toEqual(poster);
  expect(artwork({}, 'library', { ...library, kind: 'movies' })).toEqual(poster);
  expect(artwork({}, 'library', { ...library, view: 'library' })).toEqual(poster);
  expect(artwork({ purpose: 'recentlyAdded' })).toEqual(poster);
  expect(artwork({ presentation: 'ranked' })).toEqual(poster);
  expect(artwork({ items: [episode, { ...episode, kind: 'movie' }] })).toEqual(poster);
  expect(artwork({ card: 'poster' })).toEqual(poster);
  expect(artwork({ layout: 'tiles' })).toEqual({ aspects: ['1 / 1'], sources: ['poster.jpg'] });
});

test('a name written over the picture stays away from a wide picture that has the title on it', () => {
  const document = resolveDocument(hubline, 1440);
  function names(card: Partial<Card>, shape: Row['card'] = 'landscape') {
    const ctx = { index: 0, card: { id: 'harbor', kind: 'movie', name: 'Harbor', poster: '', backdrop: '', ...card } as Card, row: { items: [], card: shape } as unknown as Row } satisfies Ctx;
    const env = { flags: [] } as unknown as Env, found: string[] = [];
    function visit(node: RNode) {
      if (!holds(node.when, ctx, env)) return;
      if (node.kind === 'repeat' && ['home.rows', 'row.items'].includes(node.over)) visit(node.item);
      if (node.kind === 'text' && fill(node.text, ctx, env) === 'Harbor') found.push('Harbor');
      if (node.kind === 'box') node.children.forEach(visit);
    }
    visit(document.routes.home!);
    return found;
  }
  expect(names({ backdrop: 'wide.jpg', backdropTitled: true })).toEqual([]);
  expect(names({ backdrop: 'wide.jpg' })).toEqual(['Harbor']);
  expect(names({ backdropTitled: true })).toEqual(['Harbor']);
  // A poster has the title on it; an album cover, a square crop and a card without a poster keep the name.
  expect(names({ poster: 'tall.jpg', backdrop: 'wide.jpg' }, 'poster')).toEqual([]);
  expect(names({ backdrop: 'wide.jpg' }, 'poster')).toEqual(['Harbor']);
  expect(names({ poster: 'cover.jpg', shape: 'square' }, 'poster')).toEqual(['Harbor']);
  expect(names({ poster: 'tall.jpg', backdrop: 'wide.jpg' }, 'square')).toEqual(['Harbor']);
});

test('skins with wide cards draw the poster first in a row set to tall or square cards', () => {
  const both = { poster: 'tall.jpg', backdrop: 'wide.jpg' };
  for (const skin of [hubline, prism]) {
    const document = resolveDocument(skin, 1440);
    const drawn = (shape: Row['card'], art: Partial<Card>) => {
      const ctx = { index: 0, card: { id: 'harbor', kind: 'movie', name: 'Harbor', poster: '', backdrop: '', ...art } as Card, row: { items: [], card: shape } as unknown as Row } satisfies Ctx;
      const env = { flags: [], route: 'home', load: 'ready' } as unknown as Env, found: string[] = [];
      function visit(node: RNode) {
        if (!holds(node.when, ctx, env)) return;
        if (node.kind === 'repeat' && ['home.rows', 'row.items'].includes(node.over)) visit(node.item);
        if (node.kind === 'image' && /^(tall|wide)/.test(fill(node.src, ctx, env))) found.push(fill(node.src, ctx, env));
        if (node.kind === 'box') node.children.forEach(visit);
      }
      visit(document.routes.home!);
      return found;
    };
    for (const shape of ['poster', 'square'] as const) {
      expect(drawn(shape, both)).toEqual(['tall.jpg']);
      expect(drawn(shape, { backdrop: 'wide.jpg' })).toEqual(['wide.jpg']);
    }
    for (const shape of ['landscape', undefined] as const) {
      expect(drawn(shape, both)).toEqual(['wide.jpg']);
      expect(drawn(shape, { poster: 'tall.jpg' })).toEqual(['tall.jpg']);
    }
  }
});
