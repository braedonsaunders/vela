import { stationHeartNodes } from '../station';
import type { Node, Style } from '../../../skin';

const fill: Style = { position: 'absolute', inset: '0px' };
const art: Style = { ...fill, width: '100%', height: '100%', 'object-fit': 'cover' };
const column: Style = { display: 'flex', 'flex-direction': 'column' };
const gutter = { 'padding-left': 'max(28px, 4vw)', 'padding-right': 'max(28px, 4vw)' };
const compact = { 'padding-left': '18px', 'padding-right': '18px' };
const focus = { 'box-shadow': '0px 0px 0px 2px $ui.page, 0px 0px 0px 5px $ui.ink' };
const interactive = { focus, hover: { 'box-shadow': '0px 0px 0px 3px $ui.accent' } };
const frame: Style = {
  position: 'relative', 'flex-shrink': '0', 'background-color': '$ui.raised',
  'border-radius': '8px', 'overflow-x': 'hidden', 'overflow-y': 'hidden',
};

export const card: Node = {
  type: 'box', group: true, press: { action: 'select', arg: '{card.kindId}' }, label: '{card.label}',
  testId: 'title-{card.id}', controlStates: false, ...interactive,
  style: { width: 'clamp(226px, 21vw, 420px)', 'flex-shrink': '0', 'border-radius': '8px' },
  small: { width: '178px' },
  children: [
    { type: 'widget', widget: 'observe', params: { receipt: '{card.receipt}' } },
    { type: 'box', style: { ...frame, width: '100%', 'aspect-ratio': '16 / 9' }, children: [
      { type: 'image', when: [{ test: 'card.backdrop' }], src: '{card.backdrop}', alt: '', style: art },
      { type: 'image', when: [{ test: 'card.backdrop', not: true }, { test: 'card.poster' }], src: '{card.poster}', alt: '', style: art },
      { type: 'widget', widget: 'cardPreview', params: { artHeightPerWidth: '0.5625' },
        when: [{ test: 'row.previewOnFocus' }, { test: 'env.lite', not: true }], style: { ...fill, 'pointer-events': 'none' } },
      {
        type: 'box', style: { ...fill, ...column, 'justify-content': 'flex-end', padding: '14px',
          'background-image': 'linear-gradient(0deg, #040b12f5 0%, #040b12a8 28%, #040b1200 75%)' },
        small: { padding: '10px' },
        states: [{ when: [{ test: 'env.lite' }], style: { top: 'auto', 'background-image': 'none', 'background-color': '#040b12df' } }],
        children: [
          { type: 'text', text: '{card.name}', style: { 'font-weight': '700', 'font-size': '18px', 'line-clamp': '2' }, small: { 'font-size': '14px' } },
        ],
      },
      { type: 'box', when: [{ test: 'card.hasProgress' }, { test: 'card.played', not: true }],
        style: { position: 'absolute', bottom: '0px', width: '100%', 'background-color': '$ui.trackStrong' },
        children: [{ type: 'box', style: { height: '4px', width: '{card.progressPct}%', 'background-color': '$ui.accent' } }] },
      { type: 'text', text: '{index.label}', when: [{ test: 'row.presentation', is: 'eq', value: 'ranked' }],
        style: { position: 'absolute', top: '8px', left: '8px', 'background-color': '$ui.page', padding: '3px 8px', 'font-weight': '700' } },
      { type: 'text', text: '✓', when: [{ test: 'card.played' }], style: { position: 'absolute', right: '8px', top: '8px',
        padding: '2px 6px', 'border-radius': '12px', color: '$ui.onAccent', 'background-color': '$ui.accent' } },
      ...stationHeartNodes(),
    ] },
  ],
};

const hub = (live: boolean): Node => ({
  type: 'box', ...interactive, controlStates: false,
  when: live ? [{ test: 'nav.showLive' }] : [{ test: 'dest.kind', is: 'eq', value: 'live', not: true }],
  press: live ? { action: 'live' } : { action: 'library', arg: '{dest.id}' },
  testId: live ? 'hub-live' : 'library-{dest.id}', label: live ? '{t:ui.live}' : '{dest.name}',
  style: { ...frame, ...column, 'align-items': 'center', 'justify-content': 'center',
    width: 'clamp(190px, 17vw, 360px)', height: 'clamp(76px, 6vw, 116px)',
    ...(live ? { 'background-color': '$ui.accent', color: '$ui.onAccent' } : {}) },
  small: { width: '132px', height: '64px' },
  children: [
    ...(!live ? [{ type: 'image', when: [{ test: 'dest.backdrop' }], src: '{dest.backdrop}', alt: '', style: { ...art, opacity: '0.26' } } as Node] : []),
    { type: 'text', text: live ? '◉  {t:ui.live}' : '{dest.name}', style: { 'font-weight': '700', 'font-size': '19px',
      'text-align': 'center', 'line-clamp': '2', padding: '0px 8px' }, small: { 'font-size': '15px' } },
  ],
});

const button = (play: boolean, restart = false): Node => ({
  type: 'box', ...interactive, testId: restart ? 'hero-restart' : play ? 'hero-primary' : 'hero-more',
  when: play ? [{ test: 'heroAct.playable' }] : [],
  press: restart ? undefined : play ? { action: 'play', arg: '{hero.id}' } : { action: 'select', arg: '{hero.kindId}' },
  label: play ? '{heroAct.actionLabel}' : '{t:hero.moreInfo}',
  style: { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '8px', 'border-radius': '5px',
    height: '46px', padding: '0px 22px', 'background-color': play ? '$ui.ink' : '#ffffff38', color: play ? '$ui.page' : '$ui.ink' },
  small: restart
    ? { padding: '0px', width: '44px', height: '44px', 'justify-content': 'center' }
    : { padding: '0px 12px', height: '44px' },
  children: [
    { type: 'icon', symbol: restart ? 'restart' : play ? 'play' : 'info', style: { width: '17px', height: '17px' } },
    { type: 'text', text: restart ? '{t:ui.restart}' : play ? '{heroAct.actionLabel}' : '{t:hero.moreInfo}', small: restart ? { display: 'none' } : {}, style: {
      'font-size': '14px', 'font-weight': '700', 'text-transform': 'uppercase', 'letter-spacing': '0.06em' } },
  ],
});

export const heroRestart = button(false, true);

const hero: Node = {
  type: 'repeat', over: 'home.hero', item: {
    type: 'box', style: { ...column, position: 'relative', 'overflow-x': 'hidden', 'overflow-y': 'hidden', 'min-height': '58vh', 'justify-content': 'flex-end' },
    small: { 'min-height': '410px' },
    states: [{ when: [{ test: 'env.shortLandscape' }], style: { 'min-height': '260px' } }],
    children: [
      { type: 'widget', widget: 'observe', params: { receipt: '{hero.receipt}' } },
      { type: 'widget', widget: 'heroArtwork', style: fill },
      { type: 'box', style: { ...fill, 'background-image': 'linear-gradient(90deg, #101a22f5 0%, #101a22ad 34%, #101a2200 77%), linear-gradient(0deg, $ui.page 0%, #101a2200 48%)' },
        small: { 'background-image': 'linear-gradient(0deg, $ui.page 0%, #101a22de 28%, #101a2200 90%)' } },
      { type: 'box', style: { ...column, ...gutter, position: 'relative', gap: '12px', 'max-width': '660px', padding: '52px 4vw 18px' },
        small: { padding: '34px 18px 12px', gap: '8px' },
        children: [
          { type: 'text', text: '{heroAct.reasonLabel}', style: { 'font-size': '13px', 'font-weight': '700', 'text-transform': 'uppercase', 'letter-spacing': '0.08em' } },
          { type: 'text', role: 'heading', level: 2, text: '{hero.name}', style: { 'font-size': 'clamp(40px, 4vw, 74px)', 'letter-spacing': '-0.008em', 'line-height': '1.08', 'font-weight': '550', 'line-clamp': '2' }, small: { 'font-size': '34px' } },
          { type: 'text', text: '{hero.summary}', when: [{ test: 'hero.summary' }, { test: 'env.small', not: true }, { test: 'env.shortLandscape', not: true }],
            style: { 'font-size': '17px', 'line-height': '1.42', 'line-clamp': '3' } },
          { type: 'text', text: '{hero.factsLine}', style: { 'font-size': '14px', 'font-weight': '500', 'line-clamp': '2' } },
          { type: 'box', style: { display: 'flex', 'flex-direction': 'row', 'flex-wrap': 'wrap', gap: '12px', 'margin-top': '8px' }, children: [button(true), button(false)] },
        ] },
      { type: 'box', when: [{ test: 'env.heroCount', is: 'gt', value: '1' }],
        style: { ...gutter, display: 'flex', 'flex-direction': 'row', 'align-items': 'center', 'flex-wrap': 'wrap' },
        small: compact,
        children: [
          { type: 'repeat', over: 'home.heroes', item: {
            type: 'box', testId: 'hero-segment-{index}', press: { action: 'pickHero', arg: '{index}' }, label: '{hero.slideLabel}',
            a11y: { current: [{ test: 'index.current' }] }, style: { padding: '14px 6px', 'flex-shrink': '0' },
            children: [{ type: 'box', style: { width: '20px', height: '4px', 'border-radius': '2px', 'background-color': '$ui.trackStrong' },
              states: [{ when: [{ test: 'index.current' }], style: { 'background-color': '$ui.accent' } }] }],
          } },
          { type: 'box', testId: 'hero-slideshow', press: { action: 'toggle', arg: 'hero-paused' }, label: '{t:hero.slideshowPause}',
            states: [{ when: [{ test: 'env.heroPaused' }], label: '{t:hero.slideshowPlay}', style: {} }], style: { padding: '10px' },
            children: [
              { type: 'icon', symbol: 'pause', when: [{ test: 'env.heroPaused', not: true }], style: { width: '14px', height: '14px' } },
              { type: 'icon', symbol: 'play', when: [{ test: 'env.heroPaused' }], style: { width: '14px', height: '14px' } },
            ] },
        ] },
    ],
  },
};

export const home: Node = {
  type: 'box', style: column,
  children: [
    hero,
    { type: 'box', style: { ...gutter, 'background-color': '$ui.page', display: 'flex', 'flex-direction': 'row', gap: '14px', 'overflow-x': 'auto', 'scrollbar-width': 'none',
      'padding-top': '8px', 'padding-bottom': '30px' }, small: { ...compact, gap: '10px', 'padding-bottom': '20px' },
      children: [hub(true), { type: 'repeat', over: 'home.media', item: hub(false) }] },
    { type: 'repeat', over: 'home.rows', item: { type: 'use', template: 'velaRow' } },
    { type: 'text', text: '{t:ui.nothingHereYet}', role: 'status',
      when: [{ test: 'env.load', is: 'eq', value: 'ready' }, { test: 'env.rowCount', is: 'eq', value: '0' },
        { test: 'env.heroCount', is: 'eq', value: '0' }],
      style: { ...gutter, 'font-size': '20px', color: '$ui.inkSecondary' }, small: compact },
    { type: 'widget', widget: 'sentinel', when: [{ test: 'env.homeHasMore' }], params: { on: 'home' }, style: { height: '80px' } },
  ],
};

const pageArrow = (back: boolean): Node => ({
  type: 'box', when: [{ test: 'env.small', not: true }, { test: 'pager.overflows' }],
  press: { action: back ? 'pagePrev' : 'pageNext', arg: '{row.id}' },
  label: back ? '{t:ui.scrollBack}' : '{t:ui.scrollOn}',
  disabled: [{ test: back ? 'pager.atStart' : 'pager.atEnd' }], disabledStyle: { opacity: '0' },
  style: { ...column, position: 'absolute', top: '42%', [back ? 'left' : 'right']: '1vw',
    'align-items': 'center', 'justify-content': 'center', width: '40px', height: '52px',
    'background-color': '$ui.glass', 'border-radius': '6px', 'z-index': '12' },
  hover: { 'background-color': '$ui.raised' }, focus,
  children: [{ type: 'icon', symbol: 'forward-chevron', style: { width: '20px', height: '20px', rotate: back ? '180deg' : '0deg' } }],
});

export const shelf: Node = {
  type: 'box', style: { ...column, position: 'relative', 'padding-bottom': '20px' },
  children: [
    { type: 'text', text: '{row.name}', role: 'heading', level: 2,
      style: { ...gutter, 'text-transform': 'uppercase', 'letter-spacing': '0.085em', 'font-weight': '700', 'font-size': '15px' },
      small: { ...compact, 'font-size': '13px' } },
    { type: 'box', pager: { inset: 28, peek: 72 },
      style: { ...gutter, display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start', gap: '16px',
        'padding-top': '12px', 'padding-bottom': '12px', 'overflow-x': 'auto', 'overflow-y': 'hidden', 'scrollbar-width': 'none' },
      small: { ...compact, gap: '10px' },
      children: [{ type: 'repeat', over: 'row.items', item: { type: 'use', template: 'velaCard' } }] },
    pageArrow(true), pageArrow(false),
  ],
};
