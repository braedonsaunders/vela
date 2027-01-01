// The platform symbols documents name (`symbol: 'play-fill'`), as 24x24 path data drawn in the
// text colour, or multi-colour vector layers (`layers`, with optional intrinsic `viewBox`).
// Vela's own geometry; a document may instead give its own `paths`. The roles from `filter` down
// are the compiled skins' shapes (Exact's symbol table at exact-client-final).
export interface SymbolLayer {
  d: string;
  /** Fill colour; defaults to 'none' when `stroke` is set, or currentColor when omitted. */
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
  opacity?: number;
}

export interface SymbolSpec {
  paths: string[];
  stroke?: boolean;
  /** Multi-colour vector layers painted in order instead of single-colour `paths`. */
  layers?: SymbolLayer[];
  /** Intrinsic viewBox when the mark is not square 24x24 (e.g. wide rating badges). */
  viewBox?: string;
}

const METACRITIC_BOX = 'M6 1.5H18C20.5 1.5 22.5 3.5 22.5 6V18C22.5 20.5 20.5 22.5 18 22.5H6C3.5 22.5 1.5 20.5 1.5 18V6C1.5 3.5 3.5 1.5 6 1.5Z';
const METACRITIC_M = 'M4.8 7.6H7.3V9.1C8.0 8.0 9.1 7.3 10.5 7.3C11.8 7.3 12.7 7.9 13.2 8.9C14.0 7.9 15.1 7.3 16.4 7.3C18.2 7.3 19.2 8.6 19.2 10.8V16.8H16.6V11.3C16.6 10.2 16.1 9.6 15.2 9.6C14.1 9.6 13.3 10.3 13.3 11.4V16.8H10.7V11.3C10.7 10.2 10.2 9.6 9.3 9.6C8.2 9.6 7.4 10.3 7.4 11.4V16.8H4.8V7.6Z';

const metacriticSymbol = (bg: string, fg: string): SymbolSpec => ({
  paths: [],
  layers: [
    { d: METACRITIC_BOX, fill: bg },
    { d: 'M6 2.3H18C20.0 2.3 21.7 4.0 21.7 6V18C21.7 20.0 20.0 21.7 18 21.7H6C4.0 21.7 2.3 20.0 2.3 18V6C2.3 4.0 4.0 2.3 6 2.3Z', fill: 'none', stroke: fg, strokeWidth: 0.7, opacity: 0.22 },
    { d: METACRITIC_M, fill: fg },
  ],
});

export const SYMBOLS: Record<string, SymbolSpec> = {
  // Plugin screens (the kit and plugin documents; Sports' glyphs).
  grid: { paths: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'], stroke: true },
  /** Add to multiview on a plugin screen: four rounded 8x8 tiles (Sports' GridMark). */
  tiles: { paths: ['M4.5 3h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 3 9.5v-5A1.5 1.5 0 0 1 4.5 3z', 'M14.5 3h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 13 9.5v-5A1.5 1.5 0 0 1 14.5 3z', 'M4.5 13h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 3 19.5v-5A1.5 1.5 0 0 1 4.5 13z', 'M14.5 13h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 13 19.5v-5A1.5 1.5 0 0 1 14.5 13z'], stroke: true },
  'eye-off': { paths: ['M3 3l18 18', 'M10.6 5.1A10.4 10.4 0 0 1 12 5c6 0 9.5 7 9.5 7a17.6 17.6 0 0 1-3 3.9', 'M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 19 12 19a9.7 9.7 0 0 0 4.4-1', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'], stroke: true },
  /** Rotten Tomatoes critics: fresh red tomato with green leafy crown. */
  'rating-tomato': {
    paths: [],
    layers: [
      { d: 'M12 7.6C15.1 6.0 21.3 7.4 21.7 13.6C22.0 18.6 17.6 22.3 12 22.3C6.4 22.3 2.0 18.6 2.3 13.6C2.7 7.4 8.9 6.0 12 7.6Z', fill: '#FA320A' },
      { d: 'M19.8 11.4C20.4 16.4 16.6 20.6 11.2 21.1C15.5 22.2 21.4 18.9 21.7 13.6C21.7 12.7 21.0 11.8 19.8 11.4Z', fill: '#C91902', opacity: 0.4 },
      { d: 'M5.9 11.8C6.6 9.9 8.4 8.9 9.9 9.2C9.1 9.9 8.1 10.9 7.5 12.5C7.1 13.4 5.5 13.0 5.9 11.8Z', fill: '#FFFFFF', opacity: 0.45 },
      { d: 'M12 8.2L8.2 5.4L10.3 8.8L6.0 9.6L10.4 10.7L9.3 12.9L12 10.8L14.7 12.9L13.6 10.7L18.0 9.6L13.7 8.8L15.8 5.4L12 8.2Z', fill: '#3BB318' },
      { d: 'M11.2 8.1C11.1 5.6 12.1 3.6 14.0 2.1L15.3 3.4C13.8 4.5 13.1 6.0 13.1 8.1Z', fill: '#217A0E' },
    ],
  },
  /** Rotten Tomatoes critics: green rotten splat with droplets. */
  'rating-splat': {
    paths: [],
    layers: [
      { d: 'M11.6 3.1C12.7 2.8 13.7 3.8 13.4 5.1C13.2 6.2 13.8 7.0 14.8 6.8C16.2 6.4 17.6 5.2 18.7 5.8C19.8 6.4 19.6 8.0 18.4 8.9C17.4 9.7 17.4 10.7 18.5 11.2C20.2 11.8 21.7 12.6 21.5 14.0C21.3 15.3 19.6 15.7 18.1 15.3C17.0 15.0 16.3 15.6 16.7 16.8C17.3 18.4 17.7 19.9 16.5 20.6C15.3 21.3 14.1 20.2 13.4 18.9C12.8 17.8 11.9 17.8 11.2 18.9C10.3 20.3 9.1 21.4 7.8 20.8C6.6 20.2 6.9 18.6 7.6 17.3C8.2 16.2 7.6 15.4 6.5 15.6C4.7 16.0 3.0 16.1 2.6 14.8C2.2 13.5 3.6 12.4 5.2 11.9C6.4 11.6 6.6 10.7 5.8 9.7C4.7 8.4 4.1 7.0 5.1 6.1C6.1 5.2 7.6 6.2 8.6 7.2C9.5 8.0 10.4 7.7 10.5 6.4C10.6 4.7 10.5 3.4 11.6 3.1Z', fill: '#47C226' },
      { d: 'M2.6 7.5A1.2 1.2 0 1 0 5.0 7.5A1.2 1.2 0 1 0 2.6 7.5ZM19.8 4.4A1.1 1.1 0 1 0 22.0 4.4A1.1 1.1 0 1 0 19.8 4.4ZM19.1 19.3A1.15 1.15 0 1 0 21.4 19.3A1.15 1.15 0 1 0 19.1 19.3Z', fill: '#47C226' },
      { d: 'M12.3 9.2C14.7 9.2 16.4 10.9 16.3 13.1C16.2 15.2 14.3 16.7 12.1 16.6C9.9 16.5 8.4 14.9 8.5 12.8C8.6 10.7 10.2 9.2 12.3 9.2Z', fill: '#2C9615', opacity: 0.45 },
      { d: 'M9.4 11.0C9.9 10.1 11.1 9.6 12.0 9.9C11.4 10.4 10.8 11.0 10.4 11.8C10.1 12.4 9.0 11.8 9.4 11.0Z', fill: '#B5F742', opacity: 0.7 },
    ],
  },
  /** Rotten Tomatoes critics: Certified Fresh gold seal with red tomato. */
  'rating-certified': {
    paths: [],
    layers: [
      { d: 'M23.2 12L21.18 14.46L21.7 17.6L18.72 18.72L17.6 21.7L14.46 21.18L12 23.2L9.54 21.18L6.4 21.7L5.28 18.72L2.3 17.6L2.82 14.46L0.8 12L2.82 9.54L2.3 6.4L5.28 5.28L6.4 2.3L9.54 2.82L12 0.8L14.46 2.82L17.6 2.3L18.72 5.28L21.7 6.4L21.18 9.54Z', fill: '#F5B800' },
      { d: 'M12 3.6A8.4 8.4 0 1 0 12 20.4A8.4 8.4 0 1 0 12 3.6Z', fill: '#B81808' },
      { d: 'M12 9.4C14.1 8.4 17.8 9.4 18.0 13.2C18.2 16.3 15.5 18.4 12 18.4C8.5 18.4 5.8 16.3 6.0 13.2C6.2 9.4 9.9 8.4 12 9.4Z', fill: '#FA320A' },
      { d: 'M8.2 12.2C8.6 11.0 9.8 10.4 10.7 10.6C10.1 11.1 9.5 11.8 9.2 12.7C8.9 13.2 7.9 13.0 8.2 12.2Z', fill: '#FFFFFF', opacity: 0.45 },
      { d: 'M12 9.8L9.6 8.0L10.8 10.2L8.2 10.7L10.9 11.4L10.3 12.8L12 11.5L13.7 12.8L13.1 11.4L15.8 10.7L13.2 10.2L14.4 8.0L12 9.8ZM11.5 9.6C11.5 8.0 12.2 6.8 13.4 5.9L14.2 6.7C13.3 7.4 12.8 8.3 12.8 9.6Z', fill: '#47C41D' },
    ],
  },
  /** Rotten Tomatoes Popcornmeter: upright red-and-white striped bucket overflowing with golden popcorn. */
  'rating-popcorn': {
    paths: [],
    layers: [
      { d: 'M6.6 9.8C5.4 9.2 5.3 7.2 6.8 6.4C7.2 4.7 9.4 3.9 10.9 4.8C11.8 3.2 14.3 3.3 15.1 5.0C16.8 4.5 18.5 6.0 18.0 7.7C19.1 8.4 18.7 9.9 17.4 10.2H6.6Z', fill: '#F4B800' },
      { d: 'M7.3 9.4C6.5 8.7 6.8 7.3 7.9 7.0C8.4 5.5 10.2 5.0 11.3 5.8C12.2 4.5 14.1 4.6 14.7 6.0C16.0 5.7 17.3 6.8 16.9 8.1C17.5 8.6 17.3 9.4 16.5 9.6H7.3Z', fill: '#FFE26A' },
      { d: 'M8.4 6.9A1.35 1.35 0 1 0 11.1 6.9A1.35 1.35 0 1 0 8.4 6.9ZM12.3 5.7A1.45 1.45 0 1 0 15.2 5.7A1.45 1.45 0 1 0 12.3 5.7ZM14.4 8.0A1.25 1.25 0 1 0 16.9 8.0A1.25 1.25 0 1 0 14.4 8.0Z', fill: '#FFF7C7' },
      { d: 'M5.1 10.5H18.9L16.9 21.4C16.7 22.1 16.1 22.6 15.3 22.6H8.7C7.9 22.6 7.3 22.1 7.1 21.4L5.1 10.5Z', fill: '#FFF8EC' },
      { d: 'M5.4 11.3H8.1L9.2 22.6H8.4C7.7 22.6 7.2 22.1 7.1 21.4L5.4 11.3ZM10.5 11.3H13.5L13.1 22.6H10.9L10.5 11.3ZM15.9 11.3H18.6L16.9 21.4C16.8 22.1 16.3 22.6 15.6 22.6H14.8L15.9 11.3Z', fill: '#E62E2D' },
      { d: 'M4.4 9.8C4.4 9.3 4.8 8.9 5.3 8.9H18.7C19.2 8.9 19.6 9.3 19.6 9.8V11.0C19.6 11.4 19.2 11.8 18.8 11.8H5.2C4.8 11.8 4.4 11.4 4.4 11.0V9.8Z', fill: '#C61D1D' },
    ],
  },
  /** Rotten Tomatoes Popcornmeter: tipped bucket with spilled popcorn kernels. */
  'rating-popcorn-spilled': {
    paths: [],
    layers: [
      { d: 'M2.5 13.7L9.6 7.6L15.0 16.4L6.2 19.9C5.5 20.2 4.7 19.9 4.3 19.3L2.2 15.8C1.8 15.1 2.0 14.2 2.5 13.7Z', fill: '#FFF8EC' },
      { d: 'M2.7 13.5L9.6 7.6L11.0 9.9L3.6 15.4Z', fill: '#E62E2D' },
      { d: 'M4.2 16.8L12.1 11.6L13.4 13.8L5.3 18.6Z', fill: '#E62E2D' },
      { d: 'M9.3 7.2C10.0 6.8 11.3 7.9 12.8 10.3C14.3 12.7 15.6 15.7 15.0 16.4C14.4 17.0 12.9 15.3 11.5 13.0C10.0 10.6 8.7 7.6 9.3 7.2Z', fill: '#A81818' },
      { d: 'M15.4 12.6C15.9 11.2 17.8 11.3 18.3 12.6C19.6 12.7 20.3 14.3 19.3 15.4C19.8 16.5 18.7 17.9 17.4 17.5C16.2 18.2 14.8 17.1 15.2 15.8C14.3 14.9 14.4 13.3 15.4 12.6Z', fill: '#94C234' },
      { d: 'M15.9 13.1A1.2 1.2 0 1 0 18.3 13.1A1.2 1.2 0 1 0 15.9 13.1ZM16.9 15.5A1.25 1.25 0 1 0 19.4 15.5A1.25 1.25 0 1 0 16.9 15.5ZM18.8 18.7A1.45 1.45 0 1 0 21.7 18.7A1.45 1.45 0 1 0 18.8 18.7ZM13.2 19.5A1.4 1.4 0 1 0 16.0 19.5A1.4 1.4 0 1 0 13.2 19.5ZM16.4 20.4A1.25 1.25 0 1 0 18.9 20.4A1.25 1.25 0 1 0 16.4 20.4Z', fill: '#D9EE78' },
    ],
  },
  /** IMDb: classic yellow pill badge with bold condensed vector IMDb mark. */
  'rating-imdb': {
    paths: [],
    viewBox: '0 0 42 24',
    layers: [
      { d: 'M4.5 2H37.5C39.7 2 41.5 3.8 41.5 6V18C41.5 20.2 39.7 22 37.5 22H4.5C2.3 22 0.5 20.2 0.5 18V6C0.5 3.8 2.3 2 4.5 2Z', fill: '#F5C518' },
      { d: 'M4.6 6.4H7.6V17.6H4.6ZM9.3 6.4H12.4L14.3 12.1L16.2 6.4H19.3V17.6H16.6V11.2L15.1 17.6H13.5L12.0 11.2V17.6H9.3ZM21.0 6.4H24.9C27.5 6.4 28.8 7.8 28.8 10.6V13.4C28.8 16.2 27.5 17.6 24.9 17.6H21.0ZM23.8 8.7V15.3H24.7C25.6 15.3 26.0 14.7 26.0 13.3V10.7C26.0 9.3 25.6 8.7 24.7 8.7ZM30.3 6.4H33.0V10.0C33.5 9.5 34.2 9.2 35.0 9.2C36.6 9.2 37.5 10.2 37.5 12.2V14.7C37.5 16.7 36.6 17.7 35.0 17.7C34.1 17.7 33.4 17.4 32.9 16.9L32.7 17.6H30.3ZM33.0 12.0V14.9C33.0 15.5 33.3 15.8 33.9 15.8C34.5 15.8 34.8 15.5 34.8 14.8V12.1C34.8 11.4 34.5 11.1 33.9 11.1C33.3 11.1 33.0 11.4 33.0 12.0Z', fill: '#000000', fillRule: 'evenodd' },
    ],
  },
  /** Metacritic score box: green (>= 61), yellow (40-60), red (<= 39). */
  'rating-metacritic-green': metacriticSymbol('#54C144', '#FFFFFF'),
  'rating-metacritic-yellow': metacriticSymbol('#FFCC33', '#111111'),
  'rating-metacritic-red': metacriticSymbol('#E53935', '#FFFFFF'),
  /** Letterboxd: three overlapping orange, green and blue dots with crisp intersection lenses. */
  'rating-letterboxd': {
    paths: [],
    viewBox: '0 0 38 24',
    layers: [
      { d: 'M8.6 5.8A6.2 6.2 0 1 0 8.6 18.2A6.2 6.2 0 1 0 8.6 5.8Z', fill: '#FF8000' },
      { d: 'M19 5.8A6.2 6.2 0 1 0 19 18.2A6.2 6.2 0 1 0 19 5.8Z', fill: '#00E054' },
      { d: 'M29.4 5.8A6.2 6.2 0 1 0 29.4 18.2A6.2 6.2 0 1 0 29.4 5.8Z', fill: '#40BCF4' },
      { d: 'M13.8 8.62A6.2 6.2 0 0 1 13.8 15.38A6.2 6.2 0 0 1 13.8 8.62ZM24.2 8.62A6.2 6.2 0 0 1 24.2 15.38A6.2 6.2 0 0 1 24.2 8.62Z', fill: '#FFFFFF' },
    ],
  },
  /** TMDB: dark navy badge with mint-to-cyan TMDB wordmark. */
  'rating-tmdb': {
    paths: [],
    viewBox: '0 0 44 24',
    layers: [
      { d: 'M4.5 2.1H39.5C41.7 2.1 43.4 3.8 43.4 6V18C43.4 20.2 41.7 21.9 39.5 21.9H4.5C2.3 21.9 0.6 20.2 0.6 18V6C0.6 3.8 2.3 2.1 4.5 2.1Z', fill: '#032541', stroke: '#01B4E4', strokeWidth: 1.2 },
      { d: 'M4.2 6.8H11.4V9.0H9.0V17.2H6.6V9.0H4.2ZM12.6 6.8H15.3L17.2 12.3L19.1 6.8H21.8V17.2H19.4V11.2L18.0 17.2H16.4L15.0 11.2V17.2H12.6Z', fill: '#90CEA1' },
      { d: 'M23.5 6.8H27.3C29.8 6.8 31.1 8.3 31.1 12.0C31.1 15.7 29.8 17.2 27.3 17.2H23.5ZM25.9 8.9V15.1H27.1C28.2 15.1 28.7 14.3 28.7 12.0C28.7 9.7 28.2 8.9 27.1 8.9ZM32.6 6.8H36.6C38.6 6.8 39.7 7.8 39.7 9.4C39.7 10.6 39.1 11.4 38.1 11.7C39.3 12.1 40.0 13.0 40.0 14.3C40.0 16.1 38.8 17.2 36.7 17.2H32.6ZM35.0 8.7V11.0H36.4C37.1 11.0 37.5 10.6 37.5 9.8C37.5 9.1 37.1 8.7 36.4 8.7ZM35.0 12.8V15.3H36.6C37.4 15.3 37.8 14.9 37.8 14.1C37.8 13.2 37.4 12.8 36.6 12.8Z', fill: '#01B4E4', fillRule: 'evenodd' },
    ],
  },
  bell: { paths: ['M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z', 'M10 21h4'], stroke: true },
  'bell-fill': { paths: ['M5 15.7V11a7 7 0 1 1 14 0v4.7l1.6 2.2a.8.8 0 0 1-.65 1.3H4.05a.8.8 0 0 1-.65-1.3z', 'M9.5 20.2h5a2.5 2.5 0 0 1-5 0z'] },
  star: { paths: ['M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z'], stroke: true },
  tv: { paths: ['M3.5 6.5h17v11h-17z', 'M8.5 21h7', 'M9 2.5l3 4 3-4'], stroke: true },
  trophy: { paths: ['M8 4h8v5a4 4 0 0 1-8 0z', 'M8 6H5a3 3 0 0 0 3 4', 'M16 6h3a3 3 0 0 1-3 4', 'M12 13v4', 'M8.5 20h7'], stroke: true },
  'play-fill': { paths: ['M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z'] },
  disc: { paths: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0z'], stroke: true },
  play: { paths: ['M7.5 5.2v13.6L19 12z'], stroke: true },
  'stop-fill': { paths: ['M6 6h12v12H6z'] },
  'cancel-series': { paths: ['M3 5h13v12H3zM6 19h13V8M7 8l5 6m0-6-5 6'], stroke: true },
  pause: { paths: ['M8 5v14M16 5v14'], stroke: true },
  /** Start a paused slideshow again: a turning arrow round a small play mark (not the play glyph). */
  autoplay: { paths: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4', 'M10.5 9.2v5.6l4.4-2.8z'], stroke: true },
  close: { paths: ['M6 6l12 12M18 6L6 18'], stroke: true },
  /** Add (a server, in the profile menu). */
  plus: { paths: ['M12 5v14M5 12h14'], stroke: true },
  /** A programme that plays again from the channel's archive: a turning-back arrow. */
  replay: { paths: ['M4 10a8 8 0 1 1 1 8M4 4v6h6'], stroke: true },
  'thumbs-up': { paths: ['M7 10v10H3V10zM7 10l5-7 1.5 1v5H20a1 1 0 0 1 1 1.2l-2 8a2 2 0 0 1-2 1.8H7'], stroke: true },
  'thumbs-down': { paths: ['M7 14V4H3v10zM7 14l5 7 1.5-1v-5H20a1 1 0 0 0 1-1.2l-2-8A2 2 0 0 0 17 4H7'], stroke: true },
  checkmark: { paths: ['M4.5 12.5l5 5L19.5 7'], stroke: true },
  'check-circle': { paths: ['M21 11.1V12a9 9 0 1 1-5.3-8.2M21 5l-10 10-3-3'], stroke: true },
  circle: { paths: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z'], stroke: true },
  search: { paths: ['M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20'], stroke: true },
  lock: { paths: ['M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'], stroke: true },
  'arrow-up': { paths: ['M12 19V5m-6 6 6-6 6 6'], stroke: true },
  'arrow-down': { paths: ['M12 5v14m-6-6 6 6 6-6'], stroke: true },
  'down-chevron': { paths: ['M5 9l7 7 7-7'], stroke: true },
  'forward-chevron': { paths: ['M9 5l7 7-7 7'], stroke: true },
  back: { paths: ['M15 5l-7 7 7 7'], stroke: true },
  alert: { paths: ['M12 3.5l9.5 16.5h-19zM12 10v4.5M12 17.4v.1'], stroke: true },
  info: { paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.4v.1'], stroke: true },
  external: { paths: ['M14 4h6v6M20 4l-9 9M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6'], stroke: true },
  copy: { paths: ['M8 8h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h2'], stroke: true },
  smartphone: { paths: ['M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM11 18.5h2'], stroke: true },
  'sign-out': { paths: ['M14 4H6v16h8M10 12h10M17 8.5l3.5 3.5-3.5 3.5'], stroke: true },
  heart: { paths: ['M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z'], stroke: true },
  'heart-fill': { paths: ['M12 20.5s-8-4.8-8-10.6A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 2.9c0 5.8-8 10.6-8 10.6z'] },
  bookmark: { paths: ['M7 3.5h10a1 1 0 0 1 1 1V21l-6-4-6 4V4.5a1 1 0 0 1 1-1z'], stroke: true },
  'bookmark-fill': { paths: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5V22L12 17.7 5.5 22V4.5A1.5 1.5 0 0 1 7 3z'] },
  restart: { paths: ['M4.2 9A8.5 8.5 0 1 1 4 15M4.2 9V4.5M4.2 9h4.5'], stroke: true },
  remove: { paths: ['M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5'], stroke: true },
  /** Four tiles: Live TV multiview. */
  multiview: { paths: ['M3.5 5.5h7.5v6H3.5zM13 5.5h7.5v6H13zM3.5 13.5h7.5v6H3.5zM13 13.5h7.5v6H13z'], stroke: true },
  download: { paths: ['M12 3v12M7 10l5 5 5-5M4 16v4h16v-4'], stroke: true },
  'playlist-add': { paths: ['M4 6h15M4 11h15M4 16h7M17 14v7M13.5 17.5h7'], stroke: true },
  'star-fill': { paths: ['M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1-4.5-4.2 6.1-.8z'] },
  sort: { paths: ['M7 4v16M3.5 16.5L7 20l3.5-3.5M17 20V4M13.5 7.5L17 4l3.5 3.5'], stroke: true },
  calendar: { paths: ['M4 6h16v14H4zM4 10h16M8 3.5V7M16 3.5V7'], stroke: true },
  speaker: { paths: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11'], stroke: true },
  'speaker-mute': { paths: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5'], stroke: true },
  layers: { paths: ['M12 3.5l9 4.5-9 4.5L3 8zM3 12.5l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5'], stroke: true },
  filter: { paths: ['M4 7h16M7 12h10M10 17h4'], stroke: true },
  sliders: { paths: ['M4 6h10M18 6h2M14 4v4M4 12h4M12 12h8M8 10v4M4 18h12M16 16v4'], stroke: true },
  sparkles: {
    paths: ['M10 3l1.8 5.2L17 10l-5.2 1.8L10 17l-1.8-5.2L3 10l5.2-1.8zM18 14l.9 2.1L21 17l-2.1.9L18 20l-.9-2.1L15 17l2.1-.9z'],
    stroke: true,
  },
  home: { paths: ['M3 10l9-7 9 7M5 9v12h5v-7h4v7h5V9'], stroke: true },
  menu: { paths: ['M4 6h16M4 12h16M4 18h16'], stroke: true },
  person: {
    paths: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM6 19v-1a6 4 0 0 1 12 0v1'],
    stroke: true,
  },
  radio: {
    paths: [
      'M4 9h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM6 9l12-5',
      'M10.5 14.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM14 13h4M14 16h4',
    ],
    stroke: true,
  },
  list: { paths: ['M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01'], stroke: true },
  /** Music: play this next (a list with an arrow into its top). */
  'play-next': { paths: ['M11 6h10M11 11h10M4 16h17M4 21h17', 'M3.5 4.5l4 3.5-4 3.5z'], stroke: true },
  /** Music: add to the end of the queue. */
  queue: { paths: ['M4 6h16M4 11h16M4 16h9M18 14v7M14.5 17.5h7'], stroke: true },
  /** Music: an artist (a head and a microphone line). */
  artist: { paths: ['M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM3.5 20.5v-1a6.5 5 0 0 1 10-4.2M17.5 11.5v7M17.5 18.5a2 2 0 1 1-2-2h2M17.5 11.5l3 1'], stroke: true },
  /** Music: an album (a sleeve with its record). */
  album: { paths: ['M3.5 4.5h11v15h-11zM14.5 7.5a4.5 4.5 0 1 1 0 9M9 12h.01'], stroke: true },
  /** Music: lyrics (a speech mark with lines). */
  lyrics: { paths: ['M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.5V16.5h-1a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM8 9.5h8M8 13h5'], stroke: true },
  /** Music: your library (a stack of sleeves on a shelf). */
  library: { paths: ['M4.5 4v16M9 4v16M13.5 4.5l5.5 15'], stroke: true },
  /** More actions: three dots. */
  more: { paths: ['M5 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM12 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM19 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z'] },
  clock: { paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2'], stroke: true },
  /** Collapse or expand the library: a panel with its edge. */
  sidebar: { paths: ['M4 4.5h16v15H4zM9.5 4.5v15'], stroke: true },
  /** Expand to full screen. */
  expand: { paths: ['M14.5 4H20v5.5M20 4l-6.5 6.5M9.5 20H4v-5.5M4 20l6.5-6.5'], stroke: true },
};

/** Intrinsic width / height ratio of a symbol's viewBox (1 for 24x24 marks). */
export function viewBoxAspect(viewBox: string | undefined): number {
  if (!viewBox) return 1;
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  const width = parts[2], height = parts[3];
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : 1;
}
