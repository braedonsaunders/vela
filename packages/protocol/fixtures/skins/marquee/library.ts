// Library pages: the sticky toolbar of filters, then the titles as a grid or a list.
import type { Condition, Node, Style } from '../../../skin';
import { sans, gutter, gutterSmall, is, set, unset, glyph, round, secondary, label, oneLine } from './look';
import { block, progress, tri, card, spinner, posterArt, watched } from './cards';
import { empty } from './home';

// Browsing a library: a sticky toolbar of one row, then the titles in server order.
export const gridCard: Node = {
  ...card,
  style: { ...card.style, width: '100%' },
  small: { ...card.small, width: '100%' },
};
const posterMin = { normal: '128px', small: '104px' };
const libraryGrid = (rowGap: string, rowGapSmall: string): Style => ({
  display: 'grid',
  'grid-template-columns': `repeat(auto-fill, minmax(${posterMin.normal}, 1fr))`,
  'column-gap': '20px',
  'row-gap': rowGap,
  padding: '24px 40px',
});
const libraryGridSmall = (rowGap: string): Style => ({
  'grid-template-columns': `repeat(auto-fill, minmax(${posterMin.small}, 1fr))`,
  'column-gap': '12px',
  'row-gap': rowGap,
  padding: '16px 14px',
});
const viewButton = (list: boolean): Node => {
  const lit: Condition = { test: 'flag:list', not: !list };
  return {
    type: 'box',
    press: { action: list ? 'open' : 'close', arg: 'list' },
    label: list ? '{s:listView}' : '{s:gridView}',
    a11y: { pressed: [lit] },
    ...round(36),
    style: { ...round(36).style, color: '$ink-dim' },
    // A phone has room for the other view only.
    states: [{ when: [lit, { test: 'env.width', is: 'lt', value: '640' }], style: { display: 'none' } },
      { when: [lit], style: { ...round(36).style, color: '$amber' } }],
    children: [glyph(list ? 'rows' : 'grid', 20)],
  } as Node;
};
// One row: the views, search, filters and sort, then grid or list. The sidebar names the library.
const libraryToolbar: Node = {
  type: 'box',
  style: {
    position: 'sticky',
    top: '0px',
    'z-index': '5',
    display: 'flex',
    'flex-direction': 'row',
    'align-items': 'center',
    'background-color': '$page',
    'border-style': 'solid',
    'border-width': '0px',
    'border-bottom-width': '1px',
    'border-bottom-color': '$line',
    'flex-shrink': '0',
    'padding-right': gutter['padding-right'],
  } as Style,
  small: { 'padding-right': gutterSmall['padding-right'] } as Style,
  children: [
    { type: 'text', text: '{library.name}', role: 'heading', level: 1, style: { position: 'absolute', width: '1px', height: '1px', opacity: '0' } },
    { type: 'box', style: { flex: '1', 'min-width': '0px' }, children: [{ type: 'use', template: 'velaLibraryViews' }] },
    spinner(18, {
      when: [set('env.libraryLoading'), { test: 'library.itemCount', is: 'gt', value: '0' }],
    }),
    {
      type: 'box',
      role: 'group',
      label: '{s:view}',
      // The shared toolbar ends in the page gutter; the switch belongs beside its last button.
      style: { display: 'flex', 'flex-direction': 'row', gap: '2px', 'flex-shrink': '0', 'margin-left': '-28px' },
      small: { 'margin-left': '-6px' },
      children: [viewButton(false), viewButton(true)],
    },
  ],
};
// The list view: one title per row with columns.
const listCell = (text: string, w: string, extra: Style = {}): Node => ({
  type: 'text',
  text,
  style: { width: w, 'flex-shrink': '0', 'font-size': '14px', color: '$ink-dim', ...extra },
  small: { display: 'none' },
});
const listRow: Node = {
  type: 'box',
  role: 'listitem',
  press: { action: 'select', arg: '{card.kindId}' },
  label: '{card.label}',
  testId: 'title-{card.id}',
  style: {
    position: 'relative',
    outline: 'auto',
    display: 'flex',
    'flex-direction': 'row',
    gap: '16px',
    'align-items': 'center',
    'box-sizing': 'border-box',
    width: '100%',
    padding: '8px 12px',
    'border-style': 'solid',
    'border-width': '0px',
    'border-bottom-width': '1px',
    'border-bottom-color': '$line',
    color: '$ink',
  } as Style,
  hover: { 'background-color': '$hover' },
  focus: { 'box-shadow': 'inset 0px 0px 0px 2px $amber' },
  children: [
    { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } },
    {
      type: 'box',
      style: {
        position: 'relative',
        width: '40px',
        height: '60px',
        'flex-shrink': '0',
        'border-radius': '3px',
        'overflow-x': 'hidden',
        'overflow-y': 'hidden',
        'background-color': '$raised',
      },
      children: [
        ...posterArt,
        { type: 'box', when: [set('card.unwatched')], style: tri(12) },
        watched(18),
        progress(3, '{card.progressPct}', [set('card.hasProgress')]),
      ],
    },
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'column', flex: '1', 'min-width': '0px', gap: '2px' },
      children: [
        {
          type: 'text',
          text: '{card.name}',
          style: { 'font-size': '15px', 'font-weight': '600', ...oneLine },
        },
        {
          type: 'text',
          when: [set('env.small')],
          text: '{card.facts}',
          style: { 'font-size': '13px', color: '$ink-faint', ...oneLine },
        },
      ],
    },
    listCell('{card.yearLabel}', '64px', { 'font-variant-numeric': 'tabular-nums' }),
    listCell('{card.rating}', '72px'),
    listCell('{card.genresComma}', '200px', oneLine),
  ],
};
const titleList: Node = {
  type: 'box',
  role: 'list',
  style: { display: 'flex', 'flex-direction': 'column', padding: '12px 28px' },
  small: { padding: '8px 0px' },
  children: [
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'row', gap: '16px', padding: '8px 12px', ...label },
      small: { display: 'none' },
      children: [
        { type: 'box', style: { width: '40px', 'flex-shrink': '0' } },
        { type: 'text', text: '{s:titleColumn}', style: { flex: '1' } },
        { type: 'text', text: '{s:year}', style: { width: '64px', 'flex-shrink': '0' } },
        { type: 'text', text: '{s:ratingColumn}', style: { width: '72px', 'flex-shrink': '0' } },
        { type: 'text', text: '{s:genresColumn}', style: { width: '200px', 'flex-shrink': '0' } },
      ],
    },
    { type: 'repeat', over: 'library.items', item: listRow },
  ],
};
const libraryItems: Node = {
  type: 'box',
  when: [{ test: 'library.itemCount', is: 'gt', value: '0' }],
  style: { display: 'flex', 'flex-direction': 'column', opacity: '1', transition: 'opacity 160ms linear' },
  states: [
    {
      when: [set('env.libraryLoading')],
      style: {
        display: 'flex',
        'flex-direction': 'column',
        opacity: '0.6',
        transition: 'opacity 160ms linear',
      },
    },
  ],
  children: [
    { ...titleList, when: [set('flag:list')] },
    {
      type: 'box',
      when: [unset('flag:list')],
      style: libraryGrid('28px', '18px'),
      small: libraryGridSmall('18px'),
      children: [{ type: 'repeat', over: 'library.items', item: { type: 'use', template: 'gridCard' } }],
    },
    {
      type: 'box',
      when: [set('library.more')],
      style: { display: 'flex', 'flex-direction': 'row', 'justify-content': 'center', 'padding-top': '16px' },
      children: [
        spinner(28, { when: [set('env.libraryMoreLoading')] }),
        {
          type: 'box',
          when: [unset('env.libraryMoreLoading')],
          press: { action: 'libraryMore' },
          label: '{s:loadMore}',
          ...secondary(40, '0px 22px'),
          children: [{ type: 'text', text: '{s:loadMore}', style: { 'font-size': '14px' } }],
        },
      ],
    },
  ],
};
export const libraryRoute: Node = {
  type: 'box',
  style: {
    position: 'relative',
    display: 'flex',
    'flex-direction': 'column',
    'padding-bottom': '60px',
    'background-color': '$page',
    color: '$ink',
    'font-family': sans,
  },
  children: [
    libraryToolbar,
    { type: 'use', template: 'velaLibraryAlternative' },
    // Waiting for the first titles: the grid in outline.
    {
      type: 'box',
      when: [is('library.view', 'library'), set('env.libraryLoading'), is('library.itemCount', '0')],
      role: 'status',
      label: '{s:findingTitles}',
      style: { ...libraryGrid('20px', '12px'), gap: '20px' },
      small: { ...libraryGridSmall('12px'), gap: '12px' },
      children: Array.from({ length: 12 }, (): Node => ({
        type: 'box',
        style: { 'aspect-ratio': '2 / 3', display: 'flex' },
        children: [block('100%', '100%', 4)],
      })),
    },
    {
      type: 'box',
      when: [is('library.view', 'library'), unset('env.libraryLoading'), is('library.itemCount', '0')],
      style: { display: 'flex', 'flex-direction': 'column', gap: '14px', 'align-items': 'center' },
      children: [empty('filter', '{s:libraryEmpty}', '{s:libraryEmptyHint}')],
    },
    { ...libraryItems, when: [is('library.view', 'library'), ...(libraryItems.when ?? [])] } as Node,
  ],
};
