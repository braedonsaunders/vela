import type { BoxNode, Condition, Node, Style } from '@vela/protocol/skin';
import { pagerArrowHover, pagerArrowIconSize, pagerArrowStyle, pagerArrowSymbol } from '../../pager-appearance';
import { cardRadius, display, focusRing, gutter, gutterSmall, is, placeholder, pulse, shortLandscape, small, veil } from './look';

// The shared image renderer applies a slot’s fit hint over the card’s default cover.
const posterArt: Style = {
  position: 'absolute',
  inset: '0px',
  width: '100%',
  height: '100%',
  'object-fit': 'cover',
  transition: 'opacity 420ms cubic-bezier(0.16, 1, 0.3, 1)',
};

// Watched: a bold check on an accent disc in the art's top-right corner, legible on any artwork
// (posters and 16:9 stills alike) and big enough to read across a room; a dark ring parts it
// from bright art. Solid, no blur: a filter per card is costly on a TV's GPU. card.played never
// holds beside a resume bar.
const plate = (size: number, inset: number): Style => ({
  position: 'absolute',
  top: `${inset}px`,
  right: `${inset}px`,
  width: `${size}px`,
  height: `${size}px`,
  'border-radius': '999px',
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'center',
  'background-color': '$ui.accent',
  color: '$ui.onAccent',
  'box-shadow': '0px 2px 10px rgba(0, 0, 0, 0.45), 0px 0px 0px 1px rgba(0, 0, 0, 0.35)',
});
/** A filled check, heavier than the line symbol, so it reads small. */
export const boldCheck = ['M9.6 18.4 3.7 12.5l2.2-2.2 3.7 3.7 8.5-8.5 2.2 2.2z'];
export const playedBadge: Node = {
  type: 'box',
  when: [{ test: 'card.played' }],
  a11y: { hidden: true },
  style: plate(30, 8),
  small: plate(22, 6),
  children: [
    {
      type: 'icon',
      when: [{ test: 'env.lite', not: true }],
      paths: boldCheck,
      viewBox: '0 0 24 24',
      style: { width: '18px', height: '18px' },
      small: { width: '14px', height: '14px' },
    },
    {
      type: 'text',
      when: [{ test: 'env.lite' }],
      text: '✓',
      style: { 'font-size': '18px', 'font-weight': '700' },
      small: { 'font-size': '14px' },
    },
  ],
};

const posterMetadata = (season = false): BoxNode => ({
  type: 'box',
  style: {
    display: 'flex',
    'flex-direction': 'column',
    gap: '4px',
    padding: '0px 2px',
    opacity: '0.86',
    transition: 'opacity 180ms linear',
  },
  groupHover: { opacity: '1' },
  children: [
    {
      type: 'text',
      text: '{card.name}',
      style: { 'font-size': '14px', 'font-weight': '600', 'line-clamp': '1', color: '$ui.ink' },
      small: { 'font-size': '13px', 'line-clamp': '2' },
      ...(season ? { states: [{ when: [shortLandscape], style: { 'line-clamp': '2' } }] } : {}),
    },
    ...(!season ? [{ type: 'use' as const, template: 'velaCardContext' }] : []),
    {
      type: 'text',
      text: season ? '{card.seasonFacts}' : '{card.facts}',
      style: {
        'font-size': '12px',
        color: '$ui.inkQuiet',
        'line-clamp': '1',
        'font-variant-numeric': 'tabular-nums',
      },
      small: { 'line-clamp': '2' },
      ...(season ? { states: [{ when: [shortLandscape], style: { 'line-clamp': '2' } }] } : {}),
    },
  ],
});

const cardMetadata = posterMetadata();
const seasonMetadata = posterMetadata(true);

// Each row card's phone width in px and its art's aspect (across, down). The cards' styles and
// the Top 10 numeral beside them are both built from these, so the numeral follows the card.
type CardShape = { width: number; aspect: readonly [number, number] };
const phoneShapes = {
  velaCard: { width: 112, aspect: [2, 3] },
  velaCardHero: { width: 300, aspect: [16, 9] },
  velaCardWide: { width: 220, aspect: [16, 9] },
  velaCardTile: { width: 112, aspect: [1, 1] },
} as const satisfies Record<string, CardShape>;
const posterWidth = 'clamp(150px, 12.4vw, 232px)';
const cardPreview: Node = {
  type: 'widget',
  widget: 'cardPreview',
  when: [{ test: 'row.previewOnFocus' }],
  params: { artHeightPerWidth: '1.5' },
  style: { position: 'absolute', inset: '0px', 'pointer-events': 'none' },
};
const aspectOf = (shape: CardShape) => `${shape.aspect[0]} / ${shape.aspect[1]}`;
const declaredArtwork = { test: 'card.artworkShape' } as const;
const posterCard = (season: boolean): BoxNode => ({
  type: 'box',
  group: true,
  press: { action: 'select', arg: season ? '{season.pick}' : '{card.kindId}' },
  label: '{card.label}',
  testId: season ? 'season-{card.id}' : 'title-{card.id}',
  controlStates: false,
  style: {
    position: 'relative',
    display: 'flex',
    'flex-direction': 'column',
    width: posterWidth,
    'flex-shrink': '0',
    gap: '12px',
    outline: 'none',
  },
  // A phone's row card is a grid column's size (titleGrid), so a library reads the same in
  // its rows and its grid.
  small: { width: `${phoneShapes.velaCard.width}px` },
  ...(season ? { states: [{ when: [shortLandscape], style: { width: 'clamp(88px, 27vh, 128px)' } }] } : {}),
  children: [
    { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } },
    {
      type: 'box',
      style: {
        position: 'relative',
        width: '100%',
        'aspect-ratio': aspectOf(phoneShapes.velaCard),
        'background-color': '$ui.raised',
        'border-radius': cardRadius(2),
        'overflow-x': 'hidden',
        'overflow-y': 'hidden',
        outline: '1px solid $ui.glassEdge',
        scale: '1',
        translate: '0px 0px',
        'box-shadow': '0px 10px 24px -12px $ui.shadow',
        transition: [
          'scale 360ms cubic-bezier(0.16, 1, 0.3, 1)',
          'translate 360ms cubic-bezier(0.16, 1, 0.3, 1)',
          'box-shadow 360ms cubic-bezier(0.16, 1, 0.3, 1)',
        ].join(', '),
      },
      small: { 'border-radius': cardRadius(4) },
      groupHover: {
        scale: '1.045',
        translate: '0px -6px',
        outline: '1px solid $ui.glassEdgeStrong',
        'box-shadow': '0px 28px 50px -14px $ui.shadow',
      },
      groupFocus: {
        scale: '1.045',
        translate: '0px -6px',
        outline: '3px solid $ui.ink',
        'box-shadow': '0px 28px 50px -14px $ui.shadow',
      },
      children: [
        // The portrait art: the poster (an episode's is its series poster), else the landscape
        // art (an episode's still). Without either, show the named card.
        {
          type: 'image',
          when: [{ test: 'card.poster' }],
          src: '{card.poster}',
          alt: '',
          fade: true,
          style: posterArt,
        },
        {
          type: 'image',
          when: [{ test: 'card.poster', not: true }, { test: 'card.backdrop' }],
          src: '{card.backdrop}',
          alt: '',
          fade: true,
          style: posterArt,
        },
        {
          type: 'box',
          when: [{ test: 'card.poster', not: true }, { test: 'card.backdrop', not: true }],
          style: {
            position: 'absolute',
            inset: '0px',
            padding: '16px',
            display: 'flex',
            'flex-direction': 'column',
            'justify-content': 'flex-end',
            'background-image': placeholder(160),
          },
          children: [
            {
              type: 'text',
              text: '{card.name}',
              style: {
                'font-family': '$ui.fontDisplay',
                'font-size': '24px',
                'line-clamp': '4',
                'line-height': '0.98',
              },
              small: { 'font-size': '20px' },
            },
          ],
        },
        {
          type: 'box',
          style: {
            position: 'absolute',
            inset: '0px',
            'pointer-events': 'none',
            'background-image': 'linear-gradient(145deg, #ffffff21 0%, #ffffff00 42%)',
            opacity: '0',
            transition: 'opacity 360ms cubic-bezier(0.16, 1, 0.3, 1)',
          },
          groupHover: { opacity: '1' },
          groupFocus: { opacity: '1' },
        },
        cardPreview,
        playedBadge,
        {
          type: 'widget',
          widget: 'cardFavorite',
          when: [{ test: 'card.station' }],
          style: { position: 'absolute', top: '8px', left: '8px', width: '32px', height: '32px', 'z-index': '3' },
          small: { top: '6px', left: '6px', width: '26px', height: '26px' },
        },
        {
          type: 'box', when: [{ test: 'card.station' }, { test: 'card.favorite' }, { test: 'env.stationHeartMark' }],
          a11y: { hidden: true },
          style: { position: 'absolute', top: '8px', left: '8px', width: '32px', height: '32px', 'z-index': '3',
            display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'border-radius': '999px',
            'background-color': 'rgba(0, 0, 0, 0.58)', border: '1px solid $ui.glassEdge' },
          small: { top: '6px', left: '6px', width: '26px', height: '26px' },
          children: [{ type: 'icon', symbol: 'heart-fill', style: { width: '18px', height: '18px', color: '$ui.accent' } }],
        },
        // On the poster's edge: servers print ratings and labels just above its foot.
        {
          type: 'box',
          when: [{ test: 'card.hasProgress' }, { test: 'card.played', not: true }],
          style: {
            position: 'absolute',
            left: '0px',
            right: '0px',
            bottom: '0px',
            height: '4px',
            'background-color': '$ui.scrim',
            'background-image': 'linear-gradient(0deg, $ui.trackStrong 0%, $ui.trackStrong 100%)',
          },
          children: [
            {
              type: 'box',
              style: { height: '4px', width: '{card.progressPct}%', 'background-color': '$ui.accent' },
            },
          ],
        },
      ],
    },
    season ? seasonMetadata : cardMetadata,
  ],
});
export const card = posterCard(false);
export const seasonPoster = posterCard(true);

// A Top 10 row's numeral: large, outlined, fading toward its foot, the poster overlapping
// its right edge. "10" sits tighter so both digits fit beside the card. On a phone, where a
// caption can run to four lines, it hangs from the top of the row on the artwork instead of
// standing on the card's foot, sized from the art's height (`art`). In its 0.74 line a font
// sets the baseline 0.72 to 0.77 of the size below the line's top (Arial Black lowest), and a
// digit's ink runs from up to 0.03 of the size above the line's top to 0.78 below it, its
// round foot dipping under the baseline. At 1.12 of the art's height below a padding of 0.08 of
// it, the ink keeps about 0.04 of the art's height clear of its top and of its foot in any of them
// (foot at most 0.08 + 0.78 x 1.12 = 0.954 of the art). The line ends at 0.08 + 0.74 x 1.12 =
// 0.909 of the art, so a bottom padding of 0.08 of it keeps that foot and the 3 px shadow inside
// the numeral's own box, which the mask and a clipped line cut to, and the box (0.989 of the art)
// inside the art's foot.
export const numeral = (ten: boolean, art: number): Node => ({
  type: 'text',
  text: '{index.label}',
  when: [
    { test: 'row.presentation', is: 'eq', value: 'ranked' },
    { test: 'index', is: ten ? 'eq' : 'lt', value: '9' },
  ],
  style: {
    'font-family': '"Arial Black", "Helvetica Neue", Arial, sans-serif',
    'font-weight': '900',
    'font-size': '348px',
    // The two-digit rank must not wrap and double the native shelf's height.
    'white-space': 'nowrap',
    'line-height': '0.74',
    'letter-spacing': ten ? '-0.2em' : '-0.09em',
    color: '$ui.page',
    'text-shadow': '0px 0px 5px color-mix(in srgb, $ui.ink 88%, $ui.page)',
    'mask-image': 'linear-gradient(180deg, black 0%, black 50%, rgba(0, 0, 0, 0.25) 100%)',
    'margin-right': '-50px',
    'padding-bottom': '52px',
    'flex-shrink': '0',
  },
  small: compactNumeral(art),
});

/** A numeral of the art's own height. On a wide screen the art's height follows the card's width:
 * `[least px, share of the screen's width, most px]`. */
function fittedNumeral([least, share, most]: readonly [number, number, number], ratio: number): Style {
  const size = (k: number) => `clamp(${Math.round(least * ratio * k)}px, ${(share * ratio * k).toFixed(2)}vw, ${Math.round(most * ratio * k)}px)`;
  const lap = (k: number) => `clamp(${Math.round(most * ratio * -k)}px, ${(share * ratio * -k).toFixed(2)}vw, ${Math.round(least * ratio * -k)}px)`;
  return {
    'font-size': size(1.12),
    'text-shadow': '0px 0px 4px color-mix(in srgb, $ui.ink 88%, $ui.page)',
    'margin-right': lap(0.15),
    'align-self': 'flex-start',
    'padding-top': size(0.08),
    'padding-bottom': size(0.08),
  };
}

function compactNumeral(art: number): Style {
  return {
    'font-size': `${Math.round(art * 1.12)}px`,
    'text-shadow': '0px 0px 3px color-mix(in srgb, $ui.ink 88%, $ui.page)',
    'margin-right': `${Math.round(art * -0.15)}px`,
    'align-self': 'flex-start',
    'padding-top': `${Math.round(art * 0.08)}px`,
    'padding-bottom': `${Math.round(art * 0.08)}px`,
  };
}
const wideScreenCards: Record<string, readonly [number, number, number]> = {
  velaCard: [150, 12.4, 232], velaCardWide: [240, 20, 380], velaCardTile: [150, 12.4, 232],
};
const rowItemStyle: Style = {
  position: 'relative',
  display: 'flex',
  'flex-direction': 'row',
  'align-items': 'flex-end',
  'z-index': '0',
};
/** The compact rank follows the rendered artwork height, including an explicit row shape. */
function rowNumerals(template: string): Node[] {
  const { width, aspect } = phoneShapes[template as keyof typeof phoneShapes] ?? phoneShapes.velaCard;
  const tall = aspect[1] > aspect[0];
  const shapes = Object.entries({
    poster: phoneShapes.velaCard.aspect,
    landscape: phoneShapes.velaCardWide.aspect,
    square: phoneShapes.velaCardTile.aspect,
  });
  // Lite drops text shadows. Give the same numeral visible ink when its outline is unavailable.
  const lite = { test: 'env.lite' };
  const ink = { color: 'color-mix(in srgb, $ui.ink 40%, $ui.page)' };
  const states = shapes.flatMap(([shape, [across, down]]) => {
    const when = [small, { test: 'row.card', is: 'eq' as const, value: shape }];
    const style = compactNumeral(width * down / across);
    const compact = [{ when: [...when, lite], style: { ...style, ...ink } }, { when, style }];
    // The tall numeral stands beside a poster. Any lower art gets one of its own height.
    if (shape === 'poster' && tall) return compact;
    const large = [{ ...small, not: true }, when[1]!];
    const fitted = fittedNumeral(wideScreenCards[template] ?? wideScreenCards.velaCard!, down / across);
    return [...compact, { when: [...large, lite], style: { ...fitted, ...ink } }, { when: large, style: fitted }];
  });
  states.push({ when: [lite], style: ink });
  return [false, true].map(ten => {
    const base = numeral(ten, width * aspect[1] / aspect[0]) as Extract<Node, { type: 'text' }>;
    return { ...base, ...(tall ? {} : { style: { ...base.style,
      ...fittedNumeral(wideScreenCards[template] ?? wideScreenCards.velaCard!, aspect[1] / aspect[0]) } }), states };
  });
}

const rowItemOf = (template: string): Node => ({
  type: 'box',
  motion: 'velaCard',
  stagger: { step: 45, cap: 8 },
  style: rowItemStyle,
  children: [...(template === 'velaCardHero' ? [] : rowNumerals(template)), { type: 'use', template }],
});
export const rowItem: Node = rowItemOf('velaCard');
/** Every expandable row's final card. Skins may override the `velaSeeAll` template. */
export const seeAll: Node = {
  type: 'widget',
  widget: 'rowLink',
  params: { end: 'true' },
  style: {
    display: 'flex',
    'align-self': 'stretch',
    'min-width': '154px',
    'min-height': '120px',
    'border-radius': '$ui.radiusCard',
    'background-color': '$ui.control',
    color: '$ui.inkSecondary',
  },
  small: { 'min-width': '124px' },
  hover: { 'background-color': '$ui.controlHover', color: '$ui.ink' },
  focus: { 'background-color': '$ui.controlHover', color: '$ui.ink', 'box-shadow': focusRing },
};
// The row's end cell: its next page loads as the end comes near (home rows only).
export const rowEnd: Node = {
  type: 'box',
  when: [{ test: 'row.hasMore' }],
  style: {
    position: 'relative',
    display: 'flex',
    width: '96px',
    // Give the pager a definite height: native stretch with an auto height inflates the shelf.
    'align-self': 'center',
    height: '48px',
    'flex-shrink': '0',
    'align-items': 'center',
    'justify-content': 'center',
  },
  small: { width: '60px' },
  children: [
    { type: 'widget', widget: 'sentinel', params: { on: 'row' } },
    { ...pulse, when: [{ test: 'row.loadingMore' }] } as Node,
  ],
};
// A shelf scrolls sideways; ranked shelves space their cards wider, room for the numerals.
export const shelf = (ranked: boolean, paged: boolean, template = 'velaCard'): Node => ({
  type: 'box',
  ...(paged ? { pager: { inset: 28, peek: 72 } } : {}),
  when: [{ test: 'row.presentation', is: ranked ? 'eq' : 'ne', value: 'ranked' }],
  style: {
    display: 'flex',
    'flex-direction': 'row',
    gap: ranked ? '40px' : '18px',
    'align-items': 'flex-start',
    'overflow-x': 'auto',
    'overflow-y': 'hidden',
    'scrollbar-width': 'none',
    'mask-image': 'linear-gradient(90deg, black 0%, black 94%, transparent 100%)',
    'padding-top': '16px',
    'padding-bottom': '22px',
    ...gutter,
  },
  small: { gap: ranked ? '22px' : '12px', 'padding-top': '14px', 'padding-bottom': '18px', ...gutterSmall },
  children: [{ type: 'repeat', over: 'row.items', item: template === 'velaCard' ? rowItem : rowItemOf(template) }, ...(paged ? [rowEnd] : [])],
});

const pageButton = (direction: 'pagePrev' | 'pageNext'): Node => ({
  type: 'box',
  press: { action: direction, arg: '{row.id}' },
  label: direction === 'pagePrev' ? '{t:ui.scrollBack}' : '{t:ui.scrollOn}',
  disabled: [{ test: direction === 'pagePrev' ? 'pager.atStart' : 'pager.atEnd' }],
  style: { ...pagerArrowStyle(direction === 'pagePrev' ? -1 : 1), top: '46%' },
  hover: pagerArrowHover,
  focus: { 'box-shadow': focusRing },
  disabledStyle: { opacity: '0' },
  children: [{
    type: 'icon',
    symbol: pagerArrowSymbol,
    style: { width: `${pagerArrowIconSize}px`, height: `${pagerArrowIconSize}px`, ...(direction === 'pagePrev' ? { rotate: '180deg' } : {}) },
  }],
});

export const shelfRow = (paged: boolean, template = 'velaCard'): Node => ({
  type: 'box',
  style: {
    position: 'relative',
    display: 'flex',
    'flex-direction': 'column',
    gap: '4px',
    'padding-bottom': '28px',
  },
  small: { gap: '2px', 'padding-bottom': '18px' },
  children: [
    {
      type: 'text',
      text: '{row.name}',
      role: 'heading',
      level: 2,
      style: { 'font-size': '21px', 'font-weight': '650', 'letter-spacing': '-0.012em', ...gutter },
      small: { 'font-size': '18px', ...gutterSmall },
    },
    shelf(false, paged, template),
    shelf(true, paged, template),
    ...(paged ? [
      { ...pageButton('pagePrev'), when: [{ test: 'env.small', not: true }, { test: 'pager.overflows' }] },
      { ...pageButton('pageNext'), when: [{ test: 'env.small', not: true }, { test: 'pager.overflows' }] },
    ] as Node[] : []),
  ],
});
export const row = shelfRow(true);
export const relatedRow = shelfRow(false);

export const TITLE_GRID_MIN = 190;
export const TITLE_GRID_GAP = 20;
export const SMALL_TITLE_GRID_MIN = 104;
export const SMALL_TITLE_GRID_GAP = 12;

// The browse grid (compiled cinematic's TitleGrid); library and collection pages fill it.
export const titleGrid: Node = {
  type: 'box',
  style: {
    display: 'grid',
    'grid-template-columns': `repeat(auto-fill, minmax(${TITLE_GRID_MIN}px, 1fr))`,
    'column-gap': `${TITLE_GRID_GAP}px`,
    'row-gap': '34px',
    ...gutter,
  } as Style,
  // Columns about a row card wide (112 px): three across a phone, more as the width allows.
  small: {
    'grid-template-columns': `repeat(auto-fill, minmax(${SMALL_TITLE_GRID_MIN}px, 1fr))`,
    'column-gap': `${SMALL_TITLE_GRID_GAP}px`,
    'row-gap': '22px',
    ...gutterSmall,
  } as Style,
  children: [],
};
// Browse grids have no preview-enabled Home row context.
export const gridCard: Node = {
  ...card,
  style: { ...(card as BoxNode).style, width: '100%' },
  small: { width: '100%' },
} as Node;

/** Search cards keep the entire press scoped to the result, including episode context. */
const searchMetadata: BoxNode = {
  ...cardMetadata,
  children: cardMetadata.children?.map(child => {
    if (child.type === 'use') return {
      type: 'text',
      when: [{ test: 'search.episodeContext' }],
      text: '{search.episodeContext}',
      style: { 'font-size': '12px', 'line-clamp': '2', color: '$ui.inkSecondary' },
    };
    if (child.type === 'text' && child.text === '{card.name}') return {
      ...child,
      style: { ...child.style, 'line-clamp': '2', 'line-height': '17px', 'min-height': '34px' },
      small: { ...child.small, 'line-clamp': '2', 'line-height': '16px', 'min-height': '32px' },
    };
    if (child.type === 'text' && child.text === '{card.facts}') return {
      ...child, text: '{search.cardFacts}', small: { 'line-clamp': '1' },
    };
    return child;
  }),
};

export const searchGridCard: BoxNode = {
  ...(gridCard as BoxNode),
  children: (gridCard as BoxNode).children?.map(child => child === cardMetadata ? searchMetadata : child),
};

// Recommendations rows' layouts on library pages (row.layout, docs: Recommendations wire): `hero`
// draws large landscape art in place, `wide` landscape cards, `tiles` square tiles; any other
// layout is the standard poster shelf. The card is the row card at another shape: its frame's
// aspect and the art it prefers (landscape art first for the landscape shapes).
function shaped(width: string, shape: CardShape, landscape: boolean): Node {
  const base = card as BoxNode;
  const [observe, frame, ...rest] = base.children ?? [];
  const f = frame as BoxNode;
  const [poster, backdrop, ...art] = f.children ?? [];
  const pictures = landscape
    ? [
      { ...(backdrop as Node), when: [{ ...declaredArtwork, not: true }, { test: 'card.backdrop' }] },
      { ...(poster as Node), when: [{ ...declaredArtwork, not: true }, { test: 'card.backdrop', not: true }, { test: 'card.poster' }] },
      { ...(poster as Node), when: [declaredArtwork, { test: 'card.poster' }] },
      { ...(backdrop as Node), when: [declaredArtwork, { test: 'card.poster', not: true }, { test: 'card.backdrop' }] },
    ]
    : [poster as Node, backdrop as Node];
  const preview = { ...cardPreview, params: { artHeightPerWidth: String(shape.aspect[1] / shape.aspect[0]) } } as Node;
  return {
    ...base,
    style: { ...base.style, width },
    small: { width: `${shape.width}px` },
    children: [observe as Node, { ...f, style: { ...f.style, 'aspect-ratio': aspectOf(shape) }, children: [...pictures, ...art.map(child => child === cardPreview ? preview : child)] }, ...rest],
  } as Node;
}
export const heroCard = shaped('clamp(420px, 40vw, 760px)', phoneShapes.velaCardHero, true);
export const wideCard = shaped('clamp(240px, 20vw, 380px)', phoneShapes.velaCardWide, true);
export const tileCard = shaped('clamp(150px, 12.4vw, 232px)', phoneShapes.velaCardTile, false);
// A hero row's large art stands alone: no rank numerals, one plain shelf whatever its presentation.
const heroShelfRow = shelfRow(true, 'velaCardHero') as BoxNode;
export const heroRow: Node = { ...heroShelfRow, children: (heroShelfRow.children ?? []).flatMap(child => {
  if ((child as BoxNode).when?.some(test => test.test === 'row.presentation' && test.is === 'eq')) return [];
  if ((child as BoxNode).when?.some(test => test.test === 'row.presentation')) return [{ ...child, when: [] } as Node];
  return [child];
}) } as Node;
export const wideRow = shelfRow(true, 'velaCardWide');
export const tileRow = shelfRow(true, 'velaCardTile');
const layout = (value: string) => ({ test: 'row.libraryLayout', is: 'eq' as const, value });
/** A library row uses its declared layout or the appropriate default shelf. */
export const libraryRow: Node = {
  type: 'box',
  children: [
    { type: 'use', template: 'velaRowHero', when: [layout('hero')] },
    { type: 'use', template: 'velaRowWide', when: [layout('wide')] },
    { type: 'use', template: 'velaRowTile', when: [layout('tiles')] },
    { type: 'use', template: 'velaRow', when: [{ ...layout('hero'), not: true }, { ...layout('wide'), not: true }, { ...layout('tiles'), not: true }] },
  ],
};
