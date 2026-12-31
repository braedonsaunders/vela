// The shell: the pill-shaped bar (wordmark, destinations, search, profile), the profile menu, and the
// dotted paper (or the night ground on Live TV) behind every page.
import type { Condition, Node, ProfileMenuLook, Style } from '../../../skin';
import {
  Bubble,
  COMPACT,
  Extra,
  Label,
  Puffy,
  asset,
  bubble,
  col,
  fredoka,
  gutter,
  gutterSmall,
  icon,
  inset0,
  is,
  mascot,
  not,
  pixelFace,
  press94,
  puffy,
  ring,
  row,
  set,
  sz,
} from './look';

// The Vela mark redrawn in outlined pixels, beside the name in pixel type.
export const wordmark = (size: number): Node[] => [
  { type: 'image', src: asset('vela-mark.svg'), alt: '', style: sz(size * 1.05) },
  {
    type: 'text',
    text: '{s:vela}',
    style: {
      'font-family': pixelFace,
      'font-weight': '700',
      'font-size': `${size}px`,
      'line-height': '1',
      'letter-spacing': '0.04em',
      color: '$ink',
      'text-shadow': '3px 3px 0px $pink-soft',
    },
  },
];

// A destination pill (slots.contract NavItem): the current one is a pink candy whose
// pixel icon wiggles in; on phones every pill is a white sticker.
export const pillBase: Style = {
  ...row,
  position: 'relative',
  gap: '8px',
  'align-items': 'center',
  'flex-shrink': '0',
  height: '42px',
  'box-sizing': 'border-box',
  padding: '0px 16px',
  border: '2.5px solid $page-clear',
  'border-radius': '999px',
  'background-color': '$page-clear',
  'box-shadow': 'none',
  color: '$ink',
  'font-family': fredoka,
  cursor: 'pointer',
  transition: 'background-color 160ms linear, box-shadow 160ms linear',
};
export const pillOn: Style = {
  ...pillBase,
  'border-color': '$ink',
  'background-color': '$pink',
  'box-shadow': '0px 3px 0px $ink',
};
// Compact pills all wear the ink edge and shadow; only the current one is pink.
export const pillCompact: Style = {
  height: '42px',
  'border-color': '$ink',
  'box-shadow': '0px 3px 0px $ink',
};
export const compactC: Condition = { test: 'env.width', is: 'lt', value: COMPACT };
export const navItem = (
  label: string,
  iconName: (on: Condition[]) => Node[],
  on: Condition[],
  press: { action: 'home' | 'live' | 'library'; arg?: string },
  extra: Extra = {},
): Node =>
  ({
    type: 'box',
    press,
    label,
    testId: `nav-${label}`,
    ...extra,
    style: pillBase,
    below: { [COMPACT]: pillCompact },
    states: [
      { when: on, style: pillOn },
      { when: [compactC], style: { ...pillBase, 'background-color': '$card' } },
    ],
    a11y: { current: on },
    hover: { 'border-color': '$ink' },
    focus: { outline: 'none', 'background-color': '$ui.focusFill', 'border-color': 'transparent', 'box-shadow': 'none' },
    active: press94,
    children: [
      ...iconName(on),
      {
        type: 'text',
        text: label,
        style: { 'font-size': '15px', 'font-weight': '550', 'white-space': 'nowrap' },
        states: [{ when: on, style: { 'font-size': '15px', 'font-weight': '650', 'white-space': 'nowrap' } }],
      },
    ],
  }) as Node;
// The icon is drawn fresh when its pill comes on, so it wiggles in.
export const navIcon =
  (name: string, when: Condition[] = []) =>
  (on: Condition[]): Node[] => [
    icon(name, 13, 'ink', { when: [...when, ...on], motion: 'wiggle' }),
    ...on.map(c => icon(name, 13, 'ink-soft', { when: [...when, { ...c, not: !c.not }] })),
  ];
// Library icons by kind, exactly as the compiled skin chooses them.
export const libIcon = (on: Condition[]): Node[] => [
  ...navIcon('layers', [is('dest.kind', 'show')])(on),
  ...navIcon('star', [is('dest.kind', 'movie')])(on),
  ...navIcon('grid', [
    { test: 'dest.kind', is: 'ne', value: 'show' },
    { test: 'dest.kind', is: 'ne', value: 'movie' },
  ])(on),
];
// Home, the server's libraries in order (a live library opens the guide), and Live when
// the server offers it without a live library.
// `fit`: in the bar, a library waits in More while the bar has no room for it (`dest.more`).
export const destinations = (fit = false): Node[] => [
  navItem('{s:home}', navIcon('home'), [is('env.section', 'home')], { action: 'home' }),
  // One entry per library in server order: a live library opens Live TV.
  {
    type: 'repeat',
    over: 'nav.destinations',
    // A slot per library holding its one pill (none for a live library the viewer can't use).
    item: {
      type: 'box',
      ...(fit ? { when: [not('dest.more')] } : {}),
      style: { ...row, 'flex-shrink': '0' },
      states: [{ when: [is('dest.kind', 'live'), not('nav.showLive')], style: { display: 'none' } }],
      children: [
        navItem(
          '{dest.name}',
          navIcon('tv'),
          [is('env.section', 'live')],
          { action: 'live' },
          { when: [is('dest.kind', 'live'), set('nav.showLive')] },
        ),
        navItem(
          '{dest.name}',
          libIcon,
          [set('dest.on')],
          { action: 'library', arg: '{dest.id}' },
          { when: [{ test: 'dest.kind', is: 'ne', value: 'live' }] },
        ),
      ],
    },
  },
  navItem(
    '{s:live}',
    navIcon('tv'),
    [is('env.section', 'live')],
    { action: 'live' },
    { when: [set('nav.showLive'), not('env.hasLiveLibrary'), ...(fit ? [not('nav.liveMore')] : [])] },
  ),
  ...(fit ? [navMore] : []),
];

// More and its rows are 44px targets (the bar's own pills are 42px).
const tall = (node: Node): Node => {
  const box = node as Node & { style: Style; states: { when: Condition[]; style: Style }[] };
  return { ...box, style: { ...box.style, height: '44px' }, states: box.states.map(state => ({ ...state, style: { ...state.style, height: '44px' } })) } as Node;
};

// The destinations the bar had no room for, as pills in a card under More.
const moreMenu: Node = {
  type: 'box',
  id: 'mochi-more-menu',
  role: 'navigation',
  label: '{s:morePlaces}',
  when: [set('flag:more')],
  escape: 'more',
  returnFocus: 'mochi-more',
  motion: 'menuPop',
  style: {
    ...col,
    position: 'absolute',
    top: 'calc(100% + 22px)',
    right: '-6px',
    'z-index': '30',
    width: '260px',
    'max-height': '70vh',
    'overflow-y': 'auto',
    'box-sizing': 'border-box',
    padding: '12px',
    gap: '6px',
    border: '3px solid $ink',
    'border-radius': '24px',
    'background-color': '$card',
    color: '$ink',
    'box-shadow': '6px 6px 0px $lavender',
    'transform-origin': 'top right',
  },
  children: [
    {
      type: 'repeat',
      over: 'nav.destinations',
      when: [set('dest.more')],
      item: {
        type: 'box',
        style: { ...col, 'align-items': 'stretch' },
        states: [{ when: [is('dest.kind', 'live'), not('nav.showLive')], style: { display: 'none' } }],
        children: [
          tall(navItem('{dest.name}', navIcon('tv'), [is('env.section', 'live')], { action: 'live' },
            { when: [is('dest.kind', 'live'), set('nav.showLive')], testId: 'nav-more-{dest.id}' })),
          tall(navItem('{dest.name}', libIcon, [set('dest.on')], { action: 'library', arg: '{dest.id}' },
            { when: [{ test: 'dest.kind', is: 'ne', value: 'live' }], testId: 'nav-more-{dest.id}' })),
        ],
      },
    },
    {
      ...tall(navItem('{s:live}', navIcon('tv'), [is('env.section', 'live')], { action: 'live' }, { testId: 'nav-more-live' })),
      when: [set('nav.showLive'), not('env.hasLiveLibrary'), set('nav.liveMore')],
    },
  ],
};

// More: the bar keeps the pills it has room for (the renderer measures them) and the rest wait in a
// card under this pill, which turns pink while the place on show is one of them.
const moreOn: Condition[] = [set('nav.moreOn')];
const navMore: Node = {
  type: 'box',
  when: [set('nav.more')],
  style: { ...row, position: 'relative', 'flex-shrink': '0' },
  children: [
    {
      ...tall(navItem('{s:more}', navIcon('sparkle'), moreOn, { action: 'home' })),
      id: 'mochi-more',
      press: { action: 'only', arg: 'more', focus: 'mochi-more-menu' },
      label: '{s:morePlaces}',
      testId: 'nav-more',
      a11y: { current: moreOn, expanded: [set('flag:more')], haspopup: 'menu' },
    } as Node,
    moreMenu,
  ],
};

// The speech bubble under the search button (look.contract SpeechBubble, side "below"):
// shown on hover or focus, never over the open menu or on a compact bar.
export const searchTip: Node = {
  type: 'box',
  when: [not('flag:menu'), { test: 'env.width', is: 'gt', value: '719' }],
  style: {
    ...col,
    position: 'absolute',
    top: 'calc(100% + 12px)',
    left: '50%',
    translate: '-50% 0px',
    'z-index': '40',
    'pointer-events': 'none',
    display: 'none',
    'align-items': 'center',
  },
  groupHover: { display: 'flex' },
  groupFocus: { display: 'flex' },
  children: [
    {
      type: 'box',
      motion: 'bubble',
      style: { ...col, 'align-items': 'center', 'transform-origin': '50% 0%' },
      children: [
        {
          type: 'image',
          src: asset('tail-small-up.svg'),
          alt: '',
          style: { ...sz(16, 9), 'margin-bottom': '-2.5px', position: 'relative', 'z-index': '1' },
        },
        {
          type: 'text',
          text: '{s:search}',
          style: {
            'white-space': 'nowrap',
            padding: '6px 12px',
            'border-radius': '14px',
            border: '2.5px solid $ink',
            'background-color': '$card',
            color: '$ink',
            'font-family': fredoka,
            'font-size': '13px',
            'font-weight': '600',
            'box-shadow': '0px 3px 0px $ink',
          },
        },
      ],
    },
  ],
};

export const profileButton: Style = {
  ...Bubble,
  ...row,
  height: '44px',
  'padding-left': '4px',
  'padding-right': '16px',
  'justify-content': 'flex-start',
  gap: '8px',
  'background-color': '$card',
};
export const nav: Node = {
  type: 'box',
  role: 'navigation',
  label: '{s:mainNavigation}',
  when: [set('env.viewer')],
  motion: 'navIn',
  style: {
    ...col,
    position: 'relative',
    'z-index': '20',
    'flex-shrink': '0',
    'padding-top': '14px',
    ...gutter,
    'padding-bottom': '8px',
  },
  below: { [COMPACT]: { 'padding-top': '10px', ...gutterSmall, 'padding-bottom': '4px' } },
  children: [
    {
      type: 'box',
      style: {
        ...inset0,
        'margin-top': 'max(14px, env(safe-area-inset-top))',
        'margin-bottom': '8px',
        'margin-left': gutter['padding-left'],
        'margin-right': gutter['padding-right'],
        'pointer-events': 'none',
        border: '3px solid $ink',
        'border-radius': '999px',
        'background-color': '$card',
        'box-shadow': '0px 5px 0px $ink',
      },
      below: { [COMPACT]: {
        'margin-top': 'max(10px, env(safe-area-inset-top))',
        'margin-bottom': '4px',
        'margin-left': gutterSmall['padding-left'],
        'margin-right': gutterSmall['padding-right'],
        'border-radius': '30px',
      } },
    },
    {
      type: 'box',
      style: {
        ...row,
        height: '66px',
        'box-sizing': 'border-box',
        'padding-left': '22px',
        'padding-right': '10px',
        'align-items': 'center',
        gap: '10px',
        border: '3px solid transparent',
      },
      below: { [COMPACT]: { height: '56px', 'padding-left': '14px', 'padding-right': '8px', gap: '6px' } },
      children: [
        {
          type: 'box',
          press: { action: 'home' },
          label: '{s:velaHome}',
          controlStates: false,
          style: {
            ...row,
            position: 'relative',
            'align-items': 'center',
            gap: `${26 * 0.24}px`,
            'margin-right': '18px',
            'flex-shrink': '0',
            color: '$ink',
          },
          below: { [COMPACT]: { gap: `${22 * 0.24}px`, 'margin-right': '0px' } },
          children: [
            {
              type: 'box',
              style: { ...row, 'align-items': 'center', gap: `${26 * 0.24}px` },
              below: { [COMPACT]: { display: 'none' } },
              children: wordmark(26),
            },
            {
              type: 'box',
              style: { display: 'none' },
              below: { [COMPACT]: { ...row, 'align-items': 'center', gap: `${22 * 0.24}px` } },
              children: wordmark(22),
            },
          ],
        },
        // The bar keeps the destinations it has room for and More the rest (`fit`); compact bars
        // move them all to a strip below.
        {
          type: 'box',
          style: {
            ...row,
            position: 'relative',
            flex: '1',
            'min-width': '0px',
            'align-items': 'center',
          },
          below: { [COMPACT]: { display: 'none' } },
          children: [
            {
              type: 'box',
              fit: 'nav',
              style: { ...row, gap: '4px', 'align-items': 'center', 'max-width': '100%' },
              children: destinations(true),
            },
          ],
        },
        { type: 'box', style: { display: 'none' }, below: { [COMPACT]: { display: 'flex', flex: '1' } } },
        {
          type: 'box',
          group: true,
          style: { ...row, position: 'relative', 'flex-shrink': '0' },
          children: [
            {
              type: 'box',
              press: { action: 'search' },
              label: '{s:search}',
              style: { ...Bubble, ...sz(44), 'background-color': '$butter-soft' },
              ...bubble,
              children: [icon('search', 18)],
            },
            searchTip,
          ],
        },
        // The profile button, washed pink while its menu is open.
        {
          type: 'box',
          id: 'profile-menu-trigger',
          press: { action: 'toggle', arg: 'menu' },
          label: '{s:profileAndAppearance}',
          testId: 'profile-menu',
          a11y: { expanded: [set('flag:menu')] },
          style: profileButton,
          states: [
            { when: [set('flag:menu')], style: { ...profileButton, 'background-color': '$pink-wash' } },
          ],
          below: { [COMPACT]: { 'padding-right': '4px' } },
          ...bubble,
          children: [
            {
              type: 'text',
              text: '{env.viewerInitial}',
              style: {
                ...sz(32),
                'border-radius': '16px',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                'font-family': pixelFace,
                'font-size': '16px',
                'font-weight': '700',
                color: '$ink',
                'background-color': '$pink-soft',
                border: '2px solid $ink',
                'box-sizing': 'border-box',
              },
            },
            {
              type: 'text',
              text: '{env.viewer}',
              style: {
                'font-size': '15px',
                'font-weight': '600',
                'max-width': '140px',
                'white-space': 'nowrap',
                'overflow-x': 'hidden',
                'text-overflow': 'ellipsis',
              },
              below: { [COMPACT]: { display: 'none' } },
            },
          ],
        },
      ],
    },
    // Compact: the destinations as a strip under the bar.
    {
      type: 'box',
      style: { display: 'none' },
      below: {
        [COMPACT]: {
          ...row,
          gap: '8px',
          'align-items': 'center',
          'overflow-x': 'auto',
          'overflow-y': 'hidden',
          'scrollbar-width': 'none',
          // Inside the frame's outline, rounded with it: pills scroll away under its edge.
          'margin-left': '3px',
          'margin-right': '3px',
          'margin-bottom': '3px',
          'border-radius': '0px 0px 27px 27px',
          padding: '4px 10px 8px',
        },
      },
      children: destinations(),
    },
  ],
};

export const swatch = (colour: string): Node => ({
  type: 'box',
  style: {
    ...sz(12),
    'border-radius': '6px',
    'background-color': colour,
    border: '2px solid $ink',
    'box-sizing': 'border-box',
  },
});
// The profile menu's look (the profile menu primitive): Mochi's greeting, the Appearance card with
// its swatches, soft rows, and Sign out as a puffy button.
const softRow: Style = {
  ...row, position: 'relative', gap: '10px', 'align-items': 'center', 'min-height': '44px', 'box-sizing': 'border-box',
  padding: '8px 10px', 'border-radius': '14px', 'font-size': '15px', color: '$ink', cursor: 'pointer',
};
export const mochiMenu: ProfileMenuLook = {
  parts: {
    header: {
      type: 'box',
      style: { ...row, gap: '12px', 'align-items': 'center' },
      children: [
        mascot('happy', 44),
        {
          type: 'box',
          style: { ...col, gap: '2px', flex: '1', 'min-width': '0px' },
          children: [
            { type: 'text', text: '{s:hello}', style: { ...Label, 'font-size': '10px', color: '$ink-soft' } },
            { type: 'text', text: '{entry.label}', style: { 'font-size': '18px', 'font-weight': '650', 'white-space': 'nowrap', 'overflow-x': 'hidden', 'text-overflow': 'ellipsis' } },
          ],
        },
      ],
    },
    divider: { type: 'box', style: { height: '0px', 'flex-shrink': '0', 'border-style': 'dashed', 'border-width': '0px', 'border-top-width': '2.5px', 'border-top-color': '$line-strong' } },
    group: { type: 'box', style: { ...col, gap: '2px' } },
    section: { type: 'text', text: '{section.title}', role: 'heading', level: 2, style: { ...Label, 'font-size': '10px', color: '$ink-soft', padding: '4px 10px' } },
    row: {
      type: 'box',
      style: softRow,
      hover: { 'background-color': '$lavender-soft' },
      focus: { outline: 'auto', 'box-shadow': ring },
      active: { scale: '0.97' },
      children: [
        { type: 'icon', symbol: '{entry.icon}', style: { width: '16px', height: '16px', 'flex-shrink': '0' } },
        { type: 'text', text: '{entry.label}', style: { flex: '1', 'line-clamp': '1' } },
      ],
    },
    picker: {
      type: 'box',
      style: {
        ...row, position: 'relative', gap: '12px', 'align-items': 'center', 'box-sizing': 'border-box', width: '100%', padding: '10px 12px',
        border: '2.5px solid $ink', 'border-radius': '16px', 'background-color': '$page', color: '$ink', cursor: 'pointer',
      },
      hover: { 'background-color': '$lavender-soft' },
      focus: { outline: 'auto', 'box-shadow': ring },
      active: { scale: '0.97' },
      children: [
        {
          type: 'box',
          style: { ...col, gap: '2px', flex: '1', 'min-width': '0px', 'text-align': 'left' },
          children: [
            { type: 'text', text: '{entry.label}', style: { ...Label, 'font-size': '10px', color: '$ink-soft' } },
            { type: 'text', text: '{entry.detail}', style: { 'font-size': '16px', 'font-weight': '600', color: '$ink' } },
          ],
        },
        { type: 'box', style: { ...row, gap: '4px' }, children: ['#fff0f6', '#3b1f4a', '#ff7eb6', '#b9a0ff'].map(swatch) },
      ],
    },
    // The server rows reach 10px past their column, so it is inset to the rows' text.
    servers: { type: 'box', style: { ...col, padding: '0px 10px', 'font-size': '15px' } },
    puffy: {
      type: 'box',
      style: { ...Puffy, height: '48px', padding: '0px 16px', 'box-shadow': '0px 3px 0px $ink', gap: '10px' },
      ...puffy,
      children: [icon('out', 14), { type: 'text', text: '{entry.label}', style: { 'font-size': '15px' } }],
    },
    // Which Vela this is, where it runs and the server: quiet, selectable, and on TV a stop the remote reaches.
    about: {
      type: 'box',
      testId: '{entry.testId}',
      style: { padding: '2px 4px 0px', 'border-radius': '10px' },
      children: [{ type: 'text', text: '{entry.label}', style: { 'font-size': '12px', 'line-height': '16px', color: '$ink-soft', 'text-align': 'center' } }],
    },
  },
  entries: {
    appearance: { label: '{s:appearance}', detail: '{s:name}' },
    playlists: { glyph: icon('layers', 14) },
    signOut: { part: 'puffy' },
  },
  sections: [
    { id: 'viewer', entries: ['viewer'] },
    { id: 'look', divider: true, entries: ['appearance'] },
    { id: 'you', entries: ['switchProfile', 'playlists', 'downloads', 'manageLibraries'] },
    { id: 'servers', title: '{t:connect.servers}', entries: ['servers', 'addServer'] },
    { id: 'session', entries: ['signOut'] },
  ],
};

export const menu: Node = {
  type: 'box',
  id: 'viewer-settings',
  role: 'dialog',
  label: '{s:profileAndAppearance}',
  when: [set('env.viewer'), set('flag:menu')],
  motion: 'menuPop',
  exit: 'menuOut',
  style: {
    ...col,
    position: 'absolute',
    top: '92px',
    right: 'max(24px, 3.6vw)',
    'z-index': '30',
    width: '272px',
    'box-sizing': 'border-box',
    border: '3px solid $ink',
    'border-radius': '24px',
    'background-color': '$card',
    color: '$ink',
    'box-shadow': '6px 6px 0px $lavender',
    'transform-origin': 'top right',
  },
  below: { [COMPACT]: { top: '74px', right: '12px' } },
  children: [
    {
      type: 'image',
      src: asset('tail-up.svg'),
      alt: '',
      style: { position: 'absolute', top: '-14px', right: '34px', ...sz(24, 14) },
    },
    // The menu's entries (the profile menu primitive); on TV the remote stays inside, and Back returns to the button.
    {
      type: 'profileMenu',
      escape: 'menu',
      returnFocus: 'profile-menu-trigger',
      style: {
        ...col,
        padding: '20px',
        gap: '16px',
        'max-height': 'calc(100vh - 110px - env(safe-area-inset-bottom))',
        'overflow-y': 'auto',
      },
      below: { [COMPACT]: { 'max-height': 'calc(100vh - 92px - env(safe-area-inset-bottom))' } },
    },
  ],
};

export const shell: Node = {
  type: 'box',
  escape: 'menu',
  returnFocus: 'profile-menu-trigger',
  style: {
    ...col,
    position: 'relative',
    height: '100%',
    'min-height': '0px',
    'background-color': '$page',
    color: '$ink',
    'color-scheme': 'light',
    'font-family': fredoka,
  },
  children: [
    // The dotted paper, or on Live TV the night's ground, behind everything (the route sits at z 1).
    {
      type: 'image',
      when: [{ test: 'env.section', is: 'ne', value: 'live' }],
      src: asset('dots.svg'),
      alt: '',
      style: {
        ...inset0,
        width: '100%',
        height: '100%',
        'object-fit': 'fill',
        'pointer-events': 'none',
        'z-index': '0',
      },
    },
    {
      type: 'box',
      when: [is('env.section', 'live')],
      style: { ...inset0, 'background-color': '$night', 'pointer-events': 'none', 'z-index': '0' },
    },
    nav,
    menu,
    {
      type: 'slot',
      slot: 'children',
      style: { ...col, flex: '1', 'min-height': '0px', position: 'relative', 'z-index': '1' } as Style,
      inner: { ...col, 'flex-grow': '1', 'min-height': '0px', height: '100%', width: '100%' },
    },
  ],
};
