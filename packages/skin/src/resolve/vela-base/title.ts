import { titleRatings } from '@vela/protocol/fixtures/skins/title-ratings';
import type { BoxNode, Node, Style } from '@vela/protocol/skin';
import { controlHeightRows } from '../../control-height';
import { card, gridCard, playedBadge, seasonPoster, titleGrid } from './cards';
import {
  bone,
  cardRadius,
  detailMetadataSize,
  display,
  enter,
  eyebrow,
  failure,
  focusRing,
  ghost,
  is,
  pillSmall,
  placeholder,
  pulse,
  ready,
  sans,
  sectionHeading,
  side,
  sideSmall,
  shortLandscape,
  small,
  veil,
} from './look';

// Partial title answers leave the page usable. Only sections the server says are queued
// and the vocabulary confirms are absent get a quiet status, never a playable placeholder.
const pendingStatus = (binding: string, label: string): Node => ({
  type: 'box',
  when: [ready, { test: binding }],
  role: 'status',
  label: `${label} · {t:ui.loadingMore}`,
  style: { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '12px' },
  children: [
    pulse,
    {
      type: 'text',
      text: `${label} · {t:ui.loadingMore}`,
      style: { 'font-size': '14px', color: '$ui.inkSecondary', 'line-height': '1.55' },
    },
  ],
});

const pendingSection = (binding: string, label: string): Node => ({
  ...pendingStatus(binding, label),
  style: {
    display: 'flex',
    'flex-direction': 'row',
    'align-items': 'center',
    gap: '12px',
    ...side,
  },
  small: { ...sideSmall },
});

/** A synopsis is measured by the renderer: only truncated copy becomes a focus stop. */
export const summary: Node = {
  type: 'text', text: '{detail.summary}', when: [{ test: 'detail.summary' }],
  style: { 'line-clamp': '3' },
};

// Draw the separator in the gap before each item. The row clips it when the item wraps
// to the left edge, while the padding leaves room for the link's focus ring.
export const contextLinks = (over: string): Node => ({
  type: 'box',
  style: {
    position: 'relative', 'z-index': '1', display: 'flex', 'flex-direction': 'row', 'flex-wrap': 'wrap',
    gap: '10px 22px', 'overflow-x': 'hidden', 'overflow-y': 'hidden', margin: '-3px', padding: '3px',
  },
  children: [{ type: 'repeat', over, item: {
    type: 'box', style: { position: 'relative', 'max-width': '100%' }, children: [
      {
        type: 'text', when: [{ test: 'index', is: 'gt', value: '0' }], text: '·',
        style: { position: 'absolute', right: '100%', top: '0px', width: '22px', 'text-align': 'center' },
      },
      { type: 'box', when: [{ test: 'context.select' }], press: { action: 'select', arg: '{context.select}' }, role: 'link', label: '{context.label}',
        style: { 'border-radius': '3px' }, hover: { opacity: '0.75' }, focus: { 'box-shadow': '0px 0px 0px 3px $ui.ink' },
        children: [{ type: 'text', text: '{context.label}' }] },
      { type: 'text', when: [{ test: 'context.select', not: true }], text: '{context.label}' },
    ],
  } }],
});

export const episodeContext: Node = {
  type: 'box', style: { 'font-size': '20px', 'font-weight': '600' }, small: { 'font-size': '17px' },
  children: [contextLinks('detail.contextParts')],
};

// A phone card shows one compact line of context. The card itself opens the title.
export const cardContext: Node = {
  type: 'box', style: { position: 'relative', 'z-index': '1', 'font-size': '12px', color: '$ui.inkSecondary' },
  children: [
    { ...contextLinks('card.contextParts'), when: [{ ...small, not: true }] },
    { type: 'text', when: [small, { test: 'card.hasContext' }], text: '{card.contextLine}', style: { 'line-clamp': '1' } },
  ],
};

// Leave the actions above the fold on short viewports, even at desktop widths.
const compactTitle = { test: 'env.compactTitle' } as const;
const titleSupplement: Node[] = [
  titleRatings('$ui.ink'),
  {
    type: 'box',
    when: [{ test: 'detail.hasMediaFacts' }],
    motion: enter(300),
    style: { display: 'flex', 'flex-direction': 'row', gap: '8px', 'flex-wrap': 'wrap' },
    children: [
      {
        type: 'repeat',
        over: 'detail.mediaFacts',
        item: {
          type: 'text',
          text: '{fact.text}',
          style: {
            'font-size': '12px',
            'font-weight': '650',
            'letter-spacing': '0.06em',
            color: '$ui.ink',
            padding: '5px 9px',
            'border-radius': '6px',
            border: '1px solid $ui.glassEdgeStrong',
            'background-color': '$ui.control',
            'backdrop-filter': 'blur(12px)',
          },
        },
      },
    ],
  },
  {
    type: 'use', template: 'velaSummary',
    motion: enter(340),
    style: {
      color: '$ui.ink',
      opacity: '0.88',
      'font-size': '17px',
      'line-height': '1.6',
      'max-width': '42rem',
    },
    small: { 'font-size': '15px' },
  },
];

const titlePill = {
  type: 'box',
  style: {
    ...ghost, display: 'flex', 'flex-direction': 'row', gap: '8px', ...controlHeightRows('58px'),
    'padding-left': '22px', 'padding-right': '22px', 'align-items': 'center',
    'justify-content': 'center', 'flex-shrink': '0', 'max-width': '100%',
  },
  small: { ...pillSmall(false), 'padding-left': '14px', 'padding-right': '14px' },
  hover: { 'background-color': '$ui.controlHover', 'border-color': '$ui.glassEdgeStrong' },
  focus: { 'box-shadow': focusRing },
} satisfies BoxNode;

export const discMenuAction: BoxNode = {
  ...titlePill,
  when: [{ test: 'detail.canOpenDiscMenu' }],
  press: { action: 'openDiscMenu', arg: '{detail.id}' },
  label: '{t:ui.discMenu}',
  testId: 'detail-disc-menu',
  children: [{ type: 'text', text: '{t:ui.discMenu}', style: { 'font-size': '15px', 'white-space': 'nowrap' } }],
};

export const versionsAction: BoxNode = {
  ...titlePill,
  style: { ...titlePill.style, 'flex-wrap': 'wrap' },
  when: [{ test: 'detail.hasVersions' }],
  press: { action: 'openVersions' },
  label: '{t:ui.versions}',
  testId: 'detail-versions',
  children: [
    { type: 'text', text: '{t:ui.versions}', style: { 'font-size': '15px', 'white-space': 'normal', 'flex-shrink': '1', 'max-width': '100%' } },
    { type: 'text', text: '{detail.versionLabel}', when: [{ test: 'detail.versionLabel' }],
      style: { 'font-size': '13px', color: '$ui.inkSecondary', 'white-space': 'normal', 'flex-shrink': '1', 'max-width': '100%' } },
  ],
};

export const clientLaunchUnavailable: Node = {
  type: 'text',
  role: 'status',
  testId: 'detail-client-launch-unavailable',
  when: [{ test: 'detail.clientLaunchUnavailable' }],
  text: '{t:ui.clientLaunchUnavailable}',
  style: { 'flex-basis': '100%', 'font-size': '15px', color: '$ui.inkSecondary', 'line-height': '1.5' },
};

const detailPlay: Node = {
  type: 'box',
  when: [{ test: 'detail.canPlay' }],
  press: { action: 'play', arg: '{detail.playTarget}' },
  label: '{detail.playLabel}',
  testId: 'detail-play',
  style: {
    position: 'relative',
    display: 'flex',
    'flex-direction': 'row',
    'align-items': 'center',
    height: '58px',
    'box-sizing': 'border-box',
    'padding-left': '30px',
    'padding-right': '34px',
    'border-radius': '$ui.radiusControl',
    'background-color': '$ui.ink',
    color: '$ui.inkInverse',
    'font-weight': '650',
    transition: 'background-color 180ms linear',
  },
  small: { ...pillSmall(true), width: '100%' },
  hover: { 'background-color': '$ui.inkHover' },
  focus: { 'box-shadow': focusRing },
  children: [
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'row', gap: '10px', 'align-items': 'center' },
      children: [
        { type: 'icon', symbol: 'play-fill', style: { width: '18px', height: '18px' } },
        { type: 'text', text: '{detail.playLabel}', style: { 'font-size': '16px', 'white-space': 'nowrap' } },
        // Progress belongs to Resume, as on Home's hero. A phone's label already says
        // the time left, and the row beside Restart's mark has no room for both.
        {
          type: 'box',
          when: [{ test: 'detail.hasResume' }],
          testId: 'detail-resume-progress',
          small: { display: 'none' },
          style: {
            width: '44px',
            height: '3px',
            'margin-left': '4px',
            'border-radius': '2px',
            'background-color': 'color-mix(in srgb, $ui.inkInverse 20%, transparent)',
            'overflow-x': 'hidden',
            'overflow-y': 'hidden',
          },
          children: [{ type: 'box', style: { height: '3px', width: '{detail.resumePct}%', 'background-color': '$ui.inkInverse' } }],
        },
      ],
    },
  ],
};

const clientRestart: Node = {
  ...titlePill,
  when: [{ test: 'detail.clientResumeLabel' }],
  press: { action: 'play', arg: '{detail.playTarget}|restart' },
  label: '{t:ui.startOver}',
  testId: 'detail-client-restart',
  children: [{ type: 'text', text: '{t:ui.startOver}', style: { 'font-size': '15px' } }],
};

const clientResume: Node = {
  type: 'box',
  when: [{ test: 'detail.clientResumeLabel' }],
  style: { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '12px' },
  children: [
    {
      type: 'image', when: [{ test: 'detail.clientResumeThumbnail' }], src: '{detail.clientResumeThumbnail}', alt: '',
      style: { width: '96px', 'aspect-ratio': '16 / 9', 'object-fit': 'contain', 'border-radius': '$ui.radiusCard' },
    },
    { type: 'text', text: '{detail.clientResumeLabel}', style: { color: '$ui.inkSecondary', 'font-size': '14px' } },
  ],
};

const titleActionRow: Style = {
  display: 'flex',
  'flex-direction': 'row',
  'align-items': 'center',
  'flex-wrap': 'wrap',
  gap: '12px',
};

export const band: Node = {
  type: 'box',
  when: [{ test: 'env.load', is: 'eq', value: 'ready' }],
  style: {
    position: 'relative',
    display: 'flex',
    'flex-direction': 'column',
    'justify-content': 'flex-end',
    // The frame starts below the shell's bar (title, below), so the band leaves that much of the
    // screen: on a 540px TV the actions stay above the fold, and the title block stands well up
    // the card rather than at its foot.
    'min-height': 'min(calc(60vh - 70px), 600px)',
    'overflow-x': 'hidden',
    'overflow-y': 'hidden',
  },
  small: { 'min-height': '600px' },
  states: [{ when: [compactTitle], style: { 'min-height': '0px' } }],
  children: [
    {
      type: 'box',
      motion: 'velaExpose',
      style: {
        position: 'absolute',
        inset: '0px',
        'overflow-x': 'hidden',
        'overflow-y': 'hidden',
        'mask-image': 'linear-gradient(180deg, black 0%, black 78%, transparent 100%)',
      },
      children: [
        {
          type: 'box',
          when: [{ test: 'detail.backdrop' }],
          motion: 'velaDrift',
          style: { position: 'absolute', inset: '0px', 'transform-origin': '58% 40%' },
          children: [
            {
              type: 'image',
              src: '{detail.backdrop}',
              alt: '',
              fade: true,
              style: {
                position: 'absolute',
                inset: '0px',
                width: '100%',
                height: '100%',
                'object-fit': 'cover',
                transition: 'opacity 420ms cubic-bezier(0.16, 1, 0.3, 1)',
              },
            },
          ],
        },
        {
          type: 'box',
          when: [{ test: 'detail.accent' }],
          style: {
            position: 'absolute',
            left: '-12%',
            bottom: '0%',
            width: '70%',
            height: '80%',
            'background-color': '{detail.accent}',
            opacity: '0.18',
            'mask-image': 'radial-gradient(closest-side, black 0%, transparent 100%)',
          },
        },
        {
          type: 'box',
          when: [{ test: 'detail.accent', not: true }],
          style: {
            position: 'absolute',
            left: '-12%',
            bottom: '0%',
            width: '70%',
            height: '80%',
            'background-color': '$ui.accent',
            opacity: '0.18',
            'mask-image': 'radial-gradient(closest-side, black 0%, transparent 100%)',
          },
        },
        {
          type: 'box',
          style: {
            position: 'absolute',
            inset: '0px',
            'background-image': [
              `linear-gradient(90deg, ${veil(94)} 0%, ${veil(44)} 38%, ${veil(0)} 72%)`,
              `linear-gradient(0deg, $ui.page 0%, ${veil(85)} 20%, ${veil(0)} 60%)`,
              `linear-gradient(180deg, ${veil(70)} 0%, ${veil(0)} 22%)`,
            ].join(', '),
          },
        },
        {
          type: 'image',
          src: 'assets/grain.svg',
          alt: '',
          style: {
            position: 'absolute',
            inset: '0px',
            width: '100%',
            height: '100%',
            'object-fit': 'fill',
            opacity: '0.05',
          },
        },
      ],
    },
    {
      type: 'box',
      style: {
        position: 'relative',
        display: 'flex',
        'flex-direction': 'column',
        gap: '24px',
        'padding-top': 'min(72px, 6vh)',
        'padding-bottom': '12px',
        ...side,
        'max-width': '58rem',
      },
      small: { gap: '14px', 'padding-top': '96px', 'padding-bottom': '8px', ...sideSmall },
      states: [
        { when: [compactTitle, { test: 'env.isTV' }], style: { gap: '8px' } },
        { when: [compactTitle], style: { gap: '10px' } },
        { when: [compactTitle, { ...small, not: true }], style: { 'padding-top': '20px' } },
      ],
      children: [
        {
          type: 'box',
          motion: enter(140),
          style: { display: 'flex', 'flex-direction': 'row', gap: '10px', 'align-items': 'center' },
          children: [
            {
              type: 'box',
              when: [{ test: 'detail.accent' }],
              style: {
                width: '24px',
                height: '2px',
                'border-radius': '1px',
                'background-color': '{detail.accent}',
              },
            },
            {
              type: 'box',
              when: [{ test: 'detail.accent', not: true }],
              style: {
                width: '24px',
                height: '2px',
                'border-radius': '1px',
                'background-color': '$ui.accent',
              },
            },
            {
              type: 'text',
              text: '{detail.kindLabel}',
              style: { ...eyebrow, 'font-size': '12px', color: '$ui.accent' },
            },
          ],
        },
        {
          type: 'box',
          // Keep 12px clear of the close button on a full-width frame.
          style: { 'padding-right': '56px', 'min-width': '0px' },
          small: { 'padding-right': '52px' },
          children: [
            {
              type: 'image',
              when: [{ test: 'detail.logo' }],
              src: '{detail.logo}',
              alt: '{detail.name}',
              role: 'heading',
              level: 1,
              motion: enter(200),
              style: {
                height: '150px',
                width: '80%',
                'max-width': 'min(560px, 80%)',
                'object-fit': 'contain',
                'align-self': 'flex-start',
              },
              small: { height: '80px', 'max-width': '80%' },
              states: [{ when: [compactTitle], style: { height: '64px' } }],
            },
            {
              type: 'text',
              when: [{ test: 'detail.logo', not: true }],
              text: '{detail.name}',
              role: 'heading',
              level: 1,
              motion: enter(200),
              style: { ...display, 'font-size': '84px', 'line-height': '1.04', 'text-shadow': '0px 4px 40px $ui.shadow' },
              small: { 'font-size': '40px' },
              states: [
                { when: [compactTitle], style: { 'line-clamp': '2' } },
                { when: [compactTitle, { ...small, not: true }], style: { 'font-size': '44px' } },
              ],
            },
          ],
        },
        { type: 'use', template: 'velaEpisodeContext' },
        {
          type: 'text',
          text: '{detail.factsLine}',
          motion: enter(260),
          style: { 'font-size': `${detailMetadataSize}px`, color: '$ui.inkSecondary', 'font-variant-numeric': 'tabular-nums' },
        },
        ...titleSupplement.map(node => ({ ...node, when: [...(node.when ?? []), { ...compactTitle, not: true }] })),
        {
          type: 'box',
          motion: enter(400),
          style: {
            ...titleActionRow,
            'margin-top': '10px',
          },
          // On phones Play spans the row, including Restart when present. The other actions wrap below.
          small: { 'margin-top': '6px', gap: '10px 8px' },
          states: [{ when: [compactTitle], style: { 'margin-top': '0px' } }],
          children: [
            detailPlay,
            clientLaunchUnavailable,
            clientRestart,
            discMenuAction,
            versionsAction,
            {
              ...titlePill,
              when: [{ test: 'detail.trailerReady' }],
              press: { action: 'playExtra', arg: '{detail.trailerId}' },
              label: '{t:ui.watchTrailer}',
              testId: 'detail-trailer',
              children: [
                { type: 'icon', symbol: 'play', style: { width: '16px', height: '16px' } },
                { type: 'text', text: '{t:ui.watchTrailer}', style: { 'font-size': '15px', 'white-space': 'nowrap' } },
              ],
            },
            { type: 'widget', widget: 'titleActions' },
            pendingStatus('detail.trailerPending', '{t:jellytwin.trailer}'),
          ],
        },
        clientResume,
        ...titleSupplement.map(node => ({ ...node, when: [...(node.when ?? []), compactTitle] })),
      ],
    },
  ],
};

// One episode: a still that lifts and shows a play mark on hover or focus, then its text.
export const episodeRow: Node = {
  type: 'box',
  group: true,
  motion: 'velaEpisode',
  stagger: { step: 40, cap: 8 },
  style: {
    display: 'flex',
    'flex-direction': 'row',
    gap: '24px',
    'align-items': 'center',
    padding: '18px 0px',
    'border-style': 'none none solid none',
    'border-bottom-width': '1px',
    'border-bottom-color': '$ui.glassEdge',
  },
  small: { gap: '14px', 'align-items': 'flex-start' },
  children: [
    {
      type: 'box',
      press: { action: 'select', arg: '{card.kindId}' },
      label: '{card.label}',
      testId: 'episode-{card.id}',
      style: {
        position: 'relative',
        width: '220px',
        'aspect-ratio': '16 / 9',
        'border-radius': cardRadius(4),
        'overflow-x': 'hidden',
        'overflow-y': 'hidden',
        'background-color': '$ui.raised',
        'flex-shrink': '0',
        scale: '1',
        'box-shadow': '0px 0px 0px 1px $ui.glassEdge',
        transition:
          'scale 360ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 360ms cubic-bezier(0.16, 1, 0.3, 1)',
      },
      small: { width: '128px' },
      groupHover: { scale: '1.03', 'box-shadow': '0px 20px 40px -14px $ui.shadow, 0px 0px 0px 1px $ui.glassEdgeStrong' },
      focus: { 'box-shadow': '0px 0px 0px 3px $ui.ink' },
      children: [
        {
          type: 'image',
          when: [{ test: 'card.backdrop' }],
          src: '{card.backdrop}',
          alt: '',
          fade: true,
          style: {
            position: 'absolute',
            inset: '0px',
            width: '100%',
            height: '100%',
            'object-fit': 'cover',
            transition: 'opacity 420ms cubic-bezier(0.16, 1, 0.3, 1)',
          },
        },
        {
          type: 'box',
          when: [{ test: 'card.backdrop', not: true }],
          style: {
            position: 'absolute',
            inset: '0px',
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            'background-image': placeholder(160),
          },
          children: [
            {
              type: 'text',
              text: '{card.episodeNumberLabel}',
              style: { ...display, 'font-size': '34px', color: '$ui.inkSecondary' },
              small: { 'font-size': '26px' },
            },
          ],
        },
        {
          type: 'box',
          style: {
            position: 'absolute',
            inset: '0px',
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            'background-color': veil(19),
            opacity: '0',
            transition: 'opacity 360ms cubic-bezier(0.16, 1, 0.3, 1)',
          },
          groupHover: { opacity: '1' },
          children: [
            {
              type: 'box',
              style: {
                width: '44px',
                height: '44px',
                'border-radius': '22px',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                'background-color': '$ui.glass',
                'backdrop-filter': 'blur(10px)',
                border: '1px solid $ui.glassEdgeStrong',
              },
              children: [
                {
                  type: 'icon',
                  symbol: 'play-fill',
                  style: { width: '16px', height: '16px', color: '$ui.ink' },
                },
              ],
            },
          ],
        },
        playedBadge,
        {
          type: 'box',
          when: [{ test: 'card.hasProgress' }],
          style: {
            position: 'absolute',
            left: '8px',
            right: '8px',
            bottom: '8px',
            height: '3px',
            'border-radius': '2px',
            'background-color': '$ui.trackStrong',
            'overflow-x': 'hidden',
            'overflow-y': 'hidden',
          },
          children: [
            {
              type: 'box',
              style: { height: '3px', width: '{card.progressPct}%', 'background-color': '$ui.accent' },
            },
          ],
        },
      ],
    },
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'column', flex: '1', 'min-width': '0px', gap: '6px' },
      children: [
        {
          type: 'text',
          text: '{episode.numberTitle}',
          role: 'heading',
          level: 3,
          style: { 'font-size': '18px', 'font-weight': '600', 'line-clamp': '2' },
          small: { 'font-size': '15px' },
        },
        {
          type: 'text',
          text: '{episode.facts}',
          style: { color: '$ui.inkQuiet', 'font-size': '12px', 'font-variant-numeric': 'tabular-nums' },
        },
        {
          type: 'text',
          when: [{ test: 'card.summary' }, { test: 'env.small', not: true }],
          text: '{card.summary}',
          style: {
            color: '$ui.inkSecondary',
            'font-size': '14px',
            'line-clamp': '2',
            'line-height': '1.55',
            'max-width': '46rem',
          },
        },
      ],
    },
    {
      type: 'box',
      when: [{ test: 'env.small', not: true }, { test: 'episode.unreleased', not: true }],
      press: { action: 'play', arg: '{card.id}' },
      label: '{episode.playLabel}',
      style: {
        position: 'relative',
        width: '44px',
        height: '44px',
        'box-sizing': 'border-box',
        padding: '13px',
        'flex-shrink': '0',
        'border-radius': '$ui.radiusControl',
        border: '1px solid $ui.glassEdge',
        'background-color': '$ui.control',
        'backdrop-filter': 'blur(20px) saturate(1.3)',
      },
      hover: { 'background-color': '$ui.controlHover' },
      focus: { 'box-shadow': focusRing },
      children: [{ type: 'icon', symbol: 'play-fill', style: { width: '16px', height: '16px' } }],
    },
  ],
};

const seasons: Node = {
  type: 'box',
  when: [ready, { test: 'detail.hasSeasons' }],
  testId: 'season-shelf',
  children: [
    { type: 'box', style: side, small: sideSmall, children: [sectionHeading('seasons')] },
    {
      type: 'box',
      style: {
        ...side, display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start',
        gap: '20px', 'overflow-x': 'auto', 'overflow-y': 'hidden',
        'padding-top': '20px', 'padding-bottom': '16px',
      },
      small: { ...sideSmall, gap: '14px' },
      states: [{ when: [shortLandscape], style: { 'padding-top': '14px', 'padding-bottom': '8px' } }],
      children: [{ type: 'repeat', over: 'detail.seasons', item: seasonPoster }],
    },
  ],
};

const seasonHeader: Node = {
  type: 'box',
  when: [ready, is('detail.kind', 'season')],
  style: {
    ...side, display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start',
    gap: 'clamp(16px, 3vw, 48px)', 'padding-top': '84px',
  },
  small: { ...sideSmall, 'padding-top': 'calc(76px + env(safe-area-inset-top))' },
  states: [{ when: [shortLandscape, { ...small, not: true }], style: { 'padding-top': '28px' } }],
  children: [
    {
      type: 'image', when: [{ test: 'detail.poster' }], src: '{detail.poster}', alt: '',
      style: {
        width: 'clamp(112px, min(23vw, 29vh), 260px)', 'aspect-ratio': '2 / 3', 'object-fit': 'cover',
        'flex-shrink': '0', 'border-radius': cardRadius(2),
      },
      states: [{ when: [shortLandscape], style: { width: 'clamp(86px, 29vh, 128px)' } }],
    },
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'column', flex: '1', 'min-width': '0px', gap: '12px' },
      children: [
        { type: 'text', when: [{ test: 'detail.showName' }], text: '{detail.showName}', style: { color: '$ui.inkQuiet', 'font-size': '14px' } },
        {
          type: 'text', text: '{detail.name}', role: 'heading', level: 1,
          style: { ...display, 'font-size': 'clamp(26px, 4vw, 64px)', 'line-height': '1.1' },
        },
        { type: 'text', when: [{ test: 'detail.yearLabel' }], text: '{detail.yearLabel}', style: { color: '$ui.inkSecondary' } },
        {
          ...summary,
          style: { ...summary.style, color: '$ui.inkSecondary', 'font-size': '15px', 'line-height': '1.55', 'max-width': '46rem' },
        },
        {
          type: 'box',
          style: titleActionRow,
          small: { gap: '10px 8px' },
          children: [
            detailPlay,
            clientLaunchUnavailable,
            { type: 'widget', widget: 'titleActions', when: [{ ...shortLandscape, not: true }] },
            { type: 'widget', widget: 'titleActions', when: [shortLandscape, { test: 'detail.hasEpisodes', not: true }] },
          ],
        },
        clientRestart,
        clientResume,
      ],
    },
  ],
};

export const episodes: Node = {
  type: 'box',
  when: [{ test: 'env.load', is: 'eq', value: 'ready' }, { test: 'detail.hasEpisodes' }, { test: 'detail.hasSeasons', not: true }],
  motion: enter(480),
  style: { display: 'flex', 'flex-direction': 'column', gap: '24px', ...side },
  small: { gap: '18px', ...sideSmall },
  children: [
    {
      type: 'box',
      style: {
        display: 'flex',
        'flex-direction': 'row',
        'align-items': 'flex-end',
        'justify-content': 'space-between',
        'flex-wrap': 'wrap',
        gap: '16px',
      },
      states: [{ when: [shortLandscape, is('detail.kind', 'season')], style: { 'align-items': 'center' } }],
      children: [
        {
          type: 'text',
          text: '{t:ui.episodes}',
          role: 'heading',
          level: 2,
          style: { ...display, 'font-size': '38px' },
          small: { 'font-size': '30px' },
        },
        { type: 'widget', widget: 'titleActions', when: [shortLandscape, is('detail.kind', 'season')] },
      ],
    },
    // The episodes sit flush (each row draws its own padding and rule).
    {
      type: 'box',
      style: { display: 'flex', 'flex-direction': 'column' },
      children: [{ type: 'repeat', over: 'detail.episodes', item: episodeRow }],
    },
  ],
};

// An extra (trailer, featurette): a glass tile that plays, or says it is unavailable.
export const extraTile = (ready: boolean): Node =>
  ({
    type: 'box',
    ...(ready ? { active: { scale: '0.97' } } : {}),
    when: [{ test: 'extra.ready', not: !ready }],
    ...(ready ? { press: { action: 'playExtra', arg: '{extra.id}' } } : {}),
    label: '{extra.name}',
    style: {
      ...ghost,
      position: 'relative',
      'border-radius': '16px',
      width: '318px',
      height: '76px',
      padding: '12px',
      'box-sizing': 'border-box',
      'flex-shrink': '0',
      ...(ready ? {} : { opacity: '0.42' }),
    },
    small: { width: '258px', height: '72px' },
    ...(ready
      ? {
          hover: { 'background-color': '$ui.controlHover', 'border-color': '$ui.glassEdgeStrong' },
          focus: { 'box-shadow': focusRing },
        }
      : {}),
    children: [
      {
        type: 'box',
        style: {
          display: 'flex',
          'flex-direction': 'row',
          gap: '14px',
          'align-items': 'center',
          height: '100%',
        },
        children: [
          {
            type: 'box',
            style: {
              width: '40px',
              height: '40px',
              'border-radius': '20px',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'center',
              'background-color': ready ? '$ui.ink' : '$ui.control',
              'flex-shrink': '0',
            },
            children: [
              {
                type: 'icon',
                symbol: ready ? 'play-fill' : 'lock',
                style: { width: '14px', height: '14px', color: ready ? '$ui.inkInverse' : '$ui.inkQuiet' },
              },
            ],
          },
          {
            type: 'box',
            style: {
              display: 'flex',
              'flex-direction': 'column',
              gap: '4px',
              flex: '1',
              'min-width': '0px',
              'text-align': 'left',
            },
            children: [
              {
                type: 'text',
                text: '{extra.name}',
                style: { 'font-size': '15px', 'font-weight': '600', 'line-clamp': '2' },
              },
              ...(ready
                ? []
                : [
                    {
                      type: 'text',
                      text: '{t:ui.notAvailableYet}',
                      style: { 'font-size': '12px', color: '$ui.inkQuiet' },
                    } as Node,
                  ]),
            ],
          },
        ],
      },
    ],
  }) as Node;
export const extras: Node = {
  type: 'box',
  when: [{ test: 'env.load', is: 'eq', value: 'ready' }, { test: 'detail.hasExtras' }],
  motion: enter(520),
  style: { display: 'flex', 'flex-direction': 'column', gap: '16px' },
  children: [
    {
      ...sectionHeading('extras'),
      style: { ...display, 'font-size': '34px', ...side },
      small: { 'font-size': '28px', ...sideSmall },
    } as Node,
    {
      type: 'box',
      style: {
        display: 'flex',
        'flex-direction': 'row',
        gap: '14px',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        'scrollbar-width': 'none',
        ...side,
        'padding-top': '4px',
        'padding-bottom': '8px',
      },
      small: { ...sideSmall },
      children: [
        {
          type: 'repeat',
          over: 'detail.extras',
          item: {
            type: 'box',
            style: { display: 'flex', 'flex-shrink': '0' },
            children: [extraTile(true), extraTile(false)],
          },
        },
      ],
    },
  ],
};

// The cast: round portraits (or initials) with names and roles.
export const cast: Node = {
  type: 'box',
  when: [{ test: 'env.load', is: 'eq', value: 'ready' }, { test: 'detail.hasCast' }],
  motion: enter(560),
  style: { display: 'flex', 'flex-direction': 'column', gap: '16px' },
  children: [
    {
      type: 'box',
      style: {
        display: 'flex',
        'flex-direction': 'row',
        'align-items': 'center',
        'justify-content': 'space-between',
        ...side,
      },
      small: { ...sideSmall },
      children: [sectionHeading('featuring')],
    },
    {
      type: 'box',
      style: {
        display: 'flex',
        'flex-direction': 'row',
        gap: '20px',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        'scrollbar-width': 'none',
        'mask-image': 'linear-gradient(90deg, black 0%, black 94%, transparent 100%)',
        ...side,
        'padding-top': '4px',
        'padding-bottom': '8px',
      },
      small: { gap: '14px', ...sideSmall },
      children: [
        {
          type: 'repeat',
          over: 'detail.cast',
          item: {
            type: 'box',
            press: { action: 'person', arg: '{person.name}' }, label: '{person.name}',
            focus: { 'box-shadow': focusRing },
            style: {
              display: 'flex',
              'flex-direction': 'column',
              width: '112px',
              'flex-shrink': '0',
              gap: '8px',
              'align-items': 'center',
              'text-align': 'center',
            },
            small: { width: '84px' },
            children: [
              {
                type: 'box',
                style: {
                  position: 'relative',
                  display: 'flex',
                  'align-items': 'center',
                  'justify-content': 'center',
                  width: '100px',
                  height: '100px',
                  'border-radius': '$ui.radiusControl',
                  'overflow-x': 'hidden',
                  'overflow-y': 'hidden',
                  'background-image': placeholder(135),
                  'box-shadow': '0px 0px 0px 1px $ui.glassEdgeStrong, 0px 12px 28px -14px $ui.shadow',
                },
                small: { width: '76px', height: '76px' },
                children: [
                  {
                    type: 'image',
                    when: [{ test: 'person.portrait' }],
                    src: '{person.portrait}',
                    alt: '',
                    fade: true,
                    style: {
                      position: 'absolute',
                      inset: '0px',
                      width: '100%',
                      height: '100%',
                      'object-fit': 'cover',
                      transition: 'opacity 420ms cubic-bezier(0.16, 1, 0.3, 1)',
                    },
                  },
                  {
                    type: 'text',
                    when: [{ test: 'person.portrait', not: true }],
                    text: '{person.initials}',
                    style: { ...display, 'font-size': '36px', color: '$ui.inkSecondary' },
                    small: { 'font-size': '28px' },
                  },
                ],
              },
              {
                type: 'text',
                text: '{person.name}',
                style: { 'font-size': '13px', 'font-weight': '600', 'line-clamp': '2', color: '$ui.ink' },
              },
              {
                type: 'text',
                when: [{ test: 'person.role' }],
                text: '{person.role}',
                style: { 'font-size': '12px', color: '$ui.inkQuiet', 'line-clamp': '2' },
              },
            ],
          },
        },
      ],
    },
  ],
};

export const crew: Node = {
  type: 'box',
  when: [{ test: 'env.load', is: 'eq', value: 'ready' }, { test: 'detail.crewLine' }],
  motion: enter(580),
  style: { display: 'flex', 'flex-direction': 'column', gap: '12px', ...side },
  small: { ...sideSmall },
  children: [
    sectionHeading('behindTheStory'),
    {
      type: 'text',
      text: '{detail.crewLine}',
      style: { 'font-size': '15px', color: '$ui.inkSecondary', 'line-height': '1.7', 'max-width': '48rem' },
    },
  ],
};

export const related: Node = {
  type: 'repeat',
  over: 'detail.related',
  when: [ready, { test: 'detail.pluginContainer', not: true }],
  item: { type: 'use', template: 'velaRelatedRow', motion: enter(600) },
};

const pluginItems: Node = {
  type: 'repeat', over: 'detail.pluginItems', when: [ready, { test: 'detail.pluginContainer' }],
  item: {
    type: 'box', style: { display: 'flex', 'flex-direction': 'column', gap: '14px' },
    children: [
      { type: 'text', role: 'heading', level: 2, text: '{row.name}', style: { ...eyebrow, ...side }, small: { ...sideSmall } },
      { ...titleGrid, testId: 'plugin-container-items',
        children: [{ type: 'repeat', over: 'row.items', item: gridCard }] } as Node,
    ],
  },
};

export const detailSections: Node[] = [
  { ...band, when: [ready, { ...is('detail.kind', 'season'), not: true }] },
  pluginItems,
  seasonHeader,
  pendingSection('detail.seasonsPending', '{t:ui.seasons}'),
  seasons,
  {
    ...pendingSection('detail.episodesPending', '{t:ui.episodes}'),
    when: [ready, { test: 'detail.episodesPending' }, { test: 'detail.hasSeasons', not: true }],
  },
  episodes,
  pendingSection('detail.extrasPending', '{t:ui.extras}'),
  extras,
  cast,
  crew,
  related,
];

export const titleLoading: Node = {
  type: 'box',
  when: [is('env.load', 'loading')],
  role: 'status',
  testId: 'title-loading-skeleton',
  label: '{t:ui.openingTitle}',
  style: {
    display: 'flex',
    'flex-direction': 'column',
    gap: '18px',
    ...side,
    'padding-top': 'clamp(72px, 28vh, 240px)',
    'padding-bottom': '48px',
    'background-image': `radial-gradient(ellipse 90% 60% at 30% 20%, $ui.skeleton 0%, ${veil(0)} 70%)`,
  } as Style,
  small: { ...sideSmall } as Style,
  children: [
    bone('90px', '10px', 4),
    {
      type: 'text', testId: 'title-opening-heading', text: '{env.openingTitle}',
      when: [{ test: 'env.openingTitle' }], role: 'heading', level: 1,
      style: { ...display, 'font-size': '56px', 'line-height': '1.08' },
      small: { 'font-size': '36px' },
    },
    { ...bone('min(620px, 60%)', '72px', 10, { width: '85%', height: '44px' }),
      when: [{ test: 'env.openingTitle', not: true }] },
    bone('260px', '14px', 4),
    bone('min(560px, 55%)', '52px', 8, { width: '100%' }),
    bone('170px', '56px', 28),
  ],
};
// The close button's strip across the frame's top.
const closeStrip: BoxNode = {
  type: 'box',
  role: 'group',
  label: '{t:ui.close}',
  style: {
    position: 'absolute',
    top: '0px',
    left: '0px',
    right: '0px',
    'z-index': '10',
    display: 'flex',
    'flex-direction': 'row',
    'justify-content': 'flex-end',
    padding: '20px',
    'pointer-events': 'none',
  },
  // On a phone the page is full-bleed under the shell's bar and tabs: the button sits below them.
  small: { 'padding-top': 'calc(56px + env(safe-area-inset-top))', 'padding-right': '16px' },
  children: [
    {
      type: 'box',
      press: { action: 'back' },
      label: '{t:ui.close}',
      testId: 'detail-close',
      style: {
        'pointer-events': 'auto',
        width: '44px',
        height: '44px',
        'box-sizing': 'border-box',
        padding: '13px',
        'border-radius': '22px',
        border: '1px solid $ui.glassEdge',
        'background-color': '$ui.glass',
        'backdrop-filter': 'blur(20px) saturate(1.3)',
      },
      children: [{ type: 'icon', symbol: 'close', style: { width: '18px', height: '18px' } }],
    },
  ],
};

// The page frame; the scrim, blur and dissolve behind it are the route column's (the foundation's).
// The frame starts below the shell's bar and fills the rest of the modal, leaving the
// scroll region inside it as the only vertical scroller.
export const title: BoxNode = {
  type: 'box',
  // The web host closes the page on a click that lands here but outside the frame.
  testId: 'detail-route',
  style: {
  flex: '1',
  'min-height': '0px',
  'overflow-y': 'hidden',
  display: 'flex',
  'flex-direction': 'column',
  color: '$ui.ink',
  'font-family': sans,
  },
  children: [
  {
  type: 'box',
  motion: 'velaOpen',
  testId: 'detail-frame',
  style: {
position: 'relative',
display: 'flex',
'flex-direction': 'column',
flex: '1',
'min-height': '0px',
'overflow-x': 'hidden',
'overflow-y': 'hidden',
'border-radius': '$ui.radiusPanel',
'background-color': '$ui.page',
'box-shadow': '0px 50px 160px $ui.shadow, 0px 0px 0px 1px $ui.glassEdge',
margin: '4vh 4%',
'margin-top': 'max(4vh, 92px)',
  },
  small: { 'border-radius': '0px', margin: '0px', 'margin-top': '0px' },
  states: [{ when: [shortLandscape, { ...small, not: true }], style: {
    'margin-top': 'calc(64px + env(safe-area-inset-top))',
    'margin-bottom': 'calc(8px + env(safe-area-inset-bottom))',
  } }],
  children: [
// The close button stands in a strip across the frame's top. On a TV the strip is a focus
// region: up from anything at the top of the page lands on the button, which tvOS's focus
// engine (moving only to what lies in line) otherwise never reaches from the left-hand
// actions. The strip takes no pointer itself.
{ ...closeStrip, when: [{ ...small, not: true }] },
{
  type: 'box',
  id: '{env.route}-scroll-{env.entry}',
  role: 'region',
  style: {
    flex: '1',
    'min-height': '0px',
    // Scrolls vertically only. An overflow-x: hidden here becomes overflow: hidden on
    // native and on the web, which stops the region scrolling at all.
    'overflow-y': 'auto',
    display: 'flex',
    'flex-direction': 'column',
    gap: '52px',
    'padding-bottom': '72px',
  },
  small: { gap: '36px', position: 'relative' },
  states: [{ when: [shortLandscape, is('detail.kind', 'season')], style: { gap: '8px' } }],
  children: [
    titleLoading,
    failure('{env.loadMessage}'),
    ...detailSections,
    // A phone's close button scrolls away with the page instead of floating over it
    // so it leaves the content viewport clear.
    { ...closeStrip, when: [small] },
  ],
},
  ],
  },
  ],
};
