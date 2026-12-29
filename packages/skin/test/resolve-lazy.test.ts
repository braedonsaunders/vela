// A lazily resolved document (the app's cold start) draws every route as the eager one does, resolving
// only home, the shell and the library switch until another route is first read.
import { expect, test } from 'bun:test';
import { prepareDocument, resolveDocument } from '../src/resolve';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import marquee from '@vela/protocol/fixtures/skins/marquee/document';
import type { SkinDocument } from '@vela/protocol/skin';

/** A resolved tree as comparable text: compiled templates are functions, compared by their source. */
const shape = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'function' ? `fn:${String(v)}` : v instanceof Set ? [...v] : v));

for (const doc of [cinematicDoc, marquee] as SkinDocument[]) {
  test(`${doc.id}: every lazy route and the media title equal the eager ones`, () => {
    const eager = resolveDocument(doc, 1920, 'en');
    const lazy = resolveDocument(doc, 1920, 'en', undefined, { lazy: true });
    expect(Object.keys(lazy.routes).sort()).toEqual(Object.keys(eager.routes).sort());
    expect(shape(lazy.shell)).toBe(shape(eager.shell));
    expect(shape(lazy.routes.home)).toBe(shape(eager.routes.home));
    for (const name of Object.keys(eager.routes) as (keyof typeof eager.routes)[]) expect(shape(lazy.routes[name])).toBe(shape(eager.routes[name]));
    expect(shape(lazy.mediaTitle)).toBe(shape(eager.mediaTitle));
    expect(shape(lazy.mediaTitleSlot)).toBe(shape(eager.mediaTitleSlot));
    expect([...lazy.unsupported].sort()).toEqual([...eager.unsupported].sort());
  });

  test(`${doc.id}: a prepared detail resolves at the new width without drawing the other routes`, () => {
    const resize = prepareDocument(doc, 'en', undefined, { lazy: true });
    const wide = resize(1280);
    expect(wide.seriesTitle).toBeDefined();
    const small = resize(390);
    const expected = resolveDocument(doc, 390);
    expect(shape(small.seriesTitle)).toBe(shape(expected.seriesTitle));
    expect(shape(small.routes.title)).toBe(shape(expected.routes.title));
    expect(shape(small.routes.person)).toBe(shape(expected.routes.person));
  });
}

test('a lazy route is resolved once, when first read', () => {
  const lazy = resolveDocument(cinematicDoc as SkinDocument, 1920, 'en', undefined, { lazy: true });
  const first = lazy.routes.title;
  expect(first).toBeDefined();
  expect(lazy.routes.title).toBe(first);
});

test('eager viewport validation reuses compiled styles without losing responsive values', () => {
  const node = { type: 'text', text: 'Progress', style: { width: '{card.progressPct}%' },
    small: { 'font-size': '16px' }, wide: { 'font-size': '24px' } } as const;
  const doc = {
    ...cinematicDoc,
    slots: { ...cinematicDoc.slots, home: { type: 'box', children: [node, { ...node }] } },
  } as SkinDocument;
  const resolve = prepareDocument(doc);
  const small = resolve(390).routes.home;
  const wide = resolve(1920).routes.home;
  if (small?.kind !== 'box' || wide?.kind !== 'box') throw new Error('Expected the Home box');
  const smallText = small.children[0]!;
  const wideText = wide.children[0]!;
  expect(smallText.base.style['font-size']).toBe('16px');
  expect(wideText.base.style['font-size']).toBe('24px');
  expect(wideText.base.style.width).toBe(smallText.base.style.width);
  expect(wideText.base.style.width).toBe(wide.children[1]!.base.style.width);
});

test('a lazy route that cannot be resolved is left out, not thrown at its reader', () => {
  const broken = { ...cinematicDoc, routes: { ...(cinematicDoc as SkinDocument).routes, search: { type: 'use', template: 'nope' } } } as SkinDocument;
  expect(() => resolveDocument(broken, 1920, 'en')).toThrow('Unknown template nope');
  const lazy = resolveDocument(broken, 1920, 'en', undefined, { lazy: true });
  const warn = console.warn;
  console.warn = () => {};
  try { expect(lazy.routes.search).toBeUndefined(); } finally { console.warn = warn; }
  expect(lazy.routes.home).toBeDefined();
});

test('resizing retains the compiled nodes whose width predicates still match', () => {
  const doc = {
    ...cinematicDoc,
    slots: { ...cinematicDoc.slots, home: {
      type: 'box', children: [
        { type: 'text', text: 'unchanged' },
        { type: 'text', text: 'responsive', style: { 'font-size': '24px' }, small: { 'font-size': '18px' } },
        { type: 'text', text: 'custom', above: { 750: { 'font-size': '36px' } } },
      ],
    } },
  } as SkinDocument;
  const resize = prepareDocument(doc, 'en', undefined, { lazy: true });
  const initial = resize(390).routes.home;
  const middle = resize(740).routes.home;
  const wide = resize(800).routes.home;
  expect(resize(410).routes.home).toBe(initial);
  expect(resize(380).routes.home).toBe(initial);
  if (initial?.kind !== 'box' || middle?.kind !== 'box' || wide?.kind !== 'box') throw new Error('Expected the Home box');
  expect(middle.children[0]).toBe(initial.children[0]);
  expect(middle.children[1]).not.toBe(initial.children[1]);
  expect(middle.children[2]).toBe(initial.children[2]);
  expect(wide.children[1]).toBe(middle.children[1]);
  expect(wide.children[2]).not.toBe(middle.children[2]);
  expect(shape(wide)).toBe(shape(resolveDocument(doc, 800).routes.home));
});
