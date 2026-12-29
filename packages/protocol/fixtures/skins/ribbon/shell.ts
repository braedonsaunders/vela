import { currentDestination, section } from '../navigation';
import type { BoxNode, Condition, Node, Style } from '../../../skin';
import { column, font, icon, is, light, off, row, set } from './look';

const active = { ...light, 'font-weight': '800' };
const focus = { outline: '3px solid #ffffff', 'outline-offset': '-3px' };
const tab = (rail: boolean, name: string, symbol: string | Node[], press: BoxNode['press'], current: Condition, when: Condition[] = []): Node => {
  const style: Style = {
    ...row, position: 'relative', 'flex-shrink': '0', 'border-radius': '28px',
    'box-sizing': 'border-box', padding: '0px 14px', height: rail ? '54px' : '42px',
    gap: '26px', color: '#c0c0c0', 'font-weight': '500', 'font-size': rail ? '18px' : '15px',
  };
  return {
    type: 'box', when, press, label: name, testId: press?.action === 'home' ? 'nav-Home' : 'nav-' + name,
    style, ...currentDestination(current, active),
    hover: { 'background-color': '#ffffff28' }, focus,
    children: [
      ...(rail ? typeof symbol === 'string' ? [icon(symbol, 24)] : symbol : []),
      { type: 'text', text: name, style: { 'line-clamp': '1', 'max-width': rail ? '165px' : '200px' } },
    ],
  };
};

// Non-video media classes take precedence over a server's generic library kind.
const media = { music: 'album', audiobook: 'speaker', book: 'lyrics', podcast: 'artist', photo: 'grid' };
const kinds = { movies: 'play-fill', shows: 'tv', calendar: 'calendar', screen: 'tiles' };
const other = (key: string, choices: Record<string, string>) =>
  Object.keys(choices).map(value => ({ ...is(key, value), not: true }));
const video = other('dest.media', media);
const libraryIcons: Node[] = [
  ...Object.entries(media).map(([value, symbol]) => ({ ...icon(symbol, 24), when: [is('dest.media', value)] })),
  ...Object.entries(kinds).map(([kind, symbol]) => ({ ...icon(symbol, 24), when: [...video, is('dest.kind', kind)] })),
  { ...icon('library', 24), when: [...video, ...other('dest.kind', kinds)] },
];
const links = (rail: boolean): Node[] => [
  tab(rail, '{s:home}', 'home', { action: 'home' }, is('env.section', 'home')),
  {
    type: 'repeat', over: 'nav.destinations',
    item: {
      type: 'box', style: { 'flex-shrink': '0' },
      children: [
        tab(rail, '{dest.name}', 'radio', { action: 'live' }, set('dest.on'), [is('dest.kind', 'live'), set('nav.showLive')]),
        tab(rail, '{dest.name}', libraryIcons, { action: 'library', arg: '{dest.id}' },
          set('dest.on'), [{ ...is('dest.kind', 'live'), not: true }]),
      ],
    },
  },
  tab(rail, '{s:live}', 'radio', { action: 'live' }, is('env.section', 'live'), [set('nav.showLive'), off('env.hasLiveLibrary')]),
];

const circle: Style = { ...row, position: 'relative', 'justify-content': 'center', width: '44px', height: '44px', 'border-radius': '24px' };
const bar: Node = {
  type: 'box', role: 'navigation', when: [set('env.viewer')], escape: 'menu', returnFocus: 'ribbon-account',
  style: { ...row, position: 'relative', height: '62px', 'z-index': '20', padding: '0px 32px', gap: '10px', 'flex-shrink': '0' },
  small: { height: '54px', padding: '0px 8px', gap: '2px' },
  children: [
    {
      type: 'box', press: { action: 'home' }, label: '{s:velaHome}', style: circle,
      children: [{ type: 'image', src: 'assets/brand/vela-symbol.svg', alt: '', style: { width: '30px', height: '30px' } }],
    },
    {
      type: 'box', role: 'navigation', label: '{s:sections}', when: [off('env.isTV')],
      style: { ...row, flex: '1', 'min-width': '0px', 'overflow-x': 'auto', 'scrollbar-width': 'none' },
      children: links(false),
    },
    { type: 'box', when: [set('env.isTV')], style: { flex: '1' } },
    { type: 'box', press: { action: 'search' }, label: '{s:search}', ...currentDestination(section('search'), active), style: circle, focus, children: [icon('search')] },
    {
      type: 'box', id: 'ribbon-account', testId: 'profile-menu', press: { action: 'toggle', arg: 'menu' },
      label: '{s:profile}', a11y: { expanded: [set('flag:menu')] }, style: circle, focus: light,
      children: [{ type: 'text', text: '{env.viewerInitial}', style: {
        'background-color': '$ui.accent', color: '#ffffff', 'font-weight': '800', 'font-size': '18px',
        width: '32px', height: '32px', 'line-height': '32px', 'text-align': 'center', 'border-radius': '6px',
      } }],
    },
  ],
};

const rail: Node = {
  type: 'box', role: 'navigation', label: '{s:sections}', testId: 'ribbon-rail',
  when: [set('env.viewer'), set('env.isTV')], focusWithin: true,
  style: {
    ...column, width: '68px', 'flex-shrink': '0', 'overflow-x': 'hidden', 'overflow-y': 'auto',
    'scrollbar-width': 'none', 'border-radius': '18px', 'background-color': '#000000',
  },
  focus: { width: '254px', 'background-color': '#191919' },
  children: [{ type: 'box', style: { ...column, width: '254px', 'box-sizing': 'border-box', padding: '18px 8px', gap: '6px' }, children: links(true) }],
};

export const shell: Node = {
  type: 'box', style: { ...column, height: '100%', position: 'relative', 'background-color': '$ui.page', color: '$ui.ink', 'font-family': font },
  children: [
    bar,
    {
      type: 'box', style: { ...row, 'align-items': 'stretch', flex: '1', 'min-height': '0px' },
      children: [
        rail,
        { type: 'slot', slot: 'children', style: { ...column, position: 'relative', flex: '1', 'min-width': '0px', 'min-height': '0px' },
          inner: { ...column, 'flex-grow': '1', height: '100%', width: '100%' } },
      ],
    },
    {
      type: 'profileMenu', role: 'dialog', label: '{s:profile}', id: 'ribbon-account-menu',
      when: [set('env.viewer'), set('flag:menu')], escape: 'menu', returnFocus: 'ribbon-account',
      style: { ...column, position: 'absolute', top: '54px', right: '12px', width: '280px', 'max-height': 'calc(100vh - 68px)',
        'overflow-y': 'auto', 'background-color': '$ui.popover', padding: '14px', 'border-radius': '12px', 'z-index': '30' },
    },
  ],
};
