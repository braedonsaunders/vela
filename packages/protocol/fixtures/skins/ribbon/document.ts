import type { SkinDocument } from '../../../skin';
import { templates } from './cards';
import { heroRestart, home } from './home';
import { font } from './look';
import { shell } from './shell';

const version = '1.0.4';
const asset = (file: string) => `/vela/v0/appearance/skins/ribbon/${version}/${file}`;

const ribbon: SkinDocument = {
  schema: 1, renderer: 37, id: 'ribbon', name: 'Ribbon', version,
  tagline: 'Wall-to-wall stories, bold rankings and a flash of red.',
  preview: asset('preview.jpg'), swatches: ['#000000', '#e90f23', '#ffffff', '#191919', '#bcbcbc'],
  fonts: { roboto: { family: 'Ribbon Roboto', files: [400, 700, 900].map(weight => ({
    url: asset(`roboto-${weight}.ttf`), weight, style: 'normal' as const,
  })) } },
  ui: {
    page: '#000000', raised: '#191919', ink: '#ffffff', inkSecondary: '#cccccc', inkQuiet: '#aaaaaa',
    inkInverse: '#000000', inkHover: '#ffffff', accent: '#e90f23', onAccent: '#ffffff', control: '#ffffff22',
    controlHover: '#ffffff38', glass: '#101010ed', glassEdge: '#ffffff22', glassEdgeStrong: '#ffffff55',
    popover: '#191919', scrim: '#000000bb', track: '#ffffff55', trackStrong: '#ffffff88',
    focusHalo: '#ffffff66', shadow: '#000000aa', skeleton: '#ffffff11', skeletonLight: '#ffffff22',
    alert: '#e90f232a', live: '#e90f23', font, fontDisplay: font, radiusControl: 24, radiusCard: 7, radiusPanel: 12,
  },
  tokens: {},
  strings: { en: {
    home: 'Home', sections: 'Main navigation', live: 'Live TV', velaHome: 'Vela home', search: 'Search',
    profile: 'Profile and appearance', previous: 'Earlier in {row.name}', next: 'More in {row.name}',
    info: 'More info', featured: 'Featured title {index.label} of {env.heroCount}',
    failed: 'Your library could not be reached.', retry: 'Try again', empty: 'No titles yet',
  } },
  templates: { ...templates, velaHeroRestart: heroRestart }, slots: { shell, home },
  detail: { wide: 'fullscreen', small: 'fullscreen' },
  traits: { barMask: false, panSections: false, page: '#000000', ink: '#ffffff', splashOnPaper: false },
};
export default ribbon;
