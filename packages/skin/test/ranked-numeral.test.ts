import { expect, test } from 'bun:test';
import { row, shelfRow, tileRow, wideRow } from '../src/resolve/vela-base/cards';
import type { Node } from '@vela/protocol/skin';

function numerals(node: Node): Extract<Node, { type: 'text' }>[] {
  if (node.type === 'text') return node.text === '{index.label}' ? [node] : [];
  const kids = [...('children' in node && node.children ? node.children : []), ...('item' in node && node.item ? [node.item as Node] : [])];
  return kids.flatMap(numerals);
}

test('a phone draws the Top 10 numeral against the artwork, not the captioned card', () => {
  // Small art heights: poster 112 x 168, tile 112 x 112, landscape 220 x 123.75. The numeral is
  // 1.12 of the art's height between paddings of 0.08 of it, so its ink stays on the art and in
  // its own box. Any other card template is sized as the poster.
  for (const [shelf, size, margin, pad] of [[row, '188px', '-25px', '13px'], [tileRow, '125px', '-17px', '9px'], [wideRow, '139px', '-19px', '10px'], [shelfRow(true, 'customCard'), '188px', '-25px', '13px']] as const) {
    const found = numerals(shelf);
    expect(found).toHaveLength(4); // 1-9 and 10, in the plain and the ranked shelf
    for (const numeral of found) {
      expect(numeral.small).toMatchObject({ 'align-self': 'flex-start', 'font-size': size, 'margin-right': margin, 'padding-top': pad, 'padding-bottom': pad });
    }
  }
});

test('a wide screen and a TV keep the tall numeral for posters and fit it to lower art', () => {
  const tall = { 'font-size': '348px', 'padding-bottom': '52px', 'margin-right': '-50px' };
  // 1.12 of the art's height: a landscape card is 240 to 380 px wide, a tile 150 to 232.
  const landscape = 'clamp(151px, 12.60vw, 239px)', tile = 'clamp(168px, 13.89vw, 260px)';
  for (const [shelf, style] of [[row, tall], [shelfRow(true, 'customCard'), tall], [wideRow, { 'font-size': landscape, 'align-self': 'flex-start' }],
    [tileRow, { 'font-size': tile, 'align-self': 'flex-start' }]] as const)
    for (const numeral of numerals(shelf)) expect(numeral.style).toMatchObject(style);
  // The same poster row told to draw wide cards: they keep the poster's width, so the numeral is lower still.
  for (const numeral of numerals(row)) {
    const large = (card: string) => numeral.states?.filter(state => state.when.some(test => test.test === 'row.card' && test.value === card)
      && state.when.some(test => test.not) && !state.when.some(test => test.test === 'env.lite'));
    expect(large('poster')).toEqual([]);
    expect(large('landscape')).toMatchObject([{ style: { 'font-size': 'clamp(95px, 7.81vw, 146px)', 'align-self': 'flex-start' } }]);
    expect(large('square')).toMatchObject([{ style: { 'font-size': tile } }]);
  }
});
