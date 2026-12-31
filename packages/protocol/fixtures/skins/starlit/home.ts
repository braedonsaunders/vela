import { currentDestination, section } from '../navigation';
import { stationHeartNodes } from '../station';
import type { BoxNode, ImageNode, Condition, Node, Style } from '../../../skin';
import { networkTile } from '../../../network-tile';

const fill: Style = { position: 'absolute', inset: '0px' };
const row: Style = { display: 'flex', 'flex-direction': 'row', 'align-items': 'center' };
const column: Style = { display: 'flex', 'flex-direction': 'column' };
const ring: Style = { outline: '3px solid $ui.ink' };
const glow: Style = { ...ring, 'box-shadow': '0px 0px 18px $ui.focusHalo', scale: '1.04', translate: '0px -3px' };
const action: Style = { ...row, gap: '10px', padding: '0px 22px', height: '42px', 'border-radius': '5px',
  'font-size': '14px', 'font-weight': '700', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'background-color': '#ffffff30' };
const compactAction: Style = { padding: '0px 13px', 'font-size': '12px', gap: '6px', height: '38px' };
export const restart: BoxNode = {
  type: 'box', style: { ...action, color: '$ui.ink', 'justify-content': 'center' },
  small: { ...compactAction, width: '44px', padding: '0px' },
  focus: ring, hover: { 'background-color': '$ui.controlHover' },
  children: [
    { type: 'icon', symbol: 'restart', style: { color: '$ui.ink', width: '18px', height: '18px' } },
    { type: 'text', text: '{t:ui.restart}', small: { display: 'none' } },
  ],
};

const white = { 'background-color': '$ui.ink', color: '$ui.inkInverse' };
const playable = { test: 'heroAct.playable' };
const short = { test: 'env.shortLandscape' };
const ready = { test: 'env.load', is: 'eq', value: 'ready' } as const;

const tab: Style = { ...row, 'justify-content': 'center', padding: '0px 20px', height: '38px',
  'border-radius': '24px', 'font-weight': '700', 'font-size': '15px', 'max-width': '15vw' };
const switcher: Node = {
  type: 'box', style: { ...row, position: 'absolute', top: '4vh', 'align-self': 'center',
    padding: '5px', 'border-radius': '28px', 'background-color': '#081620a6' },
  below: { 980: { display: 'none' } },
  children: [
    { type: 'box', press: { action: 'home' }, style: tab, ...currentDestination(section('home'), white), focus: ring,
      children: [{ type: 'text', text: '{s:forYou}' }] },
    { type: 'repeat', over: 'home.media', limit: 3, item: {
      type: 'box', press: { action: 'library', arg: '{dest.id}' }, label: '{dest.name}', style: tab, focus: ring, hover: { 'background-color': '$ui.controlHover' },
      children: [{ type: 'text', text: '{dest.name}', style: { 'line-clamp': '1' } }],
    } },
  ],
};

const compactHeader: Node = {
  type: 'box', above: { 980: { display: 'none' } },
  style: { ...column, gap: '10px', 'padding-top': 'calc(16px + env(safe-area-inset-top))', 'padding-bottom': '10px' },
  states: [{ when: [short], style: { display: 'none' } }],
  children: [
    { type: 'box', style: { ...row, 'justify-content': 'space-between', padding: '0px 18px' }, children: [
      { type: 'text', text: '{s:forYou}', role: 'heading', level: 1, style: { 'font-size': '24px', 'font-weight': '750' } },
      { type: 'image', src: 'assets/brand/vela-symbol.svg', alt: '', style: { width: '24px', height: '24px', 'object-fit': 'contain' } },
    ] },
    { type: 'box', style: { ...row, 'overflow-x': 'auto', 'scrollbar-width': 'none', padding: '5px 18px', gap: '8px' },
      children: [{ type: 'repeat', over: 'home.media', item: {
        type: 'box', press: { action: 'library', arg: '{dest.id}' }, label: '{dest.name}', focus: ring,
        style: { ...row, height: '34px', 'flex-shrink': '0', gap: '6px', padding: '0px 14px',
          'background-color': '$ui.control', 'border-radius': '18px' },
        children: [{ type: 'text', text: '{dest.name}', style: { 'font-size': '13px', 'font-weight': '650' } }],
      } }],
    },
  ],
};

const spotlight: Node = {
  type: 'repeat', over: 'home.hero', item: {
    type: 'box',
    style: { ...column, position: 'relative', 'min-height': 'clamp(390px, 68vh, 780px)', 'justify-content': 'flex-end',
      padding: '32px 4vw 24px', gap: '12px', 'overflow-x': 'hidden', 'overflow-y': 'hidden' },
    below: { 980: { 'margin-left': '18px', 'margin-right': '18px', 'border-radius': '14px' } },
    small: { 'min-height': 'clamp(310px, 56vh, 590px)', 'align-items': 'center', padding: '18px 8px 8px', gap: '8px' },
    states: [{ when: [short], style: { 'min-height': '68vh', padding: '16px 4vw 10px', gap: '5px' } }],
    children: [
      { type: 'widget', widget: 'observe', params: { receipt: '{hero.receipt}' } },
      { type: 'widget', widget: 'heroArtwork', style: fill },
      { type: 'box', style: { ...fill, 'background-image':
        'linear-gradient(0deg, #102b37 0%, #102b3700 58%), linear-gradient(90deg, #06111bea 0%, #06111b00 74%)' },
        small: { 'background-image': 'linear-gradient(0deg, #050910 0%, #050910ef 22%, #05091000 74%)' } },
      switcher,
      { type: 'image', src: '{hero.logo}', alt: '{hero.name}', when: [{ test: 'hero.logo' }], role: 'heading', level: 1,
        style: { width: 'min(35vw, 500px)', height: 'clamp(90px, 17vh, 185px)', 'object-fit': 'contain' },
        small: { width: '68%', height: '82px' }, states: [{ when: [short], style: { height: '58px' } }] },
      { type: 'text', text: '{hero.name}', when: [{ test: 'hero.logo', not: true }], role: 'heading', level: 1,
        style: { 'font-size': 'clamp(32px, 2.7vw, 52px)', 'font-weight': '700', 'line-clamp': '2', width: '46%' },
        states: [{ when: [short], style: { 'font-size': '28px', 'line-clamp': '1' } }], small: { 'font-size': '30px', width: '100%', 'text-align': 'center' } },
      { type: 'text', text: '{hero.metaLine}', style: { 'font-size': '15px', color: '$ui.inkSecondary', 'line-clamp': '1' },
        small: { 'font-size': '13px', 'text-align': 'center' } },
      { type: 'text', text: '{hero.summary}', when: [{ test: 'hero.summary' }],
        style: { width: 'min(36vw, 560px)', 'line-clamp': '2', 'font-size': 'clamp(15px, 1vw, 19px)', 'line-height': '1.4' },
        small: { display: 'none' }, states: [{ when: [short], style: { display: 'none' } }] },
      { type: 'box', style: { ...row, 'flex-wrap': 'wrap', gap: '14px', 'margin-top': '6px' }, small: { 'justify-content': 'center', gap: '7px' },
        children: [
          { type: 'box', press: { action: 'play', arg: '{hero.id}' }, label: '{heroAct.actionLabel}', testId: 'hero-primary',
            when: [playable], small: compactAction, style: { ...action, ...white }, focus: { ...ring, 'outline-offset': '4px' }, hover: { opacity: '0.85' },
            children: [{ type: 'icon', symbol: 'play-fill', style: { width: '18px', height: '18px' } },
              { type: 'text', text: '{heroAct.actionLabel}', style: { 'line-clamp': '1' } }] },
          { type: 'box', press: { action: 'select', arg: '{hero.kindId}' }, label: '{s:details}', testId: 'hero-more',
            style: action, small: compactAction, states: [{ when: [{ ...playable, not: true }], style: white }], focus: ring, hover: white,
            children: [{ type: 'text', text: '{s:details}' }] },
        ] },
      { type: 'box', style: { ...row, 'align-self': 'center', 'margin-top': '18px' }, when: [{ test: 'env.heroCount', is: 'gt', value: '1' }],
        children: [{ type: 'repeat', over: 'home.heroes', item: {
          type: 'box', press: { action: 'pickHero', arg: '{index}' }, label: '{hero.slideLabel}', a11y: { current: [{ test: 'index.current' }] },
          style: { padding: '8px', 'border-radius': '18px' }, focus: ring, hover: ring,
          children: [{ type: 'box', style: { width: '8px', height: '8px', 'border-radius': '4px', 'background-color': '$ui.trackStrong' },
            states: [{ when: [{ test: 'index.current' }], style: white }] }],
        } }] },
    ],
  },
};

// Keep the protocol's icon/wordmark sizing and contrast. The label is already on the door.
const tile = networkTile() as BoxNode;
const [observe, art, caption] = tile.children! as [Node, BoxNode, Node];
const logo = art.children![0] as ImageNode;
const still = ['env.lite', 'env.still'].map(test => ({
  when: [{ test }], style: { transition: 'none' }, groupHover: ring, groupFocus: ring,
}));
const lift = {
  groupHover: glow, groupFocus: glow,
  states: still,
};
const frame: Style = { position: 'relative', width: '100%', 'aspect-ratio': '16 / 9', 'border-radius': '$ui.radiusCard',
  'background-color': '$ui.raised', border: '1px solid $ui.glassEdge', scale: '1', translate: '0px 0px',
  transition: 'scale 220ms ease-out, translate 220ms ease-out' };
export const door: BoxNode = {
  ...tile, style: { ...tile.style, width: 'clamp(150px, 16vw, 310px)' },
  small: { width: '132px', 'max-width': '150px', 'flex-grow': '0' },
  children: [observe, {
    ...art, ...lift,
    children: [{ ...logo, fallback: { ...logo.fallback!, small: { 'font-size': '14px' } } }],
    style: { ...art.style, ...frame },
    states: [
      ...still.map(state => ({ ...state, when: [...state.when, { test: 'card.networkSurface' }],
        style: { ...state.style, 'background-color': '{card.networkSurface}' } })),
      ...still, ...art.states!.map(state => ({ ...state, groupHover: glow, groupFocus: glow })),
    ],
  }, caption],
};
const collection: BoxNode = {
  ...door, children: [observe, {
    type: 'box', ...lift, style: { ...frame, 'overflow-x': 'hidden', 'overflow-y': 'hidden', 'justify-content': 'center', 'align-items': 'center' },
    children: [
      { type: 'image', src: '{card.backdrop}', alt: '', when: [{ test: 'card.backdrop' }], style: { ...fill, 'object-fit': 'cover', opacity: '0.42' } },
      { type: 'image', src: '{card.poster}', alt: '', when: [{ test: 'card.backdrop', not: true }, { test: 'card.poster' }],
        style: { ...fill, 'object-fit': 'cover', opacity: '0.42' } },
      { type: 'icon', symbol: 'checkmark', when: [{ test: 'card.played' }],
        style: { position: 'absolute', top: '5px', right: '5px', width: '20px', height: '20px' } },
      ...stationHeartNodes({ top: '5px', left: '5px', width: '28px', height: '28px' }),
      { type: 'image', src: '{card.logo}', alt: '', when: [{ test: 'card.logo' }], style: { width: '76%', height: '70%', 'object-fit': 'contain' } },
      { type: 'text', text: '{card.name}', when: [{ test: 'card.logo', not: true }],
        style: { 'text-align': 'center', 'font-weight': '800', 'font-size': '18px', 'line-clamp': '2', padding: '0px 8px' } },
    ],
  }],
};
const doors: Node = {
  type: 'box', style: { ...row, gap: '16px', 'overflow-x': 'auto', 'scrollbar-width': 'none', padding: '18px 4vw' },
  small: { padding: '14px 18px', gap: '10px' },
  // Centre a short shelf. Longer runs grow past the minimum from the leading edge.
  children: [{
    type: 'box',
    style: { ...row, 'min-width': '92vw', 'justify-content': 'center', gap: '16px', 'flex-shrink': '0' },
    above: { 980: { 'min-width': 'calc(92vw - 84px)' } },
    small: { 'min-width': 'calc(100vw - 36px)', gap: '10px' },
    children: [
      { type: 'repeat', over: 'row.items', item: collection },
      { type: 'widget', widget: 'sentinel', when: [{ test: 'row.hasMore' }], params: { on: 'row' } },
    ],
  }],
};
// While Ether is still paging the feed, keep Home destinations within reach.
const live: Condition = { test: 'dest.kind', is: 'eq', value: 'live' };
const libraries: Node = {
  ...doors, when: [{ test: 'env.homeHasMore' }, { test: 'env.homeMediaCount', is: 'gt', value: '0' }],
  children: [{ type: 'repeat', over: 'home.media', item: {
    type: 'box', style: { 'flex-shrink': '0' }, children: [false, true].map((isLive): BoxNode => ({
      when: isLive ? [live, { test: 'nav.showLive' }] : [{ ...live, not: true }],
      type: 'box', group: true, press: isLive ? { action: 'live' } : { action: 'library', arg: '{dest.id}' }, label: '{dest.name}',
      style: door.style, small: door.small, children: [{
        type: 'box', ...lift, style: { ...frame, 'align-items': 'center', 'justify-content': 'center', 'overflow-x': 'hidden',
          'overflow-y': 'hidden', 'background-image': 'linear-gradient(150deg, #354867 0%, #131a2a 100%)' },
        children: [
          { type: 'image', src: '{dest.backdrop}', alt: '', when: [{ test: 'dest.backdrop' }],
            style: { ...fill, 'object-fit': 'cover', opacity: '0.32' } },
          { type: 'text', text: '{dest.name}', style: { 'font-size': '18px', 'font-weight': '800', 'line-clamp': '2', 'text-align': 'center' } },
        ],
      }],
    })),
  } }],
};
const networks = { test: 'row.networks' };
const collections: Condition = { test: 'row.role', is: 'eq', value: 'collection' };

export const home: Node = {
  type: 'box', style: { ...column, 'background-image': 'linear-gradient(180deg, #102b37 0%, #102b37 78vh, #06111b 145vh)' },
  children: [
    { type: 'box', role: 'status', when: [{ test: 'env.load', is: 'eq', value: 'loading' }],
      style: { height: '68vh', 'background-color': '$ui.skeleton' } },
    { type: 'box', when: [ready], style: column, children: [
      compactHeader,
      spotlight,
      { type: 'text', text: '{t:ui.nothingHereYet}', when: [{ test: 'env.rowCount', is: 'eq', value: '0' },
        { test: 'env.heroCount', is: 'eq', value: '0' }], style: { padding: '36px 4vw', 'font-size': '26px' } },
      { type: 'repeat', over: 'home.rows', when: [networks], item: doors },
      { type: 'repeat', over: 'home.rows', when: [{ ...networks, not: true }, collections], item: doors },
      libraries,
      { type: 'repeat', over: 'home.rows', when: [{ ...networks, not: true }, { ...collections, is: 'ne' }], item: { type: 'use', template: 'velaRow' } },
      { type: 'widget', widget: 'sentinel', when: [{ test: 'env.homeHasMore' }], params: { on: 'home' }, style: { height: '60px' } },
    ] },
    { type: 'text', when: [{ test: 'env.load', is: 'eq', value: 'failed' }], text: '{t:ui.yourLibraryCouldnTBeReachedCheckYourServerConnection}' },
    { type: 'box', when: [{ test: 'env.load', is: 'eq', value: 'failed' }, { test: 'env.canRetry' }],
      press: { action: 'retry' }, style: action, focus: ring, children: [{ type: 'text', text: '{t:ui.tryAgain}' }] },
  ],
};
