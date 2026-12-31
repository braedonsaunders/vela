// A radio station's heart on built-in skin cards. On the browser it is the pressable
// CardFavorite widget; on native lists and TV a plain mark shows the saved state instead, so
// cards in the collection grid keep one focus target. Both read the same station/favourite state.
import type { Node, Style } from '../../skin';

export function stationHeartNodes(style: Style = {}): Node[] {
  const box: Style = {
    position: 'absolute', top: '8px', left: '8px', width: '32px', height: '32px', 'z-index': '3', ...style,
  };
  return [
    {
      type: 'widget',
      widget: 'cardFavorite',
      when: [{ test: 'card.station' }],
      style: box,
    },
    {
      type: 'box',
      when: [{ test: 'card.station' }, { test: 'card.favorite' }, { test: 'env.stationHeartMark' }],
      a11y: { hidden: true },
      style: {
        ...box,
        display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'border-radius': '999px',
        'background-color': 'rgba(0, 0, 0, 0.58)', border: '1px solid $ui.glassEdge',
      },
      children: [{ type: 'icon', symbol: 'heart-fill', style: { width: '18px', height: '18px', color: '$ui.accent' } }],
    },
  ];
}
