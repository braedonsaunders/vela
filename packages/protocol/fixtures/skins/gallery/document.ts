import { templates } from './cards';
import type { SkinDocument } from '../../../skin';
import { shell } from './shell';
import { home, restart } from './home';

export default {
  schema: 1,
  renderer: 37,
  id: 'gallery',
  name: 'Gallery',
  version: '1.0.4',
  tagline: 'A midnight gallery with editorial titles and network spotlights.',
  preview: '/vela/v0/appearance/skins/gallery/1.0.4/preview.jpg',
  swatches: ['#070a11', '#ffffff', '#80baff', '#141b28', '#384860'],
  ui: {
    page: '#070a11', raised: '#141b28', ink: '#ffffff', inkSecondary: '#d1d7e2', inkQuiet: '#9daaba',
    inkInverse: '#070a11', inkHover: '#ffffff', accent: '#80baff', onAccent: '#070a11',
    control: '#ffffff38', controlHover: '#ffffff52', focusFill: '#ffffff66', glass: '#070a11d9',
    glassEdge: '#ffffff20', glassEdgeStrong: '#ffffff55', popover: '#141b28', scrim: '#000000bf',
    track: '#ffffff38', trackStrong: '#ffffff66', focusHalo: '#ffffff44', shadow: '#00000099',
    skeleton: '#ffffff0d', skeletonLight: '#ffffff1f', alert: '#ff76551f', live: '#fc545b',
    font: 'system-ui, sans-serif', fontDisplay: '"Instrument Serif", serif',
    radiusControl: 5, radiusCard: 4, radiusPanel: 10,
  },
  // No staggered entrances on dense rails, including the lite TV tier.
  motion: { velaCard: { keyframes: 'none', duration: 0 } },
  templates: { ...templates, velaHeroRestart: restart },
  slots: { shell, home },
  traits: { barMask: false, panSections: false, page: '#070a11', ink: '#ffffff' },
  detail: { wide: 'fullscreen', small: 'fullscreen' },
} satisfies SkinDocument;
