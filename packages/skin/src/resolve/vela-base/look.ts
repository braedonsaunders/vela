import type { Condition, Node, Style } from '@vela/protocol/skin';
import { controlHeightRows } from '../../control-height';
import { hexColour, luminance, parseColour, towards } from '../../screen/colour';
import type { UiTokens } from '../ui-defaults';

export const gutter: Style = { 'padding-left': 'max(28px, 4vw)', 'padding-right': 'max(28px, 4vw)' } as Style;
export const gutterSmall = { 'padding-left': '18px', 'padding-right': '18px' } as Style;
export const sans = '$ui.font';
export const detailMetadataSize = 14;
// The document's page at an alpha: veils and fades over art, so a light document fades to its paper.
export const veil = (pct: number) => `color-mix(in srgb, $ui.page ${pct}%, transparent)`;
// A card or still with no picture: the raised surface, lifted toward the ink at its top corner.
// A card's corner: the document's card radius, or that much tighter (Cinematic's posters are 12px of 14).
export const cardRadius = (tighter: number) => `max(0px, $ui.radiusCard - ${tighter}px)`;
export const placeholder = (angle: number) =>
  `linear-gradient(${angle}deg, color-mix(in srgb, $ui.raised 86%, $ui.ink) 0%, $ui.raised 100%)`;
export const enter = (delay: number) => `velaEnter${delay}`;
export const enterPresets = Object.fromEntries(
  [0, 60, 80, 120, 140, 160, 200, 220, 260, 280, 300, 340, 380, 400, 420, 440, 480, 500, 520, 560, 580, 600].map(
    d => [
      enter(d),
      {
        keyframes: 'rise',
        duration: 640,
        delay: d,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'both' as const,
        still: { keyframes: 'dissolve', duration: 240 },
      },
    ],
  ),
);

const pillInk: Style = { 'background-color': '$ui.ink', color: '$ui.inkInverse' };

// A pill button at compiled Cinematic's height. Its GhostPill drew that height inside a 1px
// border (content-box); this box is border-box, so a ghost pill is two pixels taller and draws
// the same.
export const pill = (primary: boolean, height = 56): Style =>
  ({
    display: 'flex',
    'align-items': 'center',
    'justify-content': 'center',
    'box-sizing': 'border-box',
    ...controlHeightRows(`${primary ? height : height + 2}px`),
    'border-radius': '$ui.radiusControl',
    'padding-left': primary ? '28px' : '24px',
    'padding-right': primary ? '32px' : '26px',
    border: primary ? 'none' : '1px solid $ui.glassEdge',
    ...(primary ? pillInk : { 'background-color': '$ui.control', color: '$ui.ink' }),
    'backdrop-filter': primary ? 'none' : 'blur(20px) saturate(1.3)',
    'font-weight': primary ? '650' : '600',
    transition: 'background-color 180ms linear, scale 360ms cubic-bezier(0.16, 1, 0.3, 1)',
  }) as Style;

// The compact scale: how every phone (`small`) control draws, as one set of sizes rather than
// per-screen tweaks. A labelled button is 44pt; the chrome's round icon buttons, its section pill
// and the toolbar chips draw at 36pt inside a 44pt touch target; the top bar is 48pt.
export const phone = { bar: 48, button: 44, chrome: 36, target: 44 } as const;
// Where content starts below the phone bar (the safe area above it).
export const belowBar = (extra = 0): string => `calc(${phone.bar + extra}px + env(safe-area-inset-top))`;
// A labelled pill at the compact scale: 44pt, and taller rather than clipped when the viewer's
// text size grows (Dynamic Type), so it holds a minimum height, not a fixed one.
export const pillSmall = (primary: boolean): Style =>
  ({
    height: 'auto',
    ...controlHeightRows(`${phone.button}px`),
    'padding-left': primary ? '18px' : '16px',
    'padding-right': primary ? '20px' : '18px',
    'justify-content': 'center',
  }) as Style;
// A round icon button at the compact scale: drawn at `size` inside a 44pt target. The target is
// the pressable box; the circle is its child (`chromeDisc`), lit by the box's group hover and focus.
export const chromeTarget: Style = {
  position: 'relative',
  width: `${phone.target}px`,
  height: `${phone.target}px`,
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'center',
  'flex-shrink': '0',
} as Style;
export const chromeDisc = (size: number = phone.chrome): Style =>
  ({
    width: `${size}px`,
    height: `${size}px`,
    'box-sizing': 'border-box',
    display: 'flex',
    'align-items': 'center',
    'justify-content': 'center',
    'border-radius': '$ui.radiusControl',
    border: '1px solid $ui.glassEdge',
    'background-color': '$ui.control',
    'backdrop-filter': 'blur(20px) saturate(1.3)',
    transition: 'background-color 180ms linear',
  }) as Style;

// The brand lockup (apps/vela/assets/brand, two-tone), one image node.
export const markSize = (size: number): Style => ({
  width: `${+(size * 2.629).toFixed(3)}px`,
  height: `${size}px`,
});
export const wordmark = (size: number, small: number): Node => ({
  type: 'image',
  src: 'assets/brand/vela-lockup.svg',
  alt: '',
  style: markSize(size),
  small: markSize(small),
});

// The keyboard ring for pill and icon buttons.
export const focusRing = '0px 0px 0px 2px $ui.page, 0px 0px 0px 4px $ui.accent';

/** Use the shared ring geometry and keep its outer edge legible against the tab strip. */
export function tabFocusRing(ui: Pick<UiTokens, 'page' | 'accent'>): string {
  const page = parseColour(ui.page);
  const accent = parseColour(ui.accent);
  const background = page ? luminance(hexColour({ ...page, a: 1 })) : 0;
  const foreground = accent && page ? parseColour(towards(ui.page, ui.accent, accent.a)) : undefined;
  const ink = foreground ? luminance(hexColour({ ...foreground, a: 1 })) : background;
  const contrast = (Math.max(background, ink) + 0.05) / (Math.min(background, ink) + 0.05);
  const outer = contrast >= 3 ? '$ui.accent' : background > 0.179 ? '#000000' : '#ffffff';
  return focusRing.replace('$ui.accent', outer);
}
export const filledPillFocus = (still: boolean): Style => ({
  ...pillInk,
  'backdrop-filter': 'none',
  'box-shadow': focusRing,
  ...(still ? {} : { scale: '1.05' }),
});
export const navFocus: Style = { 'background-color': '$ui.focusFill', color: '$ui.ink', outline: 'none' };

export const small: Condition = { test: 'env.small' };
export const shortLandscape: Condition = { test: 'env.shortLandscape' };
// Waiting marks, as compiled cinematic draws them: three breathing dots (still under
// reduced motion) and shimmering skeleton blocks.
export const pulse: Node = { type: 'widget', widget: 'contentLoader', params: { inline: 'true' } };
export const skeleton = (style: Style, small?: Style): Node => ({
  type: 'box',
  style: {
    'flex-shrink': '0',
    'overflow-x': 'hidden',
    'overflow-y': 'hidden',
    'background-color': '$ui.skeleton',
    ...style,
  },
  ...(small ? { small } : {}),
  children: [
    {
      type: 'box',
      when: [{ test: 'env.still', not: true }],
      motion: 'velaShimmer',
      style: {
        width: '100%',
        height: '100%',
        'background-image': `linear-gradient(90deg, ${veil(0)} 0%, $ui.skeletonLight 50%, ${veil(0)} 100%)`,
      },
    },
  ],
});
export const rowSkeleton: Node = {
  type: 'box',
  style: { display: 'flex', 'flex-direction': 'column', gap: '18px', 'padding-bottom': '28px' },
  children: [
    {
      type: 'box',
      style: { ...gutter },
      small: { ...gutterSmall },
      children: [skeleton({ width: '180px', height: '20px', 'border-radius': '6px' })],
    },
    {
      type: 'box',
      style: {
        display: 'flex',
        'flex-direction': 'row',
        gap: '18px',
        'overflow-x': 'hidden',
        'overflow-y': 'hidden',
        ...gutter,
      },
      small: { gap: '12px', ...gutterSmall },
      children: Array.from(
        { length: 8 },
        () =>
          ({
            type: 'box',
            style: { display: 'flex', 'flex-direction': 'column', gap: '10px', 'flex-shrink': '0' },
            children: [
              skeleton(
                {
                  width: 'clamp(150px, 12.4vw, 232px)',
                  height: 'clamp(225px, 18.6vw, 348px)',
                  'border-radius': cardRadius(2),
                },
                { width: '132px', height: '198px' },
              ),
              skeleton({ width: '70%', height: '12px', 'border-radius': '4px' }),
            ],
          }) as Node,
      ),
    },
  ],
};

// The title page as a route (a first cut: the full Detail is the UI lead's conversion).
// The title page, as compiled cinematic draws it (skins/cinematic/detail.contract).
export const side: Style = {
  'padding-left': 'max(32px, 5.5vw)',
  'padding-right': 'max(32px, 5.5vw)',
} as Style;
export const sideSmall: Style = { 'padding-left': '20px', 'padding-right': '20px' } as Style;
export const display: Style = {
  'font-family': '$ui.fontDisplay',
  'font-weight': '400',
  'letter-spacing': '-0.01em',
  'line-height': '0.98',
} as Style;
export const eyebrow: Style = {
  'font-size': '12px',
  'font-weight': '600',
  'letter-spacing': '0.24em',
  'text-transform': 'uppercase',
} as Style;
export const ghost: Style = {
  border: '1px solid $ui.glassEdge',
  'border-radius': '$ui.radiusControl',
  'background-color': '$ui.control',
  'backdrop-filter': 'blur(20px) saturate(1.3)',
  color: '$ui.ink',
  'font-weight': '600',
  transition: 'background-color 180ms linear',
} as Style;
export const sectionHeading = (key: string): Node => ({
  type: 'text',
  text: `{t:ui.${key}}`,
  role: 'heading',
  level: 2,
  style: { ...display, 'font-size': '34px' },
  small: { 'font-size': '28px' },
});

// Loading and failure (status: true), as compiled cinematic's Status draws them: home's
// shape in skeletons while it loads, the title's while it opens, and a quiet empty state
// with Try again when either fails.
export const is = (test: string, value: string): Condition => ({ test, is: 'eq', value });
export const ready: Condition = is('env.load', 'ready');
export const bone = (width: string, height: string, radius: number, small?: Style): Node =>
  skeleton({ width, height, 'border-radius': `${radius}px` }, small);
// A centred, quiet moment: an icon in a glass ring, a display title and a line of help.
export const emptyState = (icon: string, title: string, message: string): Node => ({
  type: 'box',
  role: 'status',
  motion: enter(80),
  style: {
    display: 'flex',
    'flex-direction': 'column',
    'align-items': 'center',
    'text-align': 'center',
    gap: '14px',
    padding: '56px 24px 72px',
  },
  children: [
    {
      type: 'box',
      style: {
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '64px',
        height: '64px',
        'border-radius': '32px',
        'background-color': '$ui.glass',
        border: '1px solid $ui.glassEdge',
        'box-shadow': 'inset 0px 1px 0px $ui.glassEdgeStrong',
        'margin-bottom': '6px',
      } as Style,
      children: [
        { type: 'icon', symbol: icon, style: { width: '24px', height: '24px', color: '$ui.accent' } },
      ],
    },
    { type: 'text', text: title, style: { ...display, 'font-size': '32px' } },
    {
      type: 'text',
      text: message,
      style: { 'font-size': '15px', color: '$ui.inkSecondary', 'line-height': '1.55', 'max-width': '28rem' },
    },
  ],
});
export const failure = (message: string): Node => ({
  type: 'box',
  when: [is('env.load', 'failed')],
  style: { display: 'flex', 'flex-direction': 'column', gap: '4px' },
  children: [
    emptyState('alert', '{t:ui.somethingWentQuiet}', message),
    {
      type: 'box',
      when: [{ test: 'env.canRetry' }],
      style: { display: 'flex', 'flex-direction': 'row', 'justify-content': 'center' },
      children: [
        {
          type: 'box',
          press: { action: 'retry' },
          label: '{t:ui.tryAgain}',
          style: {
            ...pill(true),
            position: 'relative',
            height: '44px',
            'padding-left': '24px',
            'padding-right': '24px',
            'font-size': '14px',
          },
          hover: { 'background-color': '$ui.inkHover' },
          focus: { 'box-shadow': focusRing },
          children: [{ type: 'text', text: '{t:ui.tryAgain}' }],
        },
      ],
    },
  ],
});
