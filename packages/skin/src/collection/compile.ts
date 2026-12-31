import { artworkPresentation } from '../artwork-fit';
import type { Viewport } from '../css';
import { focusStyle } from '../focus-style';
import { SYMBOLS } from '../icons';
import { faceRevision } from '../fonts';
import { flattenShelfPaint } from '../lite-shelf';
import { fill, fillRow, holds, type CssT, type RNode, type RPress } from '../resolve';
import { inheritText, ROOT_TEXT, type InheritedText } from '../text-inheritance';
import { boxStyle, INHERITED, textStyle, type Css } from '../translate';
import { collection, VOCABULARY, type Ctx, type Env } from '../vocabulary';
import type { CollectionCard, DrawingCommand, DrawingStyle } from './contract';

type Source = { uri: string; headers?: Record<string, string> };
type Options = {
  viewport: Viewport;
  inherited?: InheritedText;
  image: (src: string, server?: string) => Source | undefined;
};
type Bind = (out: DrawingCommand[], parent: number, text: InheritedText, focused: boolean,
  group: boolean, c: Ctx, env: Env, options: Options, reject: (feature: string) => void) => void;

const omit = new Set(['animation', 'transition', 'transitionProperty', 'transitionDuration',
  'transitionTimingFunction', 'transitionDelay', 'pointerEvents']);

export function drawingStyle(style: object): DrawingStyle {
  const output: Record<string, DrawingStyle[string]> = {};
  for (const [key, value] of Object.entries(style)) {
    if (!omit.has(key) && (typeof value === 'number' || typeof value === 'string' || Array.isArray(value) ||
      key === 'textShadowOffset' && typeof value === 'object' && value !== null)) output[key] = value;
  }
  return output;
}
const cacheLimit = 64;

function styleBinder(source: CssT | undefined) {
  const entries = Object.entries(source ?? {});
  if (entries.every(([, value]) => typeof value === 'string')) {
    const styles = Object.fromEntries(entries) as Css;
    return () => styles;
  }
  return (c: Ctx, env: Env) => {
    const styles: Css = {};
    for (const [row, value] of entries) {
      const bound = fillRow(row, value, c, env);
      if (bound !== undefined) styles[row] = bound;
    }
    return styles;
  };
}

const styleRows = new Set(`align-content align-items align-self aspect-ratio
  backdrop-filter background-color background-image border border-bottom-color border-bottom-width
  border-color border-left-color border-left-width border-radius border-right-color border-right-width
  border-style border-top-color border-top-width border-width bottom box-shadow box-sizing
  color corner-shape cursor display filter flex flex-basis flex-direction flex-grow flex-shrink flex-wrap
  font-family font-size font-style font-variant-numeric font-weight gap height inset justify-content left
  letter-spacing line-clamp line-height margin margin-bottom margin-left margin-right margin-top
  mask-image max-height max-width min-height min-width object-fit opacity order outline outline-offset
  outline-style overflow overflow-x overflow-y padding padding-bottom padding-left padding-right
  padding-top pointer-events position right rotate row-gap column-gap scale text-align text-overflow
  text-shadow text-transform top transition translate white-space width z-index`.split(/\s+/).filter(Boolean));

function unsupportedStyle(layer: RNode['base']): string | undefined {
  for (const styles of [layer.style, layer.focus, layer.groupFocus, layer.hover, layer.groupHover]) {
    for (const [row, value] of Object.entries(styles ?? {})) {
      if (!styleRows.has(row)) return row;
      if (row === 'background-image' && typeof value === 'string' && /url\(/.test(value)) return row;
      if (row === 'position' && value === 'sticky' || row === 'display' && typeof value === 'string' &&
        !['none', 'flex'].includes(value) || row.startsWith('overflow') && (value === 'auto' || value === 'scroll')) return row;
    }
  }
}

function layerBinder(layer: RNode['base']) {
  return { style: styleBinder(layer.style), focus: styleBinder(layer.focus), hover: styleBinder(layer.hover),
    groupFocus: styleBinder(layer.groupFocus) };
}

export type CardCompilation =
  | { unsupported: string }
  | { bind(id: string, c: Ctx, env: Env, options: Options): CollectionCard & { unsupported?: string };
      press(c: Ctx, env: Env): RPress | undefined;
      targetCount(c: Ctx, env: Env): number };

const templates = new WeakMap<RNode, CardCompilation>();

/** Walk the resolved template once. Visibility, state and holes are evaluated for each loaded card.
 * A second bounded cache per node retains translated paint and geometry at the current viewport. */
export function compileCollectionCard(root: RNode): CardCompilation {
  const existing = templates.get(root);
  if (existing) return existing;
  let unsupported: string | undefined;
  const targets: { node: Extract<RNode, { kind: 'box' }>; when: RNode['when'] }[] = [];
  const compile = (node: RNode, ancestors: RNode['when'] = []): Bind => {
    const when = [...ancestors, ...node.when];
    if (node.kind === 'widget' && (node.widget === 'observe' || node.widget === 'cardPreviewTitle' || node.widget === 'cardPreview')) return () => {};
    if (node.kind === 'repeat' && node.over === 'card.contextParts') {
      const item = compile(node.item, when);
      return (out, parent, text, focused, group, c, env, options, reject) => {
        if (!holds(node.when, c, env)) return;
        for (const context of collection(node.over, c, env, node.limit)) item(out, parent, text, focused, group, context, env, options, reject);
      };
    }
    if (node.kind !== 'box' && node.kind !== 'image' && node.kind !== 'text' && node.kind !== 'icon') {
      unsupported ??= node.kind === 'widget' ? `widget ${node.widget}` : node.kind === 'repeat' ? `repeat ${node.over}` : node.kind;
      return () => {};
    }
    if (node.kind === 'text' && (node.summary || node.spans?.length)) unsupported ??= 'rich text';
    if (node.kind === 'box' && (node.pager || node.fit || node.profileMenu || node.escape)) unsupported ??= 'interactive box';
    if (node.kind === 'box' && node.press) targets.push({ node, when });
    const symbol = node.kind === 'icon' && node.symbol ? SYMBOLS[node.symbol] : undefined;
    if (symbol?.layers && node.kind === 'icon' && !node.paths) unsupported ??= 'multicolour icon';
    const invalid = [node.base, ...node.states.map(state => state.layer)].map(unsupportedStyle).find(Boolean);
    if (invalid) unsupported ??= `style ${invalid}`;
    const authoredFocus = [node.base, ...node.states.map(state => state.layer)]
      .some(layer => layer.focus || layer.hover || layer.style.outline === 'auto');
    const base = layerBinder(node.base);
    const states = node.states.map(state => ({ when: state.when, source: state.layer, layer: layerBinder(state.layer) }));
    const children = node.kind === 'box' ? node.children.slice().sort((a, b) => a.order - b.order).map(child => compile(child, when)) : [];
    const fallback = node.kind === 'image' && node.fallback ? compile(node.fallback) : undefined;
    let viewport: Viewport | undefined, faces = -1;
    const styles = new Map<string, { style: DrawingStyle; text: InheritedText; hidden?: boolean; fit?: string; lines?: number; effect?: string; blur?: number }>();
    return (out, parent, inherited, focused, group, c, env, options, reject) => {
      if (!holds(node.when, c, env)) return;
      const state = states.find(s => holds(s.when, c, env));
      const ownFocus = focused && node.kind === 'box' && !!node.press;
      const look = state?.source.focus ? state.layer.focus : node.base.focus ? base.focus :
        env.tv ? (state?.source.hover ? state.layer.hover : base.hover) : undefined;
      const interaction = {
        ...(group ? (state?.source.groupFocus ? state.layer.groupFocus : base.groupFocus)(c, env) : {}),
        ...(ownFocus ? look?.(c, env) : {}),
      };
      if (env.still) {
        delete interaction.scale;
        delete interaction.translate;
        delete interaction.rotate;
      }
      const rows = { ...(state?.layer.style ?? base.style)(c, env), ...interaction };
      const autoOutline = rows.outline === 'auto';
      if (autoOutline) delete rows.outline;
      if (c.row && env.route === 'home' && env.lite) flattenShelfPaint(rows, node.kind === 'box' && !!node.cardFrame);
      if (viewport !== options.viewport || faces !== faceRevision()) {
        viewport = options.viewport;
        faces = faceRevision();
        styles.clear();
      }
      const parentDirection = out[parent]?.style.flexDirection;
      const rowParent = parentDirection === 'row' || parentDirection === 'row-reverse';
      const defaultRing = ownFocus && node.kind === 'box' && !node.group && (autoOutline || !authoredFocus);
      const key = JSON.stringify([inherited, rows, rowParent, defaultRing, env.tv, env.still]);
      let paint = styles.get(key);
      if (!paint) {
        const inheritedRows = Object.fromEntries(Object.entries(rows).filter(([row]) => INHERITED.has(row)));
        const text = inheritText(inherited, inheritedRows, viewport);
        const measure = { viewport, fontSize: text.fontSize, axis: 'x' as const, scaleViewportUnits: true };
        const { style, fx } = boxStyle(rows, measure);
        const lettering = node.kind === 'box' || node.kind === 'image' ? undefined : textStyle({ ...text.rows,
          // Not inherited, so they are the node's own rows, as for a rendered text.
          ...Object.fromEntries(Object.entries(rows).filter(([row]) => row === 'line-clamp' || row === 'text-overflow')) }, measure);
        const output = { ...style, ...lettering?.style, ...(defaultRing ? focusStyle(style.transform, env.still) : {}) };
        const fillMask = node.kind === 'box' && !node.children.length && fx.maskedFill;
        if (fillMask) {
          delete output.backgroundColor;
          output.backgroundImage = fillMask;
        }
        const effect = fx.backdropBlur ? 'backdrop blur' : !fillMask && (fx.mask || fx.radialMask) &&
          (!env.tv || node.kind === 'image') ? 'card mask' : undefined;
        if (lettering) output.fontSize = text.fontSize;
        // Match the skin renderer's column rule. Fixed tracks can leave less room for a long
        // caption, but that must not shrink a poster or move its artwork relative to its peers.
        if (!rowParent && rows['flex-shrink'] === undefined && rows.flex === undefined) output.flexShrink = 0;
        paint = { style: drawingStyle(output),
          text, hidden: fx.hidden, fit: fx.contentFit, lines: lettering?.numberOfLines, effect, blur: fx.imageBlur };
        if (styles.size >= cacheLimit) styles.clear();
        styles.set(key, paint);
      }
      if (paint.hidden) return;
      if (paint.effect) reject(paint.effect);
      const style = paint.style;
      const index = out.length;
      switch (node.kind) {
        case 'box':
          out.push({ parent, style, kind: 'box' });
          for (const child of children) child(out, index, paint.text, focused, node.group ? ownFocus : group, c, env, options, reject);
          break;
        case 'image': {
          const src = fill(node.src, c, env);
          const artwork = c.searchResult?.card;
          const server = artwork && [artwork.poster, artwork.backdrop, artwork.logo, artwork.thumbnail].includes(src) ? c.searchSection?.id : undefined;
          const source = src ? options.image(src, server) : undefined;
          const fit = node.artworkFitBinding && !c.screen ? VOCABULARY[node.artworkFitBinding]?.(c, env) : undefined;
          const { contentFit, inset } = artworkPresentation(fit === 'contain' || fit === 'cover' ? fit : undefined,
            (paint.fit as Parameters<typeof artworkPresentation>[1]) ?? (node.artworkFitBinding ? 'cover' : 'fill'));
          const alternative: DrawingCommand[] = [];
          if (paint.blur && contentFit !== 'contain' && src) reject('image blur');
          if (c.card?.networkLogoIsWordmark && src && src === c.card.logo) reject('tinted network wordmark');
          fallback?.(alternative, -1, paint.text, focused, group, c, env, options, reject);
          out.push({ parent, style, kind: 'image', uri: source?.uri ?? '', headers: source?.headers,
            fit: contentFit, inset: inset || undefined, fallback: alternative.length ? alternative : undefined });
          break;
        }
        case 'text': out.push({ parent, style, kind: 'text', text: fill(node.text, c, env), lines: paint.lines }); break;
        case 'icon': out.push({ parent, style, kind: 'icon', paths: node.paths ?? symbol?.paths ?? [],
          viewBox: node.viewBox ?? symbol?.viewBox, stroke: !node.paths && symbol?.stroke, fillRule: node.fillRule }); break;
      }
    };
  };
  const draw = compile(root);
  if (!targets.length) unsupported ??= 'no press target';
  const active = (c: Ctx, env: Env) => targets.filter(({ node, when }) =>
    holds(when, c, env) && !(node.disabled?.length && holds(node.disabled, c, env)));
  const target = (c: Ctx, env: Env) => {
    const visible = active(c, env);
    return visible.length === 1 ? visible[0]?.node : undefined;
  };
  const result: CardCompilation = unsupported ? { unsupported } : {
    bind(id, c, env, options) {
      const rest: DrawingCommand[] = [], focused: DrawingCommand[] = [];
      let unsupported: string | undefined;
      const reject = (feature: string) => { unsupported ??= feature; };
      draw(rest, -1, options.inherited ?? ROOT_TEXT, false, false, c, env, options, reject);
      draw(focused, -1, options.inherited ?? ROOT_TEXT, true, false, c, env, options, reject);
      const control = target(c, env);
      return { id, label: fill(control?.label, c, env) || c.card?.name || id,
        testId: fill(control?.testId, c, env) || undefined, unsupported, rest,
        focused: JSON.stringify(rest) === JSON.stringify(focused) ? undefined : focused };
    },
    targetCount: (c, env) => active(c, env).length,
    press(c, env) {
      return target(c, env)?.press;
    },
  };
  templates.set(root, result);
  return result;
}
