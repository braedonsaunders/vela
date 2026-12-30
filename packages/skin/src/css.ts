// CSS values as skin documents write them, turned into the numbers and strings React Native
// takes. Lengths in px, rem, em, ch, vw/vh (and the dynamic viewport units), percentages, and
// calc()/min()/max()/clamp() over them are evaluated here, against the viewport and the font
// size in force. Theme token names become their colours.
import { Platform } from 'react-native';
import { THEME } from './theme';
import { splitTop } from './css-split';
import { TV_INTERFACE_SCALES, tvInterfaceMultiplier, tvPixelScale, type TvInterfaceSize } from './tv-pixel-scale';

export { splitTop } from './css-split';

export interface Viewport {
  width: number;
  height: number;
  /** The handset's physical orientation, independent of keyboard resize. */
  handsetLandscape?: boolean;
  /** Safe-area insets, for env(safe-area-inset-*). */
  insets: { top: number; right: number; bottom: number; left: number };
  /** Safe clearance for the main shell header, in points from the shell's top edge. */
  headerTop?: number;
  pageHeaderBottom?: number;
  /** The safe area at the screen's sides, which the host pads every screen by (so a document
   * lays out between them and its env(safe-area-inset-left/right) is zero). A layer drawn over
   * the whole window, such as a modal, pads by them itself. */
  sides?: { left: number; right: number };
  /** Vertical insets of the outer window when navigation has already consumed them. */
  windowInsets?: { top: number; bottom: number };
  /** Points per CSS px here, when a host draws at its own scale (a plugin overlay over the TV player
   * shares the size of the player controls). */
  pxScale?: number;
  /** The device's interface size, present only on televisions. */
  tvInterfaceSize?: TvInterfaceSize;
  /** With pxScale: the points lengths round to (the player look rounds each size to whole points). */
  pxStep?: number;
  /** A foldable's posture (an iPhone Duo; Android foldables can report the same): `flat` unless the
   * device is partly open, when `division` is where the window divides (the fold and the margins
   * interactive content keeps clear of), in window points from the top left like `insets`. */
  fold?: Fold;
}

/** See Viewport.fold. `book`: the fold upright, held like a book; `tabletop`: the fold across,
 * the lower half resting like a laptop's keyboard. */
export interface Fold {
  posture: 'flat' | 'book' | 'tabletop';
  /** The hinge angle in degrees (180 fully open), where the platform reports it. */
  angle?: number;
  division?: { x: number; y: number; width: number; height: number };
}

/** What a length is measured against: the font size in force, and which viewport axis a
 * percentage inside a mixed expression approximates (React Native cannot mix % with px). */
export interface Measure {
  viewport: Viewport;
  fontSize: number;
  axis: 'x' | 'y';
  /** Fluid font and card sizes follow Interface size. Layout tracks keep real viewport units. */
  scaleViewportUnits?: boolean;
}

const ROOT_FONT = 16;
/** Geometry that historically used native TV points without canvas normalization. */
export function fixedInterfaceScale(viewport: Pick<Viewport, 'tvInterfaceSize'>): number {
  return (Platform.isTV ? TV_INTERFACE_SCALES.small : 1) * tvInterfaceMultiplier(viewport.tvInterfaceSize);
}

export function documentScale(viewport: Pick<Viewport, 'width' | 'height' | 'pxScale' | 'tvInterfaceSize'>): number {
  return viewport.pxScale ?? (viewport.tvInterfaceSize === undefined ? 1
    : tvPixelScale(viewport.width, viewport.height, viewport.tvInterfaceSize));
}

/** A theme token by name, or undefined. */
export function themeToken(name: string): string | undefined {
  return THEME[name];
}

/** `var(--name)` and bare token names (`ink.primary`) replaced by their values. */
export function withTokens(text: string): string {
  return text
    .replace(/var\(--([A-Za-z][\w.-]*)\)/g, (all, name: string) => THEME[name] ?? THEME[name.replace(/^x-/, '')] ?? all)
    .replace(/(^|[\s,(])([a-z][\w-]*(?:\.[\w-]+)+)(?=$|[\s,)])/g, (all, lead: string, name: string) => (THEME[name] ? lead + THEME[name] : all));
}

/** A length's value: a number of points, or a percentage of the parent. */
export type Length = number | `${number}%`;

/** One unit's size in points. Percentages are handled by the caller. */
function unitPoints(unit: string, m: Measure): number | undefined {
  const scale = () => documentScale(m.viewport);
  const viewportUnit = () => m.scaleViewportUnits ? tvInterfaceMultiplier(m.viewport.tvInterfaceSize) : 1;
  switch (unit) {
    case '': return 1;
    case 'px': return scale();
    case 'rem': return ROOT_FONT * (scale());
    case 'em': return m.fontSize;
    case 'ch': return m.fontSize * 0.5;
    case 'ex': return m.fontSize * 0.5;
    case 'vw': case 'svw': case 'lvw': case 'dvw': return m.viewport.width / 100 * viewportUnit();
    case 'vh': case 'svh': case 'lvh': case 'dvh': return m.viewport.height / 100 * viewportUnit();
    case 'vmin': return Math.min(m.viewport.width, m.viewport.height) / 100 * viewportUnit();
    case 'vmax': return Math.max(m.viewport.width, m.viewport.height) / 100 * viewportUnit();
    default: return undefined;
  }
}

/** A tiny evaluator for the expressions documents use: + - * / over lengths and numbers,
 * with calc, min, max, clamp and env(safe-area-inset-*). A percentage is resolved against the
 * viewport axis, an approximation used only inside mixed expressions. */
function evaluate(expression: string, m: Measure): number | undefined {
  const tokens = expression.match(/env\(safe-area-inset-(?:top|right|bottom|left)(?:,[^)]*)?\)|env\(vela-page-header-bottom\)|-?\d*\.?\d+(?:e-?\d+)?[a-z%]*|[a-z-]+\(|[()+\-*/,]/gi);
  if (!tokens) return undefined;
  let at = 0;
  const peek = () => tokens[at];
  const next = () => tokens[at++];

  function primary(): number | undefined {
    const token = next();
    if (token === undefined) return undefined;
    if (token === '(') { const v = sum(); next(); return v; }
    if (token === '-') { const v = primary(); return v === undefined ? undefined : -v; }
    if (token === 'env(vela-page-header-bottom)') return m.viewport.pageHeaderBottom ?? 0;
    const inset = /^env\(safe-area-inset-(top|right|bottom|left)/.exec(token);
    if (inset) return m.viewport.insets[inset[1] as keyof Viewport['insets']];
    const call = /^(calc|min|max|clamp)\($/i.exec(token);
    if (call) {
      const args: (number | undefined)[] = [sum()];
      while (peek() === ',') { next(); args.push(sum()); }
      next();
      if (args.some(a => a === undefined)) return undefined;
      const values = args as number[];
      switch (call[1].toLowerCase()) {
        case 'calc': return values[0];
        case 'min': return Math.min(...values);
        case 'max': return Math.max(...values);
        default: return Math.min(Math.max(values[0], values[1]), values[2]);
      }
    }
    const number = /^(-?\d*\.?\d+(?:e-?\d+)?)([a-z%]*)$/i.exec(token);
    if (!number) return undefined;
    const value = Number(number[1]);
    if (number[2] === '%') return (value / 100) * (m.axis === 'x' ? m.viewport.width : m.viewport.height);
    const unit = unitPoints(number[2].toLowerCase(), m);
    return unit === undefined ? undefined : value * unit;
  }
  function product(): number | undefined {
    let v = primary();
    while (v !== undefined && (peek() === '*' || peek() === '/')) {
      const op = next();
      const r = primary();
      if (r === undefined) return undefined;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function sum(): number | undefined {
    let v = product();
    while (v !== undefined && (peek() === '+' || peek() === '-')) {
      const op = next();
      const r = product();
      if (r === undefined) return undefined;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  const value = sum();
  return at === tokens.length ? value : undefined;
}

/** A length, or undefined when the value is not one (`auto`, keywords, garbage). A plain
 * percentage stays a percentage; anything else is evaluated to points. */
export function length(raw: string, m: Measure): Length | undefined {
  const text = raw.trim();
  const percent = /^(-?\d*\.?\d+)%$/.exec(text);
  if (percent) return `${Number(percent[1])}%`;
  // A percentage mixed with other units: the browser computes it on the web; natively it is approximated.
  if (text.includes('%')) return Platform.OS === 'web' ? (text as Length) : mixedPercent(text, m);
  const value = evaluate(text, m);
  return value === undefined || !Number.isFinite(value) ? undefined : Math.round(value * 100) / 100;
}

/** A native approximation of an expression that mixes a percentage with other units, which
 * React Native cannot express: `calc(P% ± …)` keeps the percentage; `min()`/`max()` keep the
 * argument that wins at the viewport's size, in its own unit; anything else is evaluated with
 * the percentage taken of the viewport. */
function mixedPercent(text: string, m: Measure): Length | undefined {
  const calc = /^calc\(\s*(-?\d*\.?\d+)%\s*[-+]/.exec(text);
  if (calc) return `${Number(calc[1])}%`;
  const call = /^(min|max)\((.*)\)$/.exec(text);
  if (call) {
    const options = splitTop(call[2], 'comma').map(arg => ({ arg, value: evaluate(arg, m) }));
    if (options.some(o => o.value === undefined)) return undefined;
    const pickMin = call[1] === 'min';
    const best = options.reduce((a, b) => ((pickMin ? b.value! < a.value! : b.value! > a.value!) ? b : a));
    return length(best.arg, m);
  }
  const value = evaluate(text, m);
  return value === undefined ? undefined : Math.round(value * 100) / 100;
}

/** A length in points; a percentage resolves against the given base. */
export function points(raw: string, m: Measure, base = 0): number | undefined {
  const value = length(raw, m);
  if (value === undefined) return undefined;
  return typeof value === 'number' ? value : (parseFloat(value) / 100) * base;
}

/** Every length inside free text (a shadow, a gradient) rewritten in px, for the CSS strings
 * React Native parses itself, which take px and percentages only. */
export function pxText(text: string, m: Measure): string {
  const withExpressions = text.replace(/(calc|min|max|clamp)\([^()]*(?:\([^()]*\)[^()]*)*\)/gi, expr => {
    const v = evaluate(expr, m);
    return v === undefined ? expr : `${Math.round(v * 100) / 100}px`;
  });
  return withExpressions.replace(/(-?\d*\.?\d+)(rem|em|ch|vw|vh|dvh|svh|lvh|vmin|vmax)\b/g, (_, n: string, unit: string) =>
    `${Math.round(Number(n) * (unitPoints(unit, m) ?? 1) * 100) / 100}px`);
}

/** A colour React Native accepts, or undefined. Token names and var() become their values. */
export function colour(raw: string): string | undefined {
  const text = withTokens(raw.trim());
  if (!text || text === 'none') return undefined;
  if (/^currentColor$/i.test(text)) return undefined;
  if (/^(color-mix|oklch|oklab|lab|lch)\(/i.test(text)) return undefined;
  return text;
}

/** Stops and direction of a linear-gradient, for masks drawn with expo-linear-gradient. */
export interface LinearGradient {
  colors: string[];
  locations: number[];
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** A gradient's colour stops, with missing positions spread evenly. */
function colourStops(parts: string[]): { colors: string[]; locations: number[] } | undefined {
  const colors: string[] = [];
  const stops: (number | undefined)[] = [];
  for (const part of parts) {
    const pieces = splitTop(part, 'space');
    const pct = pieces.find(p => p.endsWith('%'));
    const c = pieces.find(p => !p.endsWith('%'));
    if (!c) continue;
    colors.push(c === 'black' ? '#000' : c);
    stops.push(pct === undefined ? undefined : parseFloat(pct) / 100);
  }
  if (colors.length < 2) return undefined;
  return { colors, locations: stops.map((s, i) => s ?? i / (stops.length - 1)) };
}

export function linearGradient(raw: string): LinearGradient | undefined {
  const match = /^linear-gradient\((.*)\)$/i.exec(withTokens(raw.trim()));
  if (!match) return undefined;
  const parts = splitTop(match[1], 'comma');
  let angle = 180;
  if (parts.length && /^(-?\d*\.?\d+deg|to\s)/.test(parts[0])) {
    const first = parts.shift()!;
    const sides: Record<string, number> = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270 };
    angle = first.endsWith('deg') ? parseFloat(first) : sides[first] ?? 180;
  }
  const stops = colourStops(parts);
  if (!stops) return undefined;
  const { colors, locations } = stops;
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians) / 2;
  const dy = -Math.cos(radians) / 2;
  return { colors, locations, start: { x: 0.5 - dx, y: 0.5 - dy }, end: { x: 0.5 + dx, y: 0.5 + dy } };
}

/** An elliptical radial gradient over the box: its centre and radii as fractions of the box. */
export interface RadialGradient {
  colors: string[];
  locations: number[];
  centre: { x: number; y: number };
  radius: { x: number; y: number };
}

/** A radial-gradient as an ellipse over the box. `closest-side` reaches the nearer edges from the
 * centre; any other size is taken as the farthest corner. */
export function radialGradient(raw: string): RadialGradient | undefined {
  const match = /^radial-gradient\((.*)\)$/i.exec(withTokens(raw.trim()));
  if (!match) return undefined;
  const parts = splitTop(match[1], 'comma');
  let shape = '';
  if (parts.length && /(closest|farthest|ellipse|circle|\bat\b)/.test(parts[0])) shape = parts.shift()!;
  const stops = colourStops(parts);
  if (!stops) return undefined;
  const at = /\bat\s+(-?\d*\.?\d+)%\s+(-?\d*\.?\d+)%/.exec(shape);
  const centre = { x: at ? Number(at[1]) / 100 : 0.5, y: at ? Number(at[2]) / 100 : 0.5 };
  const explicit = /^(?:ellipse\s+)?(\d*\.?\d+)%\s+(\d*\.?\d+)%/.exec(shape);
  if (explicit) {
    return { ...stops, centre, radius: { x: Number(explicit[1]) / 100, y: Number(explicit[2]) / 100 } };
  }
  const closest = shape.includes('closest-side');
  const reach = (c: number) => (closest ? Math.min(c, 1 - c) : Math.max(c, 1 - c) * Math.SQRT2);
  return { ...stops, centre, radius: { x: reach(centre.x), y: reach(centre.y) } };
}

/** The computed font size in points for a font-size row, against the parent's. */
export function fontSizeOf(raw: string | undefined, parent: number, m: Measure): number {
  if (!raw) return parent;
  const v = raw.trim();
  if (v.endsWith('%')) return (parseFloat(v) / 100) * parent;
  return points(v, { ...m, fontSize: parent, axis: 'x', scaleViewportUnits: true }) ?? parent;
}
