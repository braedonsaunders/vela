import type { SkinDocument } from '../../../skin';
import { card, home, heroRestart, shelf } from './home';
import { shell } from './shell';

const version = '1.0.2';
const asset = (file: string) => `/vela/v0/appearance/skins/hubline/${version}/${file}`;
const font = '"DM Sans", system-ui, sans-serif';

export default {
  schema: 1, renderer: 36, id: 'hubline', version, name: 'Hubline',
  tagline: 'Live TV and your libraries in the front row, with bright green on deep slate.',
  preview: asset('preview.jpg'),
  swatches: ['#101a22', '#28e598', '#ffffff', '#233844', '#bfcbd1'],
  fonts: { dm: { family: 'DM Sans', files: [{ url: asset('dm-sans.ttf'), weight: '100 1000', style: 'normal' }] } },
  ui: {
    page: '#101a22', raised: '#233844', ink: '#ffffff', inkSecondary: '#bfcbd1', inkQuiet: '#9aacb6',
    inkInverse: '#101a22', inkHover: '#ffffff', accent: '#28e598', onAccent: '#081b17',
    control: '#ffffff21', controlHover: '#ffffff38', glass: '#101a22ee', popover: '#192933',
    focusHalo: '#28e59855', live: '#28e598', font, fontDisplay: font,
    radiusControl: 6, radiusCard: 8, radiusPanel: 12,
  },
  slots: { home, shell },
  templates: { velaHeroRestart: heroRestart, velaRow: shelf, velaCard: card, velaCardWide: card, velaCardTile: card, velaCardHero: card },
  routes: { live: { type: 'widget', widget: 'guide', style: { flex: '1' } } },
} satisfies SkinDocument;
