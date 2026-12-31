import type { Node, Style } from '../../../skin';
import { center, focus } from './shell';
import { stationHeartNodes } from '../station';

const artwork: Style = { position: 'absolute', inset: '0px', width: '100%', height: '100%', 'object-fit': 'cover' };
const observe: Node = { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } };
const target = {
  type: 'box', group: true, controlStates: false, press: { action: 'select', arg: '{card.kindId}' },
  label: '{card.label}', testId: 'title-{card.id}',
} as const;
const column: Style = { display: 'flex', 'flex-direction': 'column', 'flex-shrink': '0', gap: '8px', outline: 'none' };
const title: Node = { type: 'text', text: '{card.name}', style: { 'font-size': '15px', 'font-weight': '600', 'line-clamp': '1' } };

// A single art layer. The focus ring belongs to the frame, so the title never shifts under it.
function card(width: string, compact: string, wide = false): Node {
  const [first, second] = wide ? ['card.backdrop', 'card.poster'] : ['card.poster', 'card.backdrop'];
  return {
    ...target, style: { ...column, width }, small: { width: compact },
    children: [
      observe,
      {
        type: 'box', style: { ...center, position: 'relative', width: '100%', 'aspect-ratio': wide ? '16 / 9' : '2 / 3',
          'background-color': '$ui.raised', 'border-radius': '4px', 'overflow-x': 'hidden', 'overflow-y': 'hidden' },
        groupFocus: focus, groupHover: focus,
        children: [
          { type: 'image', src: '{' + first + '}', when: [{ test: first }], alt: '', style: artwork },
          { type: 'image', src: '{' + second + '}', when: [{ test: first, not: true }, { test: second }], alt: '', style: artwork },
          { type: 'text', text: '{card.name}', when: [{ test: first, not: true }, { test: second, not: true }],
            style: { 'font-family': '$ui.fontDisplay', 'font-size': '24px', 'text-align': 'center', 'line-clamp': '3' } },
          { type: 'widget', widget: 'cardPreview', when: [{ test: 'row.previewOnFocus' }],
            params: { artHeightPerWidth: wide ? '0.5625' : '1.5' }, style: { position: 'absolute', inset: '0px', 'pointer-events': 'none' } },
          { type: 'box', when: [{ test: 'card.played' }],
            style: { ...center, position: 'absolute', top: '6px', right: '6px', width: '24px', height: '24px',
              'border-radius': '12px', 'background-color': '$ui.glass' },
            children: [{ type: 'icon', symbol: 'checkmark', style: { width: '16px', height: '16px' } }] },
          ...stationHeartNodes({ top: '6px', left: '6px', width: '28px', height: '28px' }),
          { type: 'box', when: [{ test: 'card.hasProgress' }, { test: 'card.played', not: true }],
            // A poster's bar lies on its edge: servers print ratings and labels just above its foot.
            style: { position: 'absolute', ...(wide ? { bottom: '6px', left: '6px', right: '6px' } : { bottom: '0px', left: '0px', right: '0px' }), height: '4px', 'background-color': '#ffffff75' },
            children: [{ type: 'box', style: { height: '4px', width: '{card.progressPct}%', 'background-color': '$ui.accent' } }] },
        ],
      },
      title,
      { type: 'use', template: 'velaCardContext', when: [{ test: 'card.hasContext' }] },
    ],
  };
}

const network: Node = {
  ...target, style: { ...column, width: 'clamp(104px, 11vw, 210px)' },
  children: [
    observe,
    { type: 'box', testId: 'network-art-{card.id}', groupFocus: focus, groupHover: focus,
      style: { ...center, width: '100%', 'aspect-ratio': '1 / 1', 'border-radius': '999px', 'background-color': '$ui.raised' },
      states: [{ when: [{ test: 'card.networkSurface' }], style: { 'background-color': '{card.networkSurface}' } }],
      children: [
        { type: 'image', src: '{card.logo}', alt: '', style: { ...center, width: '76%', height: '64%', 'object-fit': 'contain' },
          fallback: { type: 'text', text: '{card.name}', style: { 'text-align': 'center', color: '{card.networkInk}',
            'font-weight': '700', 'line-clamp': '2', 'font-size': 'clamp(15px, 1.2vw, 23px)' } } },
      ] },
    { ...title, style: { ...title.style, 'text-align': 'center' } },
  ],
};

export const templates = {
  velaNetworkTile: network,
  velaCard: card('clamp(142px, 15.5vw, 310px)', '39vw'),
  velaCardWide: card('clamp(248px, 24vw, 470px)', '59vw', true),
  velaCardHero: card('clamp(360px, 39vw, 720px)', '80vw', true),
};
