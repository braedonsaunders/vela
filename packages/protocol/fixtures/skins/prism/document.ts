import type { SkinDocument } from '../../../skin';
import { home, restart } from './home';
import { shell } from './shell';

const font = 'Roboto, system-ui, sans-serif';
const version = '1.0.2';

export default {
  schema: 1, renderer: 37, id: 'prism', name: 'Prism', version,
  tagline: 'Edge-to-edge artwork, floating glass controls and your next watch in focus.',
  preview: `/vela/v0/appearance/skins/prism/${version}/preview.jpg`,
  swatches: ['#000000', '#ffffff', '#262629', '#bababf'],
  ui: {
    page: '#000000', raised: '#1c1c1e', ink: '#ffffff', inkSecondary: '#d1d1d6', inkQuiet: '#bababf',
    inkInverse: '#111113', inkHover: '#eeeeef', accent: '#ffffff', onAccent: '#111113',
    control: '#ffffff24', controlHover: '#ffffff40', focusFill: '#ffffff59', focusHalo: '#ffffff40',
    glass: '#262629cc', glassEdge: '#ffffff30', glassEdgeStrong: '#ffffff55', popover: '#242426f5',
    track: '#ffffff33', trackStrong: '#ffffff70', scrim: '#000000aa', shadow: '#00000099',
    font, fontDisplay: font, radiusCard: 14, radiusControl: 999, radiusPanel: 28,
  },
  traits: { progressFirst: true, barMask: false, page: '#000000', ink: '#ffffff' },
  templates: { velaHeroRestart: restart },
  status: true, slots: { shell, home },
} satisfies SkinDocument;
