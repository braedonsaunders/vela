import type { Condition, Node, Style } from '../../../skin';
import { stationHeartNodes } from '../station';
import { column, fill, icon, row } from './shell';

const eq = (test: string, value: string): Condition => ({ test, is: 'eq', value });
const ready = eq('env.load', 'ready');
const short = { test: 'env.shortLandscape' };
const several: Condition = { test: 'env.heroCount', is: 'gt', value: '1' };
const gutter: Style = { 'padding-left': '5vw', 'padding-right': '5vw' };
const lift: Style = { scale: '1.045' };
const focus: Style = { ...lift, 'box-shadow': '0px 0px 0px 3px $ui.ink' };
const action: Style = {
  ...row, 'justify-content': 'center', 'border-radius': '999px', height: '56px', width: '56px',
  'background-color': '#242427b8', color: '$ui.ink', 'flex-shrink': '0',
};
export const restart: Node = {
  type: 'box', style: action, small: { height: '46px', width: '46px' },
  hover: lift, focus, children: [icon('restart')],
};
const primary: Style = { ...action, width: 'auto', padding: '0px 32px', gap: '10px', 'background-color': '$ui.ink', color: '$ui.inkInverse', 'flex-shrink': '1' };
const actions: Node = {
  type: 'box', style: { ...row, gap: '14px', 'margin-top': '12px' }, small: { gap: '10px' },
  children: [
    { type: 'box', testId: 'hero-primary', when: [{ test: 'heroAct.playable' }], label: '{heroAct.actionLabel}',
      press: { action: 'play', arg: '{hero.id}' }, style: primary, small: { height: '46px', padding: '0px 22px' },
      hover: lift, focus, children: [icon('play-fill', 18),
        { type: 'text', text: '{heroAct.actionLabel}', style: { 'font-size': '19px', 'font-weight': '700', 'line-clamp': '1' }, small: { 'font-size': '16px' } }] },
    { type: 'box', testId: 'hero-more', label: '{t:hero.moreInfo}', press: { action: 'select', arg: '{hero.kindId}' },
      style: action, small: { height: '46px', width: '46px' }, hover: lift, focus, children: [icon('info', 22)] },
    { type: 'box', testId: 'hero-next', label: '{t:hero.next}', when: [several, { test: 'env.small', not: true }],
      press: { action: 'pickHero', arg: '{env.heroNext}' }, style: action, hover: lift, focus, children: [icon('forward-chevron')] },
  ],
};
const stage: Node = {
  type: 'repeat', over: 'home.hero',
  item: { type: 'box', style: { ...fill, 'pointer-events': 'none' }, children: [
    { type: 'widget', widget: 'heroArtwork', style: fill },
    { type: 'box', style: { ...fill, 'background-image': 'linear-gradient(90deg, #000000aa 0%, #00000000 78%)' }, small: { display: 'none' } },
    { type: 'box', style: { ...fill, 'background-image': 'linear-gradient(180deg, #00000044 0%, #00000000 28%, #00000055 65%, #000000 100%)' } },
  ] },
};
const copy: Node = {
  type: 'repeat', over: 'home.hero',
  item: { type: 'box', style: { ...column, ...gutter, 'align-items': 'flex-start', gap: '12px', 'padding-bottom': '4vh' },
    small: { 'align-items': 'center', gap: '8px', 'padding-bottom': '8px' },
    children: [
      { type: 'widget', widget: 'observe', params: { receipt: '{hero.receipt}' } },
      { type: 'image', when: [{ test: 'hero.logo' }], src: '{hero.logo}', alt: '{hero.name}',
        style: { width: '28vw', height: '15vh', 'object-fit': 'contain' },
        small: { width: '72vw', height: '12vh' } },
      { type: 'text', role: 'heading', level: 1, when: [{ test: 'hero.logo', not: true }], text: '{hero.name}',
        style: { 'font-family': '$ui.fontDisplay', 'font-size': 'clamp(44px, 4.8vw, 104px)', 'font-weight': '800',
          'letter-spacing': '-0.012em', 'line-height': '1.06', 'line-clamp': '2', 'max-width': '58vw' },
        small: { 'font-size': '36px', 'text-align': 'center', 'max-width': '90vw' }, states: [{ when: [short], style: { 'font-size': '30px', 'line-clamp': '1' } }] },
      { type: 'box', style: { ...row, gap: '10px' }, children: [
        { type: 'text', text: '{hero.genresLine}', style: { 'font-size': '18px', 'font-weight': '600', 'line-clamp': '1' }, small: { 'font-size': '14px' } },
        { type: 'text', when: [{ test: 'hero.rating' }], text: '{hero.rating}', style: { 'font-size': '13px', 'font-weight': '700', padding: '2px 5px', 'border-radius': '5px', 'background-color': '$ui.controlHover' } },
      ] },
      { type: 'text', text: '{hero.summary}', when: [{ test: 'hero.summary' }, { ...short, not: true }],
        style: { 'font-size': 'clamp(16px, 1.2vw, 26px)', 'max-width': '46vw', 'line-clamp': '2', color: '#ffffffde' },
        small: { 'font-size': '14px', 'max-width': '90vw', 'line-clamp': '1', 'text-align': 'center' } },
      actions,
    ] },
};

const pager: Node = {
  type: 'box', when: [several], style: { ...row, 'align-self': 'center', 'border-radius': '999px',
    'background-color': '#15151699', padding: '0px 8px', 'max-width': '92vw', 'overflow-x': 'auto', 'scrollbar-width': 'none' },
  children: [
    { type: 'repeat', over: 'home.heroes', item: {
      type: 'box', press: { action: 'pickHero', arg: '{index}' }, label: '{hero.slideLabel}', testId: 'hero-segment-{index}',
      a11y: { current: [{ test: 'index.current' }] }, style: { ...row, width: '24px', height: '36px', 'justify-content': 'center', 'border-radius': '12px' },
      focus, children: [{ type: 'box', style: { width: '7px', height: '7px', 'border-radius': '5px', 'background-color': '#ffffff66' },
        states: [{ when: [{ test: 'index.current' }], style: { 'background-color': '$ui.ink', width: '12px' } }] }],
    } },
    { type: 'box', testId: 'hero-slideshow', press: { action: 'toggle', arg: 'hero-paused' }, label: '{t:hero.slideshowPause}',
      states: [{ when: [{ test: 'env.heroPaused' }], label: '{t:hero.slideshowPlay}', style: {} }],
      style: { ...row, 'justify-content': 'center', width: '32px', height: '36px', 'border-radius': '16px' }, focus,
      children: [{ ...icon('pause', 14), when: [{ test: 'env.heroPaused', not: true }] }, { ...icon('play-fill', 14), when: [{ test: 'env.heroPaused' }] }] },
  ],
};

const art: Style = { ...fill, width: '100%', height: '100%', 'object-fit': 'cover' };
const card: Node = {
  type: 'box', testId: 'title-{card.id}', press: { action: 'select', arg: '{card.kindId}' }, label: '{card.label}',
  style: { ...column, width: 'clamp(238px, 17vw, 480px)', 'flex-shrink': '0', 'border-radius': '$ui.radiusCard' },
  small: { width: 'min(58vw, 290px)' }, hover: lift, focus,
  children: [
    { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } },
    { type: 'box', style: { position: 'relative', width: '100%', 'aspect-ratio': '16 / 9',
      'border-radius': '$ui.radiusCard', 'background-color': '$ui.raised', 'overflow-x': 'hidden', 'overflow-y': 'hidden' },
      children: [
        { type: 'image', src: '{card.backdrop}', when: [{ test: 'card.backdrop' }], alt: '', style: art },
        { type: 'image', src: '{card.poster}', when: [{ test: 'card.backdrop', not: true }, { test: 'card.poster' }], alt: '', style: art },
        { ...icon('checkmark', 18), when: [{ test: 'card.played' }], style: { position: 'absolute', top: '8px', right: '8px', width: '20px', height: '20px', 'background-color': '$ui.glass', 'border-radius': '10px' } },
        ...stationHeartNodes(),
        { type: 'box', when: [{ test: 'card.hasProgress' }, { test: 'card.played', not: true }],
          style: { position: 'absolute', bottom: '5%', left: '5%', right: '5%', height: '4px', 'background-color': '$ui.trackStrong' },
          children: [{ type: 'box', style: { width: '{card.progressPct}%', height: '4px', 'background-color': '$ui.ink' } }] },
      ] },
    { type: 'text', text: '{card.name}', style: { 'margin-top': '9px', 'font-size': 'clamp(15px, 1.1vw, 25px)',
      'font-weight': '600', 'line-clamp': '1' }, small: { 'font-size': '14px' } },
    { type: 'text', text: '{card.facts}', style: { 'margin-top': '3px', 'font-size': 'clamp(13px, 0.94vw, 21px)',
      color: '$ui.inkQuiet', 'line-clamp': '1' }, small: { 'font-size': '12px' } },
  ],
};
const shelf: Node = {
  type: 'box', style: { ...column, 'padding-bottom': '24px' }, small: { 'padding-bottom': '8px' },
  children: [
    { type: 'text', role: 'heading', level: 2, text: '{row.name}',
      style: { ...gutter, 'font-size': 'clamp(23px, 1.6vw, 40px)', 'font-weight': '700', 'letter-spacing': '-0.025em' }, small: { 'font-size': '20px' } },
    { type: 'box', pager: { inset: 28, peek: 72 }, style: { ...row, ...gutter, gap: '1.5vw', 'padding-top': '14px', 'padding-bottom': '18px', 'overflow-x': 'auto', 'scrollbar-width': 'none' },
      small: { gap: '12px' }, children: [
        { type: 'repeat', over: 'row.items', item: card },
        { type: 'widget', widget: 'sentinel', params: { on: 'row' }, when: [{ test: 'row.hasMore' }] },
      ] },
  ],
};

export const home: Node = {
  type: 'box', style: { ...column, 'background-color': '$ui.page', 'padding-bottom': 'calc(100px + env(safe-area-inset-bottom))' },
  children: [
    { type: 'box', when: [ready, { test: 'env.heroCount', is: 'gt', value: '0' }],
      style: { ...column, position: 'relative', 'min-height': '68vh', 'justify-content': 'flex-end', 'padding-top': '120px', 'box-sizing': 'border-box', gap: '16px' },
      small: { 'min-height': '61vh', 'padding-top': '84px' }, states: [{ when: [short], style: { 'padding-top': '92px', 'min-height': '70vh' } }],
      children: [stage, copy, pager] },
    { type: 'box', when: [ready], style: { ...column, 'background-color': '$ui.page', 'padding-top': '16px' },
      states: [{ when: [eq('env.heroCount', '0')], style: { 'padding-top': '120px' } }],
      children: [
        { type: 'text', when: [eq('env.rowCount', '0'), eq('env.heroCount', '0')], text: '{t:ui.nothingHereYet}', style: gutter },
        { type: 'repeat', over: 'home.rows', item: shelf },
        { type: 'widget', widget: 'sentinel', params: { on: 'home' }, when: [{ test: 'env.homeHasMore' }] },
      ] },
    { type: 'text', when: [eq('env.load', 'loading')], text: '{t:ui.findingYourEvening}', style: { ...gutter, 'margin-top': '35vh' } },
    { type: 'box', when: [eq('env.load', 'failed')], style: { ...column, ...gutter, 'margin-top': '30vh', gap: '20px', 'align-items': 'flex-start' },
      children: [
        { type: 'text', text: '{env.loadMessage}' },
        { type: 'box', press: { action: 'retry' }, when: [{ test: 'env.canRetry' }], label: '{t:ui.tryAgain}', style: primary, focus,
          children: [{ type: 'text', text: '{t:ui.tryAgain}' }] },
      ] },
  ],
};
