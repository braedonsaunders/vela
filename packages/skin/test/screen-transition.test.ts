import { expect, test } from 'bun:test';
import { createElement } from 'react';
import sports from '@vela/protocol/fixtures/screens/sports/index.json';
import type { ScreenDocument } from '@vela/protocol/screen';
import type { TabsNode } from '@vela/protocol/skin';
import { fill, screenNodeReads } from '../src/resolve';
import { resolveScreenDocument } from '../src/resolve/screen';
import { pageFocusTarget } from '../src/route-focus-policy';
import { screenItems, screenRoot } from '../src/screen/items';
import { failedScreenSources, failedSections, hasChoiceControls, hasVisibleRetry, heldChoiceControls, heldSourceConditions, sectionContent, sectionKeepsRows, sectionVisibility } from '../src/screen/transition';
import type { Ctx, Env } from '../src/vocabulary';
import { resolveActiveTabValue, shelfFocusPadding } from '../src/blocks/layout-math';
import { allowsScreenActivation } from '../src/screen/opening-activation';
import { pathValue } from '../src/screen/holes';
import { pickerWaitsForRow, screenSource, type ScreenScope } from '../src/screen/scope';

test('a picker keeps its choices while the dependent row waits for the selected parameter', () => {
  const old = { choices: ['Monday', 'Tuesday'], games: ['Monday game'] };
  const scope: ScreenScope = {
    page: { href: '', key: '', params: { date: 'Tuesday' }, sources: { schedule: old, viewer: 'viewer' },
      pending: { schedule: true }, changing: ['schedule'], errors: {}, load: 'ready', rev: 1 },
    record: () => undefined, items: {}, state: {},
  };
  expect(screenSource(scope, 'schedule')).toBeUndefined();
  expect(screenSource(scope, 'viewer')).toBe('viewer');
  expect(screenSource({ ...scope, pickerSource: 'schedule' }, 'schedule')).toBe(old);
  expect(pickerWaitsForRow(scope, 'date', 'src.schedule.choices')).toBe(true);
  expect(resolveActiveTabValue({ paramValue: scope.page.params.date, defaultValue: 'Monday',
    hasAllOption: false, optionValues: old.choices })).toBe('Tuesday');
  expect(pickerWaitsForRow(scope, 'league', 'src.leagues.choices')).toBe(false);
  const next = { ...scope, page: { ...scope.page, pending: {}, changing: [],
    sources: { schedule: { games: ['Tuesday game'] } } } };
  expect(screenSource(next, 'schedule')).toEqual({ games: ['Tuesday game'] });
  expect(pickerWaitsForRow(next, 'date', 'src.schedule.choices')).toBe(false);
});

test('Sports retains old schedule cards and the selected day while unrelated sections stay shown', () => {
  const tree = resolveScreenDocument(sports as ScreenDocument, { width: 1000 }, 'en', {}).tree;
  if (tree.kind !== 'sections') throw new Error('Expected Sports sections');
  const schedule = tree.children.find(node => node.id === 'schedule')!;
  const leagues = tree.children.find(node => node.id === 'leagues')!;
  const old = { date: '2026-12-01', days: [], events: ['old game'] };
  const ctx = screenRoot({
    href: '', key: '', params: { date: '2026-12-02' },
    sources: { leagues: { leagues: [] }, schedule: old }, pending: { schedule: true },
    changing: ['schedule'], errors: {}, load: 'ready', rev: 1,
  }, () => undefined);
  const env = { width: 1000 } as Env;
  const held = heldSourceConditions(ctx);
  expect(sectionVisibility(schedule, ctx, env, held)).toBe('held');
  expect(sectionKeepsRows(schedule, held)).toBe(true);
  expect(sectionVisibility(leagues, ctx, env, held)).toBe('shown');
  expect(sectionKeepsRows(leagues, held)).toBe(false);
  expect(screenSource(held?.screen, 'schedule')).toBe(old);
  expect(pathValue('src.schedule.$pending', { strings: {}, args: {}, aliases: new Set(), page: '' })(held!, env)).toBe(false);
  expect(pickerWaitsForRow(held?.screen, 'date', 'src.schedule.days')).toBe(true);
  expect(held?.screen?.page.params.date).toBe('2026-12-02');
});

test('a shelf with authored horizontal-only padding still clears the vertical ring', () => {
  expect(shelfFocusPadding({ paddingVertical: 0, paddingBottom: 16 }, 8)).toEqual({ paddingTop: 8, paddingBottom: 16 });
});

test('a remote opening press and repeat cannot activate the destination', () => {
  expect(allowsScreenActivation(1000, 1000, -Infinity)).toBe(false);
  expect(allowsScreenActivation(1280, 1000, -Infinity)).toBe(false);
  expect(allowsScreenActivation(1600, 1000, 1590)).toBe(false);
  expect(allowsScreenActivation(1600, 1000, -Infinity)).toBe(true);
});

test('a held section keeps its control element in the same slot and hides its old rows', () => {
  const before = sectionFixture();
  const { env, full, empty, ctx, pending } = before;
  expect(sectionVisibility(full, ctx, env, undefined)).toBe('shown');
  expect(sectionVisibility(full, pending, env, heldSourceConditions(pending))).toBe('held');
  expect(sectionVisibility(empty, pending, env, heldSourceConditions(pending))).toBe('hidden');
  expect(hasChoiceControls(full)).toBe(true);
  expect(heldChoiceControls(full, pending, env)).toBe(true);
  expect(screenSource(pending.screen, 'results')).toBeUndefined();
  const section = createElement('section', { key: 'content' }, createElement('button', { key: 'picker-b' }));
  const placeholder = createElement('div', { key: 'loading', role: 'progressbar' });
  expect(sectionContent(section, placeholder, false, true)).toEqual([section, null]);
  expect(sectionContent(section, placeholder, true, true)[0]).toBe(section);
  expect(sectionContent(section, placeholder, true, true)[1]).toBe(placeholder);
  expect(sectionContent(section, placeholder, false, true)[0]).toBe(section);
  expect(sectionContent(section, placeholder, true, false)).toEqual([null, placeholder]);
});

test('the empty answer reveals a different section whose picker restores focus by identity', () => {
  const { env, full, empty, ctx, answered } = sectionFixture();
  expect(sectionVisibility(full, answered, env, undefined)).toBe('hidden');
  expect(sectionVisibility(empty, answered, env, undefined)).toBe('shown');
  const chipId = (section: typeof full, scope: Ctx) => {
    const picker = section.children[0]!;
    if (picker.kind !== 'tabs') throw new Error('Expected a picker');
    const item = screenItems(picker.items, scope, env)[1]!;
    return fill(picker.chip.testId, item, env);
  };
  const origin = { id: chipId(full, ctx), section: {}, index: 1 };
  const controls = new Map([
    ['header', { id: 'filter', section: {}, index: 0 }],
    ['new-chip', { id: chipId(empty, answered), section: {}, index: 1 }],
  ]);
  expect(origin.id).toBe('picker-b');
  expect(pageFocusTarget('old-chip', origin, controls, false)).toBe('new-chip');
  expect(pageFocusTarget('old-chip', origin, controls, true)).toBeUndefined();
});

function sectionFixture() {
  const picker: TabsNode = {
    type: 'tabs', over: 'src.options', as: 'option', value: '{option.id}', label: '{option.id}',
    bind: { param: 'choice' }, testId: 'picker-{option.id}',
  };
  const document: ScreenDocument = {
    schema: 1, kind: 'screen', screen: 'fixture', page: 'index', version: '1', title: 'Fixture',
    renderer: 19, presentation: 'section', sources: {}, tree: {
      type: 'sections', children: [
        { type: 'box', when: [{ test: 'src.results.rows.0' }], children: [picker] },
        { type: 'box', when: [{ test: 'src.results.rows.0', not: true }], children: [picker] },
      ],
    },
  };
  const tree = resolveScreenDocument(document, { width: 1000 }, 'en', {}).tree;
  if (tree.kind !== 'sections') throw new Error('Expected sections');
  const [full, empty] = tree.children;
  if (full?.kind !== 'box' || empty?.kind !== 'box') throw new Error('Expected section boxes');
  const env = { width: 1000 } as Env;
  const page = {
    href: '', key: '', params: { choice: 'a' }, sources: { results: { rows: ['a-row'] }, options: [{ id: 'a' }, { id: 'b' }] },
    pending: {}, errors: {}, load: 'ready' as const, rev: 1,
  };
  const ctx = screenRoot(page, () => undefined);
  const pending = screenRoot({ ...page, params: { choice: 'b' }, pending: { results: true }, changing: ['results'] }, () => undefined);
  const answered = screenRoot({ ...page, params: { choice: 'b' }, sources: { ...page.sources, results: { rows: [] } } }, () => undefined);
  return { env, full, empty, ctx, pending, answered };
}


test('a timed-out choice shows its empty branch and retry while another source is loading', () => {
  const { env, full, empty, pending } = sectionFixture();
  const screen = pending.screen!;
  const page = { ...screen.page, changing: ['results', 'other'], pending: { other: true },
    errors: { results: 'timeout', other: 'timeout' } };
  const failed = { ...pending, screen: { ...screen, page } };
  const held = heldSourceConditions(failed);
  expect(screenSource(held?.screen, 'results')).toBeUndefined();
  expect(sectionVisibility(full, failed, env, held)).toBe('hidden');
  expect(sectionVisibility(empty, failed, env, held)).toBe('shown');
  expect(failedScreenSources(page)).toEqual(['results']);
  expect(failedScreenSources(page, true)).toEqual(['results', 'other']);
});


test('an unconditional dependent section retains its rows without dimming unrelated sections', () => {
  const { env, full, pending } = sectionFixture();
  const section = { ...full, when: [] };
  screenNodeReads.set(section, new Set(['results']));
  expect(sectionVisibility(section, pending, env, heldSourceConditions(pending))).toBe('held');
  const unrelated = { ...section };
  screenNodeReads.set(unrelated, new Set(['viewer']));
  expect(sectionVisibility(unrelated, pending, env, heldSourceConditions(pending))).toBe('shown');
});

test('a page drawing its own retry needs no second one, and one behind a false condition does not count', () => {
  const { env, full, empty, ctx } = sectionFixture();
  const retry = { ...full, when: [], press: { action: 'retry' } } as typeof full;
  const tree = (child: typeof full) => ({ ...full, when: [], children: [child] }) as typeof full;
  expect(hasVisibleRetry(tree(retry), ctx, env)).toBe(true);
  expect(hasVisibleRetry(tree({ ...retry, when: empty.when } as typeof full), ctx, env)).toBe(false);
  expect(hasVisibleRetry(tree(full), ctx, env)).toBe(false);
});

test('a failed choice offers its retry in its own section, once, and never beside the document\'s own', () => {
  const { env, full, empty, ctx, pending } = sectionFixture();
  const page = { ...pending.screen!.page, pending: {}, errors: { results: 'timeout' } };
  const failed = { ...pending, screen: { ...pending.screen!, page } };
  expect([...failedSections([full, empty], failed, env)]).toEqual([[empty, ['results']]]);
  expect([...failedSections([full], failed, env)]).toEqual([[full, ['results']]]);
  expect(failedSections([full, empty], ctx, env).size).toBe(0);
  const own = { ...empty, children: [{ ...empty, when: [], press: { action: 'retry' } }] } as typeof empty;
  screenNodeReads.set(own, new Set(['results']));
  expect(failedSections([own], failed, env).size).toBe(0);
  // A source that never answered leaves a hidden optional section hidden.
  const optional = { ...failed, screen: { ...failed.screen, page: { ...page, changing: [], sources: {} } } };
  expect([...failedSections([full], optional, env)]).toEqual([]);
});
