import type { SkinDocument } from '../../../skin';
import { home, door, restart } from './home';
import { shell } from './shell';

const sans = 'system-ui, Roboto, sans-serif';

export default {
  schema: 1, renderer: 37, id: 'starlit', version: '1.0.3', name: 'Starlit',
  tagline: 'A midnight carousel with glowing doors into your favourite worlds.',
  preview: '/vela/v0/appearance/skins/starlit/1.0.3/preview.jpg',
  swatches: ['#06111b', '#102b37', '#f9fafc', '#28354e', '#7ddff5'],
  ui: {
    page: '#06111b', raised: '#192235', ink: '#f9fafc', inkSecondary: '#c1c6d1', inkQuiet: '#989fac',
    inkInverse: '#090b11', inkHover: '#ffffff', accent: '#ffffff', onAccent: '#090b11',
    control: '#ffffff24', controlHover: '#ffffff42', glass: '#102b37ef', glassEdge: '#ffffff24',
    glassEdgeStrong: '#ffffff66', popover: '#121827', scrim: '#000000bf', track: '#ffffff40',
    trackStrong: '#ffffff80', focusHalo: '#ffffff66', shadow: '#00000099', skeleton: '#ffffff12',
    skeletonLight: '#ffffff24', alert: '#ff885533', live: '#ff5465', font: sans, fontDisplay: sans,
    radiusControl: 5, radiusCard: 8, radiusPanel: 12,
  },
  detail: { wide: 'fullscreen', small: 'fullscreen', frame: { flat: true } },
  strings: { en: { profile: 'Profile', forYou: 'For You', details: 'Details' } },
  slots: { shell, home },
  templates: { velaNetworkTile: door, velaHeroRestart: restart },
} satisfies SkinDocument;
