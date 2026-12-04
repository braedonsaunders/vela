import { expect, test } from 'bun:test';
import { resolveScreenDocument } from '../src/resolve/screen';
import { versionsAction } from '../src/resolve/vela-base/title';
import { compactHeroText, fitTitle, titleGridColumns, titleTextKind, TITLE_SCALE_FLOOR } from '../src/title-text';
import { accessor } from '../src/vocabulary';

const fit = (value: string, width: number, lines = 2, height?: number) => {
  const words = value.split(' ');
  return fitTitle({ words, widths: words.map(word => word.length * 10), space: 5, ellipsis: 10,
    width, lines, lineHeight: 20, height });
};

test('a heading uses both lines before reducing its font size', () => {
  expect(fit('Game Boy', 45)).toEqual({ text: 'Game\nBoy', scale: 1 });
  const title = fit('The Hunchback, Soul of Paris', 105);
  expect(title.text).toBe('The Hunchback,\nSoul of Paris');
  expect(title.scale).toBeGreaterThan(TITLE_SCALE_FLOOR);
  expect(title.scale).toBeLessThan(1);
});

test('a title uses the common floor before truncating at a whole word', () => {
  expect(fit('First EnormouslyLongWord', 55)).toEqual({ text: 'First…', scale: TITLE_SCALE_FLOOR });
  expect(fit('Game Boy', 70, 2, 16).scale).toBeLessThan(1);
  const heading = fit('The Hunchback, Soul of Paris', 93);
  expect(heading.text).toBe('The Hunchback,\nSoul of Paris');
  expect(heading.scale).toBeGreaterThanOrEqual(TITLE_SCALE_FLOOR);
});

test('large card text gets more room and keeps identifying words', () => {
  expect(titleGridColumns(2, 1, 390, 14)).toBe(2);
  expect(titleGridColumns(2, 2, 390, 14)).toBe(1);
  expect(titleGridColumns(1, 2, 390, 14)).toBe(1);
  expect(titleGridColumns(4, 2, 390, 14)).toBe(2);
  expect(titleGridColumns(4, 2, 600, 14)).toBe(3);
  expect(titleGridColumns(4, 3.1, 390, 14)).toBe(1);
  for (const volume of ['Vol. 1', 'Vol. 2']) {
    const label = fit(`4 in 1 Fun Pak ${volume}`, 79, 3);
    expect(label.text).toEndWith(volume);
  }
});

test('compact hero supporting copy yields before the heading and primary action', () => {
  const binding = (key: string) => ({ parts: [accessor(key)!] });
  expect(compactHeroText(binding('hero.factsLine'))).toEqual({ lines: 2 });
  expect(compactHeroText(binding('hero.summary'))).toEqual({ lines: 1 });
  expect(compactHeroText(binding('heroAct.reasonLabel'))).toEqual({ badge: true });
  expect(compactHeroText(binding('hero.name'))).toBeUndefined();
});

test('plugin pages use the shared rule for the page heading and item titles', () => {
  const title = '{src.system.name}';
  const { tree } = resolveScreenDocument({
    schema: 1, kind: 'screen', renderer: 19, screen: 'games', page: 'system', version: '1', title, presentation: 'page',
    sources: { system: { from: 'plugin', route: 'system' } },
    templates: { name: { type: 'text', text: '{arg.text}' } },
    tree: { type: 'sections', children: [
      { type: 'text', text: title, style: { 'line-clamp': '1' } },
      { type: 'grid', as: 'game', over: 'src.system.games', columns: 2, item: { type: 'box', children: [
        { type: 'use', template: 'name', with: { text: '{game.title}' } }, { type: 'text', text: '{game.year}' },
      ] } },
    ] },
  }, { width: 390 }, 'en', {});
  expect(tree).toMatchObject({ kind: 'sections', children: [
    { kind: 'text', titleText: 'hero' },
    { kind: 'grid', item: { kind: 'box', children: [{ titleText: 'card' }, { titleText: undefined }] } },
  ] });
});

test('the live monitor uses the hero rule only for the heading', () => {
  expect(titleTextKind('{tile.now}', 'heading', 2)).toBe('hero');
  expect(titleTextKind('{tile.now}')).toBeUndefined();
});

test('the Versions pill can grow and wrap the complete version label', () => {
  expect(versionsAction.style).toMatchObject({ 'min-height': '58px', 'flex-wrap': 'wrap' });
  expect(versionsAction.style?.height).toBeUndefined();
  const detail = versionsAction.children?.find(node => node.type === 'text' && node.text === '{detail.versionLabel}');
  expect(detail?.style).toMatchObject({ 'max-width': '100%', 'white-space': 'normal' });
  expect(detail?.style?.['line-clamp']).toBeUndefined();
});
