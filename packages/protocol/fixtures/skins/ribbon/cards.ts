import { stationHeartNodes } from '../station';
import type { Node, Style } from '../../../skin';
import { column, fill, icon, is, off, ring, row, set } from './look';

const picture = (wide: boolean): Node => {
  const aspect = wide ? '16 / 9' : '2 / 3';
  const art: Style = {
    position: 'relative', width: '100%', 'aspect-ratio': aspect, 'border-radius': '7px',
    'overflow-x': 'hidden', 'overflow-y': 'hidden', 'background-color': '$ui.raised',
  };
  const image: Style = { ...fill, width: '100%', height: '100%', 'object-fit': 'cover' };
  const primary = wide ? 'card.backdrop' : 'card.poster';
  const fallback = wide ? 'card.poster' : 'card.backdrop';
  return {
    type: 'box', group: true, controlStates: false, testId: 'title-{card.id}',
    label: '{card.label}', press: { action: 'select', arg: '{card.kindId}' },
    style: { ...column, position: 'relative', 'flex-shrink': '0', width: wide ? 'clamp(220px, 18vw, 340px)' : '150px', outline: 'none' },
    small: { width: wide ? '190px' : '106px' },
    children: [
      { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } },
      {
        type: 'box', style: art, groupFocus: ring,
        states: [{
          when: [off('env.still'), off('env.lite'), off('env.small')], style: { transition: 'scale 180ms ease-out' },
          groupFocus: { ...ring, scale: '1.04' }, groupHover: { scale: '1.04' },
        }],
        children: [
          { type: 'image', src: '{' + primary + '}', alt: '', when: [set(primary)], style: image },
          { type: 'image', src: '{' + fallback + '}', alt: '', when: [off(primary), set(fallback)], style: image },
          { type: 'text', when: [off(primary), off(fallback)], text: '{card.name}', style: { padding: '14px', 'font-weight': '700', 'line-clamp': '3' } },
          {
            type: 'box', when: [set('card.played')], a11y: { hidden: true },
            style: { ...row, position: 'absolute', top: '6px', right: '6px', width: '24px', height: '24px',
              'justify-content': 'center', 'border-radius': '12px', 'background-color': '$ui.accent' },
            children: [icon('checkmark', 16)],
          },
          ...stationHeartNodes({ top: '6px', left: '6px', width: '28px', height: '28px' }),
          { type: 'widget', widget: 'cardPreview', when: [set('row.previewOnFocus'), off('env.lite'), off('env.still')],
            params: { artHeightPerWidth: wide ? '0.5625' : '1.5' }, style: { ...fill, 'pointer-events': 'none' } },
          {
            type: 'box', when: [set('card.hasProgress')],
            // A poster's bar lies on its edge: servers print ratings and labels just above its foot.
            style: { position: 'absolute', ...(wide ? { bottom: '6px', left: '8%', right: '8%' } : { bottom: '0px', left: '0px', right: '0px' }), height: '4px', 'background-color': '#ffffff66' },
            children: [{ type: 'box', style: { width: '{card.progressPct}%', height: '4px', 'background-color': '$ui.accent' } }],
          },
        ],
      },
    ],
  };
};

const ranked: Node = {
  type: 'box', style: { ...row, 'flex-shrink': '0' },
  children: [
    {
      type: 'text', text: '{index.label}', when: [{ test: 'index', is: 'lt', value: '10' }],
      style: { 'font-size': '250px', 'font-weight': '900', 'line-height': '0.9', 'letter-spacing': '-0.1em',
        'white-space': 'nowrap', 'margin-right': '-16px', color: '#000000', 'text-shadow': '0px 0px 5px #ffffff' },
      small: { 'font-size': '176px', 'margin-right': '-12px' },
      states: [
        // A number is as tall as its card, whatever shape the row gives it.
        ...(['landscape', 'square'] as const).flatMap(shape => [true, false].flatMap(small => {
          const size = shape === 'landscape' ? small ? 76 : 106 : small ? 134 : 190;
          const style = { 'font-size': `${size}px`, 'margin-right': `${-Math.round(size / 15)}px` };
          const when = [is('row.card', shape), small ? set('env.small') : off('env.small')];
          return [{ when: [...when, set('env.lite')], style: { ...style, color: '#aaaaaa', 'text-shadow': 'none' } }, { when, style }];
        })),
        { when: [set('env.lite')], style: { color: '#aaaaaa', 'text-shadow': 'none' } },
      ],
    },
    { type: 'use', template: 'poster' },
  ],
};
const page = (next: boolean): Node => ({
  type: 'box', when: [off('env.small'), set('pager.overflows')], label: next ? '{s:next}' : '{s:previous}',
  press: { action: next ? 'pageNext' : 'pagePrev', arg: '{row.id}' },
  disabled: [set(next ? 'pager.atEnd' : 'pager.atStart')], disabledStyle: { opacity: '0.35' },
  style: { ...row, position: 'relative', 'justify-content': 'center', width: '36px', height: '36px', 'border-radius': '20px' },
  children: [icon(next ? 'forward-chevron' : 'back', 18)],
});
const rank = is('row.presentation', 'ranked');
const ordinary = { ...rank, not: true };
const poster = is('row.card', 'poster');
const other = { ...poster, not: true };
const browse = [ordinary, other, off('row.resume')];
const shelf: Node = {
  type: 'box', role: 'group', label: '{row.name}', style: { ...column, 'padding-bottom': '16px' },
  children: [
    {
      type: 'box', style: { ...row, padding: '0px 40px', 'min-height': '32px' }, small: { padding: '0px 14px' },
      children: [
        { type: 'text', role: 'heading', level: 2, text: '{row.name}', style: { flex: '1', 'font-size': '22px', 'font-weight': '900', 'line-clamp': '1' }, small: { 'font-size': '18px' } },
        page(false), page(true),
      ],
    },
    {
      type: 'box', pager: { inset: 40, peek: 36 },
      style: { ...row, width: '0px', 'min-width': '100%', 'box-sizing': 'border-box', padding: '9px 40px', gap: '8px',
        'overflow-x': 'auto', 'overflow-y': 'hidden', 'scrollbar-width': 'none', 'scroll-padding-left': '40px' },
      small: { padding: '5px 14px', gap: '6px', 'scroll-padding-left': '14px' },
      children: [
        // Select once per shelf. A poster has room to widen for an opted-in trailer.
        { type: 'repeat', over: 'row.items', when: [rank], item: ranked },
        { type: 'repeat', over: 'row.items', when: [ordinary, poster], item: { type: 'use', template: 'poster' } },
        { type: 'repeat', over: 'row.items', when: [ordinary, other, set('row.resume')], item: { type: 'use', template: 'wide' } },
        { type: 'repeat', over: 'row.items', when: [...browse, set('env.small')], item: { type: 'use', template: 'poster' } },
        { type: 'repeat', over: 'row.items', when: [...browse, off('env.small'), set('row.previewOnFocus')], item: { type: 'use', template: 'poster' } },
        { type: 'repeat', over: 'row.items', when: [...browse, off('env.small'), off('row.previewOnFocus')], item: { type: 'use', template: 'wide' } },
        { type: 'widget', widget: 'sentinel', when: [set('row.hasMore')], params: { on: 'row' }, style: { width: '32px', height: '80px' } },
      ],
    },
  ],
};

export const templates = { poster: picture(false), wide: picture(true), shelf };
