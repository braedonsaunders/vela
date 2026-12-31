import { drawnAs, guideClockChannel, guideClockEpoch, guideClockRows, keepGuideRows } from '@vela/core';
import { I18nManager, Image } from 'react-native';
import { fill, fillRow, holds, type RNode } from '../resolve';
import { items } from '../screen/items';
import { boxStyle, INHERITED, textStyle } from '../translate';
import { rowLinkAvailable } from '../row-link-available';
import { focusStyle } from '../focus-style';
import { inheritText, type InheritedText } from '../text-inheritance';
import type { SkinHost } from '../host';
import type { Ctx, Env } from '../vocabulary';
import { compileCollectionCard, drawingStyle } from './compile';
import type { CollectionCard, CollectionLane, DrawingCommand } from './contract';

type Repeat = Extract<RNode, { kind: 'repeat' }>;
type Box = Extract<RNode, { kind: 'box' }>;
type Compiler = Exclude<ReturnType<typeof compileCollectionCard>, { unsupported: string }>;
type BindSource = { loaded: number; context(index: number): Ctx | undefined };

export interface LanePlan {
  lane: CollectionLane;
  loaded: number;
  bind(index: number): CollectionCard | null;
  select(index: number): { context: Ctx; action: NonNullable<Box['press']>['action']; arg: string } | undefined;
  openEnd?(index: number): boolean;
  openHeading?(): void;
  itemId(index: number): string | undefined;
  indexOf?(id: string): number | undefined;
  loadNext?(): void;
  pageFailed?: boolean;
}

export interface CollectionPlan {
  key: string;
  mode: 'grid' | 'rows';
  horizontal?: boolean;
  pager?: boolean;
  lanes: LanePlan[];
  header: readonly RNode[];
  height?: number;
  insetTop?: number;
  insetBottom?: number;
  loadMoreRows?(): void;
}

const gridSources = new Set(['library.items', 'library.collections', 'collection.items', 'search.titles',
  'search.sectionResults', 'live.channels', 'live.favorites']);
const rowSources = new Set(['home.rows', 'library.rows', 'detail.related']);
const n = (value: unknown) => typeof value === 'number' ? value : 0;
const dimension = (value: unknown, parent: number, fallback = 0): number => typeof value === 'number' ? value
  : typeof value === 'string' && value.endsWith('%') ? parent * Number.parseFloat(value) / 100 : fallback;

const SIDE_PADDING = new Set(['padding', 'padding-left', 'padding-right']);

function ownStyle(node: RNode, c: Ctx, host: SkinHost, inherited: InheritedText, focus = false) {
  const layer = node.states.find(state => holds(state.when, c, host.env))?.layer;
  const overlay = layer?.focus ?? node.base.focus ?? (host.env.tv ? layer?.hover ?? node.base.hover : undefined);
  const source = focus ? { ...(layer?.style ?? node.base.style), ...overlay } : layer?.style ?? node.base.style;
  const rows = Object.fromEntries(Object.entries(source).flatMap(([key, value]) => {
    const result = fillRow(key, value, c, host.env);
    return result === undefined ? [] : [[key, result]];
  }));
  const text = inheritText(inherited, Object.fromEntries(Object.entries(rows).filter(([key]) => INHERITED.has(key))), host.viewport);
  const measure = { viewport: host.viewport, fontSize: text.fontSize, axis: 'x' as const, scaleViewportUnits: true };
  // Interface size scales what a card measures in viewport units, not the page's side gutters: headings and
  // toolbars keep those to the screen, and the cards start where they do.
  const { paddingLeft, paddingRight } = boxStyle(Object.fromEntries(Object.entries(rows).filter(([key]) => SIDE_PADDING.has(key))),
    { ...measure, scaleViewportUnits: false }).style;
  const box = boxStyle(rows, measure);
  const style = { ...box.style, ...(paddingLeft !== undefined && { paddingLeft }), ...(paddingRight !== undefined && { paddingRight }) };
  return { ...box, style, text: textStyle(text.rows, measure).style, inherited: text };
}

const fullWidth = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/g;

/** Derive a fixed outer extent from the authored flow. Native Yoga lays out the individual commands
 * at this width. Absolute artwork, badges and progress take no flow. A grid gives every card the
 * most lines its text may take; a shelf knows its cards and passes `fitted` to reserve what they need. */
export function collectionCardHeight(commands: DrawingCommand[], width: number, fontScale: number, fitted = false): number {
  const childLists: DrawingCommand[][] = Array.from({ length: commands.length + 1 }, () => []);
  const indexes = new Map<DrawingCommand, number>();
  commands.forEach((command, index) => {
    childLists[command.parent + 1]!.push(command);
    indexes.set(command, index);
  });
  const letters = (text: string, style: DrawingCommand['style']) => {
    const wide = text.match(fullWidth)?.length ?? 0;
    return (wide + (text.length - wide) * (style.textTransform === 'uppercase' ? 0.7 : 0.58)) * (n(style.fontSize) || 16)
      + text.length * n(style.letterSpacing);
  };
  // The renderer measures the text itself. Guess it on the wide side: a line too many is a gap, one too few is cut off.
  const textWidth = (command: DrawingCommand): number => {
    if (command.style.position === 'absolute') return 0;
    const own = n(command.style.width) || (command.kind === 'text' ? letters(command.text, command.style) * fontScale
      : Math.max(0, ...(childLists[indexes.get(command)! + 1] ?? []).map(textWidth)));
    return own + n(command.style.paddingLeft) + n(command.style.paddingRight);
  };
  const wrappedHeight = (style: DrawingCommand['style'], flow: DrawingCommand[], heights: number[], width: number): number => {
    if (style.flexWrap !== 'wrap') return Math.max(0, ...heights);
    let used = 0, line = 0, total = 0;
    flow.forEach((child, index) => {
      const wide = Math.min(width, textWidth(child));
      if (used && used + n(style.columnGap) + wide > width) {
        total += line + n(style.rowGap);
        used = 0; line = 0;
      }
      used += (used ? n(style.columnGap) : 0) + wide;
      line = Math.max(line, heights[index]!);
    });
    return total + line;
  };
  const height = (command: DrawingCommand, maxWidth: number): number => {
    const { style } = command;
    if (style.position === 'absolute') return 0;
    const wide = dimension(style.width, maxWidth, maxWidth);
    const padding = n(style.paddingTop) + n(style.paddingBottom);
    const horizontal = style.flexDirection === 'row' || style.flexDirection === 'row-reverse';
    const innerWidth = Math.max(0, wide - n(style.paddingLeft) - n(style.paddingRight));
    const children = childLists[indexes.get(command)! + 1] ?? [];
    const flow = children.filter(child => child.style.position !== 'absolute');
    const heights = flow.map(child => height(child, innerWidth));
    const childHeight = horizontal ? wrappedHeight(style, flow, heights, innerWidth)
      : heights.reduce((sum, value) => sum + value, 0) + Math.max(0, heights.length - 1) * n(style.rowGap);
    const line = n(style.lineHeight) || (n(style.fontSize) || 16) * 1.24;
    const lines = command.kind !== 'text' ? 0 : fitted
      ? Math.min(command.lines ?? Infinity, Math.max(1, Math.ceil(letters(command.text, style) * fontScale / Math.max(1, innerWidth))))
      : command.lines ?? 1;
    const measured = command.kind === 'text' ? line * fontScale * lines + padding : childHeight + padding;
    return Math.max(n(style.minHeight), dimension(style.height, 0, n(style.aspectRatio) ? wide / n(style.aspectRatio) : measured))
      + n(style.marginTop) + n(style.marginBottom);
  };
  return Math.ceil(Math.max(0, ...childLists[0]!.map(command => height(command, width))));
}

/** A shelf cannot substitute the artwork width for an intrinsically sized wrapper.
 * A widthless chain of single boxes stretches to its one definite in-flow child. */
export function collectionCardWidth(commands: readonly DrawingCommand[]): number | undefined {
  const children = new Map<number, number[]>();
  for (const [index, command] of commands.entries()) {
    if (command.style.position === 'absolute') continue;
    const list = children.get(command.parent) ?? [];
    list.push(index);
    children.set(command.parent, list);
  }
  const measure = (parent: number): number | undefined => {
    const list = children.get(parent);
    if (list?.length !== 1) return undefined;
    const index = list[0]!;
    const { kind, style } = commands[index]!;
    const base = typeof style.width === 'number' ? style.width : kind === 'box' && style.width === undefined
      ? measure(index) : undefined;
    if (base === undefined || n(style.marginLeft) || n(style.marginRight)) return undefined;
    return Math.max(n(style.minWidth), Math.min(n(style.maxWidth) || Infinity, base +
      (style.width === undefined ? n(style.paddingLeft) + n(style.paddingRight) : 0)));
  };
  return measure(-1);
}

function source(over: string, repeat: Repeat, ctx: Ctx, env: Env): BindSource {
  const search = over === 'search.titles' && env.search?.titles.state === 'ready' ? env.search.titles.items
    : over === 'search.sourceCards' ? ctx.searchSource?.items : undefined;
  const cards = search ?? (over === 'row.items' ? ctx.row?.items : over === 'library.items' ? env.library?.model?.items
    : over === 'collection.items' ? env.collection?.model?.items
    : over === 'library.collections' ? env.library?.extras?.collections : undefined);
  const limit = repeat.implicitLimit ? Infinity : repeat.limit;
  if (cards) return { loaded: Math.min(cards.length, limit),
    context: index => cards[index] && index < limit
      ? { ...ctx, card: cards[index], index, searchTitle: over === 'search.titles' || ctx.searchTitle }
      : undefined };
  const guide = env.live?.load === 'ready' ? env.live.guide : undefined;
  if (guide && (over === 'live.channels' || over === 'live.favorites')) {
    const all = guideClockRows(guide);
    const channels = over === 'live.favorites' ? keepGuideRows(all, 'favourites|', channel => channel.favorite) : all;
    const epoch = guideClockEpoch(guide);
    return { loaded: Math.min(channels.length, limit), context: index => channels[index] && index < limit
      ? { ...ctx, ch: guideClockChannel(channels[index], epoch), index } : undefined };
  }
  const results = over === 'search.sectionResults' ? ctx.searchSection?.results : undefined;
  if (results) return { loaded: Math.min(results.length, limit),
    context: index => results[index] && index < limit ? { ...ctx, card: results[index].card, searchResult: results[index], index } : undefined };
  const contexts = items(repeat, ctx, env);
  return { loaded: contexts.length, context: index => contexts[index] };
}

function laneFor(box: Box, repeat: Repeat, ctx: Ctx, host: SkinHost, inherited: InheritedText,
  available: number, fontScale: number, horizontal: boolean, id: string): LanePlan | undefined {
  const { env } = host;
  if (env.route === 'home' && ctx.row?.previewOnFocus && env.trailerPreviews && !env.lite) return;
  if (repeat.items || !holds(repeat.when, ctx, env) || ctx.screen) return;
  const compiler = compileCollectionCard(repeat.item);
  if ('unsupported' in compiler) return;
  const base = source(repeat.over, repeat, ctx, env);
  // A horizontal repeat can also condition a card on its own vocabulary. Preserve
  // the source index for its labels/actions while using dense native positions.
  const contexts = horizontal && repeat.when.length
    ? Array.from({ length: base.loaded }, (_, i) => base.context(i)).flatMap(value =>
        value && holds(repeat.when, value, env) ? [value] : [])
    : undefined;
  const values = contexts ? { loaded: contexts.length, context: (index: number) => contexts[index] } : base;
  const sample = values.context(0);
  if (!sample || compiler.targetCount(sample, env) !== 1) return;
  const { style, fx, inherited: parent } = ownStyle(box, ctx, host, inherited);
  const leading = I18nManager.isRTL ? n(style.paddingRight) : n(style.paddingLeft);
  const trailing = I18nManager.isRTL ? n(style.paddingLeft) : n(style.paddingRight);
  const usable = Math.max(1, available - leading - trailing);
  const gap = n(style.columnGap);
  const columns = horizontal || !fx.grid ? 1 : (fx.grid.count ?? Math.max(1, Math.floor((usable + gap) / ((fx.grid?.min || usable) + gap))));
  const cardCompiler = (context: Ctx): Compiler | undefined => {
    if (!context.card?.network || env.route !== 'home' || !host.doc.networkTile) return compiler;
    const network = compileCollectionCard(host.doc.networkTile);
    return 'unsupported' in network ? undefined : network;
  };
  const options = {
    viewport: host.viewport, inherited: parent,
    image: (src: string, server?: string) => {
      const value = host.image(src, server);
      const image = typeof value === 'number' ? Image.resolveAssetSource(value) : value;
      return image && typeof image === 'object' && image.uri
        ? { uri: image.uri, headers: 'headers' in image ? image.headers : undefined }
        : undefined;
    },
  };
  const idFor = (context: Ctx, index: number) => context.card?.id ?? context.ch?.id ?? String(index);
  const occurrences = new Map<string, number>();
  const railIds = horizontal ? Array.from({ length: values.loaded }, (_, index) => {
    const context = values.context(index);
    const id = context ? idFor(context, index) : String(index);
    const occurrence = occurrences.get(id) ?? 0;
    occurrences.set(id, occurrence + 1);
    return `${id}:${occurrence}`;
  }) : undefined;
  const identity = (context: Ctx, index: number) => railIds?.[index] ?? `${idFor(context, index)}:${index}`;
  const bind = (index: number, geometryOnly = false) => {
    const context = values.context(index);
    if (!context) return null;
    const active = cardCompiler(context);
    if (!active || active.targetCount(context, env) !== 1) return null;
    const result = active.bind(identity(context, index), context, env, geometryOnly ? { ...options, image: () => undefined } : options);
    return horizontal && result.unsupported ? null : result;
  };
  const drawing = bind(0, true);
  if (!drawing) return;
  const cardWidth = horizontal ? collectionCardWidth(drawing.rest) ?? 0 : (usable - gap * (columns - 1)) / columns;
  if (cardWidth <= 0) return;
  const track = (card: CollectionCard, width: number) => ({ width, height: Math.max(
    collectionCardHeight(card.rest, width, fontScale, horizontal),
    card.focused ? collectionCardHeight(card.focused, width, fontScale, horizontal) : 0,
  ) });
  const first = track(drawing, cardWidth);
  if (first.height <= 0) return;
  const sizes = [first];
  if (horizontal) {
    for (let index = 1; index < values.loaded; index++) {
      const card = bind(index, true);
      const width = card && collectionCardWidth(card.rest);
      if (!card || !width) return;
      const size = track(card, width);
      if (size.height <= 0) return;
      sizes.push(size);
    }
  }
  const model = repeat.over === 'library.items' ? env.library?.model : repeat.over === 'collection.items' ? env.collection?.model : undefined;
  const scope = repeat.over === 'library.items' ? 'library' : 'collection';
  const end = horizontal && box.children.find((node): node is Extract<RNode, { kind: 'widget' }> =>
    node.kind === 'widget' && node.widget === 'rowLink' && node.params.end === 'true');
  const seeAll = end && ctx.row && holds(end.when, ctx, env) &&
    rowLinkAvailable(ctx.row, host.openRow, ctx.rowVisibleCount ?? values.loaded, end.params.limit);
  const endStyle = seeAll && end ? ownStyle(end, ctx, host, parent) : null;
  const cardHeight = sizes.reduce((height, size) => Math.max(height, size.height), n(endStyle?.style.minHeight));
  if (endStyle) sizes.push({ width: n(endStyle.style.width) || n(endStyle.style.minWidth) || cardWidth,
    height: endStyle.style.alignSelf === 'stretch' ? cardHeight : n(endStyle.style.height) || n(endStyle.style.minHeight) || cardHeight });
  const tracks = horizontal && sizes.some(size => size.width !== cardWidth || size.height !== cardHeight) ? sizes : undefined;
  const align = style.alignItems === 'center' ? 'center' : style.alignItems === 'flex-end' ? 'end' : undefined;
  const endFocus = endStyle && end ? ownStyle(end, ctx, host, parent, true) : null;
  function bindEnd(): CollectionCard | null {
    if (!endStyle || !endFocus || !end || !ctx.row) return null;
    const authored = end.base.focus || end.base.hover || end.states.some(state => state.layer.focus || state.layer.hover);
    const draw = (look: NonNullable<typeof endStyle>, fallback = {}): DrawingCommand[] => [
      { kind: 'box', parent: -1, style: drawingStyle({ ...look.style, ...fallback, width: '100%', height: '100%',
        alignItems: 'center', justifyContent: 'center', paddingLeft: 20, paddingRight: 20 }) },
      { kind: 'text', parent: 0, text: 'See all ›', lines: 1, style: drawingStyle({ ...look.text, fontSize: look.inherited.fontSize }) },
    ];
    return { id: `end:${ctx.row.id}`, label: `See all ${ctx.row.name}`, rest: draw(endStyle),
      focused: draw(endFocus, authored ? {} : focusStyle(endFocus.style.transform, env.still)) };
  }
  const open = ctx.row && seeAll ? () => host.openRow?.({ ...ctx.row!, card: ctx.row!.card ?? env.library?.model?.presentation?.card }) : undefined;
  return {
    lane: { id, total: values.loaded + (seeAll ? 1 : model?.more
      ? Math.max(1, (('total' in model ? model.total : undefined) ?? values.loaded + 24) - (('startOffset' in model ? model.startOffset : 0) ?? 0) - values.loaded) : 0),
      cardWidth, cardHeight, tracks, align, columnGap: gap, rowGap: n(style.rowGap), columns, leading, trailing },
    loaded: values.loaded + (seeAll ? 1 : 0),
    bind: index => index === values.loaded && seeAll ? bindEnd() : bind(index),
    itemId: index => {
      if (index === values.loaded && seeAll) return `end:${ctx.row?.id}`;
      const context = values.context(index);
      return context ? identity(context, index) : undefined;
    },
    indexOf: railIds ? id => {
      if (seeAll && id === `end:${ctx.row?.id}`) return values.loaded;
      const index = railIds.indexOf(id);
      return index < 0 ? undefined : index;
    } : undefined,
    select: index => {
      const context = values.context(index);
      const press = context && cardCompiler(context)?.press(context, env);
      return context && press ? { context, action: press.action, arg: fill(press.arg, context, env) } : undefined;
    },
    openEnd: open ? index => {
      if (index !== values.loaded) return false;
      open();
      return true;
    } : undefined,
    openHeading: open,
    pageFailed: scope === 'library' ? env.library?.viewLoad === 'failed' : env.collection?.moreFailed,
    loadNext: model?.more && !env.library?.moreLoading && !env.collection?.moreLoading
      ? () => host.loadMore(scope, '') : undefined,
  };
}

const visible = (node: RNode, c: Ctx, env: Env) => holds(node.when, c, env);

function findRail(node: RNode, ctx: Ctx, env: Env): { box: Box; repeat: Repeat } | undefined {
  if (node.kind !== 'box' || !visible(node, ctx, env)) return;
  const repeats = node.children.filter((child): child is Repeat =>
    child.kind === 'repeat' && child.over === 'row.items' && visible(child, ctx, env));
  if (repeats.length === 1) return { box: node, repeat: repeats[0]! };
  if (repeats.length > 1) return;
  for (const child of node.children) {
    const result = findRail(child, ctx, env);
    if (result) return result;
  }
}

/** A rail only draws its repeat and end card. A rewritten empty sentinel paints nothing;
 * other authored siblings need the original renderer to stay visible and interactive. */
function supportedRailChildren(box: Box, repeat: Repeat, ctx: Ctx, env: Env): boolean {
  return box.children.every(child => child === repeat || !visible(child, ctx, env) ||
    child.kind === 'widget' && child.widget === 'rowLink' && child.params.end === 'true' ||
    child.kind === 'box' && !child.press && !child.children.length && !Object.keys(child.base.style).length && !child.states.length);
}

function pagingControl(node: RNode): boolean {
  if (node.kind === 'widget') return node.widget === 'sentinel';
  if (node.kind !== 'box') return false;
  if (node.press?.action === 'libraryMore') return true;
  return node.children.some(pagingControl) && !node.children.some(child => child.kind === 'repeat' ||
    child.kind === 'box' && child.children.some(grandchild => grandchild.kind === 'repeat'));
}

type Split = { candidate: Repeat; box: Box; header: RNode[]; frames: Box[]; spacers: Box[] };
function split(node: Box, c: Ctx, env: Env): Split | undefined {
  const spacers: Box[] = [];
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i]!;
    if (!(child.kind === 'repeat' && rowSources.has(child.over)) && !visible(child, c, env)) continue;
    if (child.kind === 'repeat' && (gridSources.has(child.over) || rowSources.has(child.over))) {
      const header = node.children.slice(0, i).filter(node => visible(node, c, env));
      return { candidate: child, box: node, header, frames: [node], spacers };
    }
    if (child.kind === 'box' && !child.press) {
      const nested = split(child, c, env);
      if (nested) {
        const before = node.children.slice(0, i).filter(node => visible(node, c, env));
        return { ...nested, frames: [node, ...nested.frames], spacers: [...nested.spacers, ...spacers],
          header: nested.header.length ? [...before, { ...child, children: nested.header }] : before };
      }
    }
    if (child.kind === 'repeat' && items(child, c, env).length === 0) continue;
    if (pagingControl(child)) {
      if (child.kind === 'box') spacers.push(child);
      continue;
    }
    if (child.kind === 'box' && !child.press && child.children.length === 0 &&
      Object.keys(child.base.style).every(key => key === 'height' || key === 'padding-bottom')) {
      spacers.push(child);
      continue;
    }
    // Content below the collection with its own controls stays in the original scroller.
    return;
  }
}

function heading(node: RNode, ctx: Ctx, env: Env): RNode | undefined {
  if (!visible(node, ctx, env)) return;
  if (node.kind === 'widget' && node.widget === 'rowLink' && !node.params.end || node.kind === 'text' && node.role === 'heading') return node;
  if (node.kind === 'box') {
    for (const child of node.children) {
      const found = heading(child, ctx, env);
      if (found) return found;
    }
  }
}

export function planCollection(node: Box, ctx: Ctx, host: SkinHost, inherited: InheritedText, width: number,
  fontScale: number, route: boolean, horizontal: boolean, allowRows: boolean): CollectionPlan | undefined {
  if (!host.nativeCollections || ctx.screen || width <= 0 || (!route && !horizontal)) return;
  const { env } = host;
  // Home's hero, opening offset and row frames belong to the skin's existing route scroll.
  // The native header slot cannot reproduce that layout or retain the hero through warmup.
  if (env.route === 'home' && !horizontal) return;
  if (horizontal) {
    const rail = findRail(node, ctx, env);
    if (!rail || rail.box !== node || !ctx.row) return;
    if (!supportedRailChildren(node, rail.repeat, ctx, env)) return;
    const lane = laneFor(node, rail.repeat, ctx, host, inherited, width, fontScale, true, drawnAs(ctx.row));
    if (!lane) return;
    const style = ownStyle(node, ctx, host, inherited).style;
    return { key: lane.lane.id, mode: 'rows', lanes: [lane], horizontal: true, pager: !!node.pager, header: [],
      height: lane.lane.cardHeight + n(style.paddingTop) + n(style.paddingBottom), insetTop: n(style.paddingTop),
      insetBottom: n(style.paddingBottom) };
  }
  if (!['home', 'library', 'search', 'collection', 'live', 'title'].includes(env.route)) return;
  const found = split(node, ctx, env);
  if (!found) return;
  const frames = found.frames.slice(1).map(frame => ownStyle(frame, ctx, host, inherited).style);
  const insetTop = frames.reduce((sum, style) => sum + n(style.paddingTop), 0);
  const insetBottom = [...frames, ...found.spacers.map(frame => ownStyle(frame, ctx, host, inherited).style)]
    .reduce((sum, style) => sum + n(style.paddingBottom) + n(style.height), 0);
  if (rowSources.has(found.candidate.over)) {
    if (!allowRows) return;
    const rowItems = items(found.candidate, ctx, env, host.doc.document.traits?.progressFirst)
      .filter(context => visible(found.candidate, context, env));
    if (!rowItems.length || rowItems.some(item => item.row?.surface)) return;
    const lanes: LanePlan[] = [];
    for (const context of rowItems) {
      if (!context.row) return;
      const rail = findRail(found.candidate.item, context, env);
      if (!rail || rail.box.pager || !supportedRailChildren(rail.box, rail.repeat, context, env)) return;
      const rowStyle = ownStyle(found.candidate.item, context, host, inherited);
      const plan = laneFor(rail.box, rail.repeat, context, host, rowStyle.inherited, width, fontScale, true, context.key ?? drawnAs(context.row));
      if (!plan) return;
      const title = heading(found.candidate.item, context, env);
      const railStyle = ownStyle(rail.box, context, host, inherited).style;
      const titleStyle = title && ownStyle(title, context, host, rowStyle.inherited);
      const text = title?.kind === 'text' ? fill(title.text, context, env) : context.row.name;
      plan.lane.heading = titleStyle ? { text, style: drawingStyle({ ...titleStyle.text, fontSize: titleStyle.inherited.fontSize }),
        height: Math.max(plan.openHeading ? 48 : 0, titleStyle.inherited.fontSize * fontScale * 1.3)
          + n(railStyle.paddingTop) + n(rowStyle.style.rowGap), pressable: !!plan.openHeading } : undefined;
      plan.lane.rowGap = n(railStyle.paddingBottom) + n(rowStyle.style.paddingBottom);
      lanes.push(plan);
    }
    return { key: `${env.entry}:${found.candidate.over}`, mode: 'rows', lanes, header: found.header, insetTop, insetBottom,
      loadMoreRows: env.route === 'home' && env.home?.nextCursor ? () => host.loadMore('home', '') : undefined };
  }
  const ancestors = frames.slice(0, -1);
  const left = ancestors.reduce((sum, style) => sum + n(style.paddingLeft), 0);
  const right = ancestors.reduce((sum, style) => sum + n(style.paddingRight), 0);
  const lane = laneFor(found.box, found.candidate, ctx, host, inherited, width - left - right, fontScale, false, found.candidate.over);
  if (!lane) return;
  lane.lane.leading = (lane.lane.leading ?? 0) + (I18nManager.isRTL ? right : left);
  lane.lane.trailing = (lane.lane.trailing ?? 0) + (I18nManager.isRTL ? left : right);
  const m = env.library?.model;
  const key = JSON.stringify([env.entry, found.candidate.over, env.query, m?.id, m?.sort, m?.direction, m?.query,
    m?.kindFilter, m?.genreFilter, m?.facetFilters, m?.playedFilter, m?.favoriteFilter, m?.yearFilter, m?.startOffset]);
  return { key, mode: 'grid', lanes: [lane], header: found.header, insetTop, insetBottom };
}
