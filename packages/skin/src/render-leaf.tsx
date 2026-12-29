import { ShellPageOnly, shellPageFill } from './shell-page';
// Draw text, images, icons, slots and widgets with inherited document styles.
import type { ArtworkAvailability } from './artwork-failure';
import { PosterRadius } from './home-poster';
import { paintBackground } from './background-paint';
import { controlHeight } from './control-height';
import { FittedTitle } from './fitted-title';
import { LargeProfileMenuText } from './profile-menu/text-layout';
import { compactHeroText } from './title-text';
import { heroResumeDetail } from './restart-action';
import { ScreenActive } from './screen-active';
import { EpisodeNavigation } from './episode-navigation';
import { inheritText as inheritFrom } from './text-inheritance';
import { PageHeaderBottom, pageViewport, usePageTopForRows } from './page-header';
import { Image } from 'expo-image';
import { BackdropImage } from './widgets/common/backdrop-image';
import { use, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { profileSearchImage } from './widgets/search/paint';
import { WidgetInteractionContext, useHost } from './host';
import { SYMBOLS, viewBoxAspect } from './icons';
import { focusStyle } from './focus-style';
import { InsetFocusRing } from './focus-ring';
import { supportsOutsetFocusShadow } from './tv-focus';
import { useRouteFocusContext } from './route-focus';
import { selectViewport } from './host-source';
import { WIDGETS } from './widgets';
import { ExpandableSummary } from './summary';
import { viewerAvatarFor } from './viewer-avatar';
import { ViewerAvatar } from './widgets/common/viewer-avatar';
import { animation } from './motion';
import { needsAnimatedFrame } from './animated-frame';
import { CompactHeroCopy, FullWidthSection } from './render-shared';
import { fill, holds, type RNode } from './resolve';
import { textStyle, type Css } from './translate';
import { VOCABULARY, type Ctx } from './vocabulary';
import { artworkPresentation } from './artwork-fit';
import { screenImageSrc } from './screen/scope';
import { pointerPolicy } from './pointer-policy';
import { liteRender } from './device-tier';
import { rowLinkAvailable } from './row-link-available';
import { Direction, GroupReporter, IDLE, Inherited, InstantContent, Measuring, PaintBoundary, PointerInheritance, PressLabelContent, ShellHeader, SurfaceSlots, a11yProps, boxTranslation, filled, focusLook, frameFor, readsActivity, rowsFor, shrinkFor, split, stableRadiusFor, textTranslation, translatedBox, type Interaction, type RenderNode, useChangeMotion, useGroupLook, web } from './render-shared';

const AText = Animated.Text;

function useLeafStyle(node: RNode, ctx: Ctx, ui: Interaction = IDLE) {
  const host = useHost();
  const { env } = host;
  const parentText = useContext(Inherited);
  const group = useGroupLook(node);
  const rows = rowsFor(node, ctx, env, ui, group, false);
  const { own, inherited } = split(rows);
  const text = selectViewport(host, 'inherited', v => inheritFrom(parentText, inherited, v));
  const parentDirection = useContext(Direction);
  const pageBottom = usePageTopForRows(own, host);
  const translate = boxTranslation(own, text.fontSize, stableRadiusFor(node));
  const { style, fx } = selectViewport(host, 'box-style', pageBottom === undefined ? translate : v => translate(pageViewport(v, pageBottom)));
  const instant = useContext(InstantContent);
  const motion = node.motion ? animation(node.motion, host.doc.keyframes, env.still, ctx.index, node.stagger, instant, readsActivity(node) ? use(ScreenActive) : true) : undefined;
  const change = useChangeMotion(node, env.still);
  const pointer = pointerPolicy(style.pointerEvents, useContext(PointerInheritance));
  return { own, text, style: { ...shrinkFor(style, own, parentDirection), ...motion, ...change,
    ...(!web && pointer.content === 'none' ? { pointerEvents: 'none' } : {}) } as Record<string, unknown>, fx };
}

export function TextNode({ node, ctx }: { node: Extract<RNode, { kind: 'text' }>; ctx: Ctx }) {
  const host = useHost();
  const { env } = host;
  const { own, text, style, fx } = useLeafStyle(node, ctx);
  const parentDirection = useContext(Direction);
  const labelContent = useContext(PressLabelContent);
  const resumeDetail = labelContent === 'resume' && heroResumeDetail(node);
  const versionsLabel = labelContent === 'versions';
  const menuLabel = useContext(LargeProfileMenuText) && !node.avatar;
  // Section headings and a picker's uppercase label have the same role in the layout.
  const menuHeading = menuLabel && (node.role === 'heading' || node.base.style['text-transform'] === 'uppercase');
  const multilineLabel = resumeDetail || versionsLabel || labelContent === 'title-action' || menuLabel;
  const actionLabel = (labelContent === 'action' || labelContent === 'resume') && !node.role && !node.titleText && !resumeDetail;
  const compactHero = useContext(CompactHeroCopy) && !!ctx.hero;
  const compactText = compactHero ? compactHeroText(node.text) : undefined;
  const heroControl = compactHero && (actionLabel || resumeDetail || compactText?.badge);
  const drawn = selectViewport(host, 'text-style', textTranslation({
    ...text.rows, ...pick(own, ['text-overflow', 'line-clamp']),
    ...(actionLabel ? { 'line-clamp': '1', 'text-overflow': 'ellipsis' } : {}),
    ...(multilineLabel ? { 'white-space': 'normal', 'line-clamp': '0', 'text-overflow': 'clip', 'line-height': 'normal' } : {}),
    ...(compactText?.lines ? { 'line-clamp': String(compactText.lines) } : {}),
  }, text.fontSize));
  const Frame = frameFor(node);
  const Line = web || needsAnimatedFrame(node) ? AText : Text;
  if (fx.hidden) return null;
  const value = fill(node.text, ctx, env);
  const presentation = labelContent && !node.role ? { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const, ...(web ? { 'aria-hidden': true } : {}) } : {};
  const lines = { maxFontSizeMultiplier: heroControl ? Math.min(text.maxFontSizeMultiplier ?? 2, 2) : text.maxFontSizeMultiplier,
    numberOfLines: drawn.numberOfLines, ellipsizeMode: drawn.ellipsize ? ('tail' as const) : undefined };
  if (node.summary && (env.route === 'title' || env.route === 'person')) {
    return <ExpandableSummary key={env.entry} value={value} lines={drawn.numberOfLines ?? 3}
      style={style as ViewStyle} textStyle={drawn.style} />;
  }

  // Natively a text view does not paint a gradient or a shadow (Android's never does): a text that
  // paints its box (an initial in a gradient disc) draws as that box with the text centred inside.
  // A viewer badge with a picture draws the same way, the picture clipped to the badge over its initial.
  const avatar = viewerAvatarFor(node.avatar, own, node.avatar ? env.viewerAvatar : undefined);
  const paintedBox = avatar || (!web && (style.backgroundImage || style.boxShadow));
  // Renderer 20: inline runs, each a nested text with its own rows over the line's.
  const spans = node.spans?.filter(span => holds(span.when, ctx, env)).map((span, i) => {
    const rows = filled(span.style, ctx, env, false);
    return <Text key={i} style={selectViewport(host, `span:${i}`, textTranslation({ ...text.rows, ...rows }, text.fontSize)).style}>{fill(span.text, ctx, env)}</Text>;
  });
  const a11y = a11yProps(node, ctx, env);
  const placed = paintedBox ? (
    <Frame style={(avatar ? { ...style, overflow: 'hidden' } : style) as ViewStyle} {...a11y} {...presentation}>
      {paintBackground(style.backgroundImage, style as ViewStyle)}
      <Text style={[drawn.style, centredLine(own, text.rows)]} {...lines}>{value}</Text>
      {avatar ? <ViewerAvatar src={avatar} /> : null}
    </Frame>
  ) : (
    <Line style={[drawn.style, style as TextStyle, centredBox(own, text.rows, style), tightLine(drawn.style, style, text.fontSize),
      (actionLabel || multilineLabel) && { flexShrink: 1, minWidth: 0 }, versionsLabel && { maxWidth: '100%' }]} {...lines} {...a11y} {...presentation}>
      {value}{spans}
    </Line>
  );
  const fittedKind = menuHeading ? 'menuHeading' : ctx.networkWordmark && node.titleText === 'card' ? 'wordmark' : node.titleText;
  if (!fittedKind || avatar || actionLabel || (multilineLabel && !menuHeading) || spans?.length) return placed;
  return <FittedTitle kind={fittedKind} value={value} type={{ ...drawn.style, fontSize: text.fontSize }} frame={placed} fontRevision={host.fontRevision}
    maxLines={node.testId === 'detail-heading' ? drawn.numberOfLines : undefined}
    height={ctx.hero && env.route === 'home' && env.small ? Math.max(60, host.viewport.height * 0.2) : undefined}
    wrap={content => <Frame style={[style as ViewStyle, parentDirection === 'column'
      ? { alignSelf: 'stretch', minWidth: 0, flexShrink: 1 } : { flexGrow: 1, flexShrink: 1, minWidth: 0 }]}>
      {paintedBox ? paintBackground(style.backgroundImage, style as ViewStyle) : null}
      <View>{content}</View>
    </Frame>}
    render={({ style: fitted, ...props }, visible) => <Line {...a11y} {...presentation} {...props}
      accessibilityLabel={a11y.accessibilityLabel ?? props.accessibilityLabel} style={[drawn.style, centredLine(own, text.rows), fitted]}>{visible}</Line>} />;
}

/** A text drawn as a centring flex box (a badge, an initial in a circle) centres its line. */
function centredLine(own: Css, inherited: Css): TextStyle {
  return own['justify-content'] === 'center' && !inherited['text-align'] ? { textAlign: 'center' } : {};
}

/** As centredLine, and the line's height is the box's, so the text sits in the middle. */
function centredBox(own: Css, inherited: Css, style: Record<string, unknown>): TextStyle {
  const centred: TextStyle = { ...centredLine(own, inherited) };
  if (own['align-items'] === 'center' && typeof style.height === 'number' && !inherited['line-height']) {
    const top = Number(style.borderTopWidth ?? style.borderWidth) || 0;
    const bottom = Number(style.borderBottomWidth ?? style.borderWidth) || 0;
    return { ...centred, lineHeight: style.height - top - bottom };
  }
  return centred;
}

/**
 * CSS lets a line box shorter than its glyphs (a ranked shelf's numeral at 0.74, a display title
 * at 0.98) spill them evenly above and below. Natively the glyphs sit in the short line and lose their tops, and
 * the text rides high. Such a text gets a line its glyphs fit, and gives the difference back as
 * equal negative margins, so it takes the room CSS gives it and draws where CSS draws it.
 */
function tightLine(drawn: TextStyle, box: Record<string, unknown>, fontSize: number): TextStyle {
  const line = drawn.lineHeight;
  if (web || !line || line >= fontSize * 1.1) return {};
  const room = fontSize * 1.2;
  const give = (room - line) / 2;
  const margin = (side: 'Top' | 'Bottom') => Number(box[`margin${side}`] ?? box.marginVertical ?? box.margin ?? 0) || 0;
  return { lineHeight: room, marginTop: margin('Top') - give, marginBottom: margin('Bottom') - give };
}

function pick(rows: Css, keys: string[]): Css {
  return Object.fromEntries(keys.filter(k => rows[k] !== undefined).map(k => [k, rows[k]]));
}

export function ImageNode({ node, ctx, artwork: availability, renderNode: SkinNode }: { node: Extract<RNode, { kind: 'image' }>; ctx: Ctx; artwork?: ArtworkAvailability; renderNode: RenderNode }) {
  const host = useHost();
  const { style, fx } = useLeafStyle(node, ctx);
  const Frame = frameFor(node);
  const labelContent = useContext(PressLabelContent);
  const src = fx.hidden ? '' : fill(node.src, ctx, host.env);
  const path = ctx.screen ? screenImageSrc(src) : src;
  const { image: resolveImage } = host;
  const artwork = ctx.searchResult?.card;
  const searchServerId = !ctx.screen && artwork && [artwork.poster, artwork.backdrop, artwork.logo, artwork.thumbnail].includes(src)
    ? ctx.searchSection?.id : undefined;
  const source = useMemo(() => src ? resolveImage(path, searchServerId) : undefined, [resolveImage, path, src, searchServerId]);
  const uri = typeof source === 'object' ? source.uri : undefined;
  const request = useMemo(() => ({ src, searchServerId, uri }), [src, searchServerId, uri]);
  const currentRequest = useRef<typeof request | undefined>(undefined);
  useLayoutEffect(() => {
    currentRequest.current = request;
    return () => { currentRequest.current = undefined; };
  }, [request]);
  const [loadState, setLoadState] = useState<{ request: typeof request; ok: boolean }>();
  if (fx.hidden) return null;
  const fail = (failedUri?: string) => {
    if (currentRequest.current !== request || (failedUri && request.uri && failedUri !== request.uri)) return;
    if (node.imageBinding && availability?.owns(node.imageBinding)) availability.fail(node.imageBinding, src);
    else setLoadState(previous => previous?.request === request && !previous.ok ? previous : { request, ok: false });
  };
  // Keep the skin's image frame when swapping in text or alternative artwork. Screen fallbacks
  // own their geometry, and absolute screen fallbacks can also show during loading.
  const state = loadState?.request === request ? loadState.ok : undefined;
  const failed = !source || state === false;
  if (ctx.screen && node.fallback && failed) return <SkinNode node={node.fallback} ctx={ctx} />;
  const replacement = !ctx.screen && failed ? node.fallback : undefined;
  const replacementContext = replacement && ctx.card?.network && src === ctx.card.logo
    ? { ...ctx, networkWordmark: true } : ctx;
  const fallback = ctx.screen && node.fallback && state === undefined && node.fallback.base.style.position === 'absolute' ? <SkinNode node={node.fallback} ctx={ctx} /> : null;
  const alt = node.alt ? fill(node.alt, ctx, host.env) : '';
  const hidden = labelContent || !alt;
  const probe = ctx.searchTitle && ctx.index === 0 && ctx.card && src === ctx.card.poster
    ? profileSearchImage(src) : undefined;
  const fit = node.artworkFitBinding && !ctx.screen ? VOCABULARY[node.artworkFitBinding]?.(ctx, host.env) : '';
  const contain = fit === 'contain';
  const defaultFit = fx.contentFit ?? (node.artworkFitBinding && !ctx.screen ? 'cover' : 'fill');
  const { frame, inset, contentFit } = artworkPresentation(contain || fit === 'cover' ? fit : undefined, defaultFit);
  const Tile = host.tileArtwork?.View;
  if (!failed && Tile && host.env.route === 'home' && ctx.row && ctx.card && hidden && !node.fallback
    && !fx.imageBlur && (src === ctx.card.poster || src === ctx.card.backdrop)
    && (contentFit === 'cover' || contentFit === 'contain')
    && typeof source === 'object' && source.uri && /^https?:\/\//i.test(source.uri) && !source.headers) {
    const cornerRadius = use(PosterRadius);
    const onLoadError = ({ nativeEvent }: { nativeEvent: { uri: string } }) => fail(nativeEvent.uri);
    if (contentFit === 'cover') {
      return <Tile onLoadError={onLoadError} cornerRadius={cornerRadius} style={style as ViewStyle} uri={source.uri} contain={false}
        pointerEvents="none" importantForAccessibility="no-hide-descendants" />;
    }
    return <Frame style={style as ViewStyle} pointerEvents="none" importantForAccessibility="no-hide-descendants">
      <Tile onLoadError={onLoadError} cornerRadius={cornerRadius} style={frame} uri={source.uri} contain={contentFit === 'contain'} />
    </Frame>;
  }
  const Picture = node.detailBackdrop && !contain ? BackdropImage : Image;
  // Windowed posters can leave and reenter the tree during a scroll. Use the
  // browser's decoded image cache without remounting a crossfade for each tile.
  const browserPoster = web && !host.env.small && !host.env.landscapePhone
    && !failed && !probe && !fx.imageBlur && !node.detailBackdrop && !ctx.screen && ctx.card
    && (host.env.route === 'home' || host.env.route === 'library' || host.env.route === 'search')
    && (src === ctx.card.poster || src === ctx.card.backdrop)
    && typeof source === 'object' && !source.headers ? source.uri : undefined;
  // The box carries the node's style and motion; the image fills it.
  const image = (
    <Frame style={style as ViewStyle} pointerEvents="none" accessible={!replacement && !hidden} accessibilityLabel={replacement || hidden ? undefined : alt} accessibilityRole={!replacement && !hidden ? 'image' : undefined}
      accessibilityElementsHidden={hidden && !replacement || undefined} importantForAccessibility={hidden && !replacement ? 'no-hide-descendants' : undefined}
      {...(web && hidden && !replacement ? { 'aria-hidden': true } : {})}>
      {replacement ? <SkinNode node={replacement} ctx={replacementContext} /> : browserPoster ? (
        <img src={browserPoster} alt={hidden ? '' : alt} aria-hidden={Boolean(hidden) || undefined} draggable={false} decoding="async"
          onError={() => fail(browserPoster)}
          style={{ ...frame, width: inset ? `calc(100% - ${inset * 2}px)` : '100%',
            height: inset ? `calc(100% - ${inset * 2}px)` : '100%', objectFit: contentFit }} />
      ) : !failed ? (
        <Picture
          key={Picture === BackdropImage ? src : undefined}
          source={source}
          style={frame}
          contentFit={contentFit}
          tintColor={ctx.card?.networkLogoIsWordmark && src === ctx.card.logo
            ? VOCABULARY['card.networkInk']?.(ctx, host.env) : undefined}
          blurRadius={contain ? undefined : fx.imageBlur}
          transition={node.fade && !liteRender() ? 420 : 0}
          accessible={!hidden}
          accessibilityLabel={hidden ? '' : alt}
          onLoadStart={probe?.onLoadStart}
          onProgress={probe?.onProgress}
          onDisplay={probe?.onDisplay}
          onLoad={probe || fallback ? event => {
            probe?.onLoad(event);
            if (fallback && currentRequest.current === request) {
              setLoadState(previous => previous?.request === request ? previous : { request, ok: true });
            }
          } : undefined}
          onError={event => {
            // Expo Image's web adapter includes the failing URL. Native errors may only have a message.
            const prefix = 'Failed to load image from url: ';
            const failedUri = event.error?.startsWith(prefix) ? event.error.slice(prefix.length) : undefined;
            fail(failedUri);
          }}
        />
      ) : null}
    </Frame>
  );
  return fallback ? <>{image}{fallback}</> : image;
}

export function Icon({ node, ctx }: { node: Extract<RNode, { kind: 'icon' }>; ctx: Ctx }) {
  const { style, text, fx } = useLeafStyle(node, ctx);
  const Frame = frameFor(node);
  if (fx.hidden) return null;
  const symbol = node.symbol ? SYMBOLS[node.symbol] : undefined;
  const layers = !node.paths ? symbol?.layers : undefined;
  const paths = node.paths ?? symbol?.paths ?? [];
  const viewBox = node.viewBox ?? symbol?.viewBox ?? '0 0 24 24';
  const color = textStyle(text.rows, { viewport: { width: 0, height: 0, insets: { top: 0, right: 0, bottom: 0, left: 0 } }, fontSize: text.fontSize, axis: 'x' }).style.color as string | undefined ?? '#fff';
  const size = text.fontSize;
  const viewStyle = style as ViewStyle;
  const height = typeof viewStyle.height === 'number' ? viewStyle.height : size;
  const width = typeof viewStyle.width === 'number' ? viewStyle.width : Math.round(height * viewBoxAspect(viewBox) * 100) / 100;
  return (
    <Frame style={[{ width, height }, viewStyle]} pointerEvents="none" accessible={false}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants" {...(web ? { 'aria-hidden': true } : {})}>
      <Svg width="100%" height="100%" viewBox={viewBox}>
        {layers
          ? layers.map((layer, i) => (
            <Path
              key={i}
              d={layer.d}
              fill={layer.fill ?? (layer.stroke ? 'none' : color)}
              stroke={layer.stroke}
              strokeWidth={layer.stroke ? (layer.strokeWidth ?? 1.5) : undefined}
              strokeLinecap={layer.stroke ? 'round' : undefined}
              strokeLinejoin={layer.stroke ? 'round' : undefined}
              fillRule={layer.fillRule ?? 'nonzero'}
              opacity={layer.opacity}
            />
          ))
          : paths.map((d, i) => symbol?.stroke && !node.paths
            ? <Path key={i} d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            : <Path key={i} d={d} fill={color} fillRule={node.fillRule ?? 'nonzero'} />)}
      </Svg>
    </Frame>
  );
}

export function Slot({ node, ctx }: { node: Extract<RNode, { kind: 'slot' }>; ctx: Ctx }) {
  const host = useHost();
  const { style, text, fx } = useLeafStyle(node, ctx);
  const header = node.slot === 'children' ? use(ShellHeader) : null;
  const fullWidth = useContext(FullWidthSection);
  const sides = fullWidth ? host.viewport.sides : undefined;
  const pageOnly = !!use(ShellPageOnly);
  const active = header ? use(ScreenActive) : true;
  const inner = node.inner ? translatedBox(split(filled(node.inner, ctx, host.env, false)).own, host.viewport, text.fontSize).style : undefined;
  const Frame = frameFor(node);
  const surfaceSlots = useContext(SurfaceSlots);
  if (fx.hidden && !pageOnly) return null;
  if (node.slot === 'mediaTitleActions') return <>{host.mediaTitleActions}</>;
  // Older immutable skin documents may still declare the former Home search slot.
  if (node.slot === 'searchField') return null;
  if (node.slot !== 'children') {
    // A plugin slot draws the surfaces filling it (the app's view), or nothing.
    const Surfaces = surfaceSlots?.slot;
    if (!Surfaces) return null;
    const context = Object.fromEntries(Object.entries(node.context ?? {}).map(([name, value]) => [name, fill(value, ctx, host.env)]));
    return (
      <Inherited.Provider value={text}>
        <Frame style={style as ViewStyle}><View style={inner as ViewStyle}><Surfaces slot={node.slot.slice('plugin:'.length)} context={context} limit={node.limit} /></View></Frame>
      </Inherited.Provider>
    );
  }
  const box = <View style={pageOnly ? shellPageFill : inner as ViewStyle}>
    <ShellPageOnly.Provider value={null}>{host.children}</ShellPageOnly.Provider>
  </View>;
  const overlap = !pageOnly && header?.hero ? header.flowHeight : 0;
  const coveredTop = !pageOnly && header && !active ? Math.max(overlap, header.overlayBottom) : 0;
  const slotTop = [style.top, style.paddingTop ?? style.paddingVertical ?? style.padding,
    inner?.paddingTop ?? inner?.paddingVertical ?? inner?.padding].reduce<number>(
    (total, value) => total + (typeof value === 'number' ? value : 0), 0);
  const openPageTop = use(PageHeaderBottom);
  const pageTop = header?.height
    ? Math.max(0, Math.max(header.overlayBottom, overlap) - slotTop)
    : null;
  return (
    <Inherited.Provider value={text}>
      {/* Extend Home under an in-flow bar while keeping adjacent rails and the bar itself in place. */}
      <Frame style={[pageOnly ? shellPageFill : style as ViewStyle, overlap > 0 ? { marginTop: -overlap } : undefined,
        sides && { marginLeft: -sides.left, marginRight: -sides.right }]}>
        {header || fullWidth ? <PageHeaderBottom.Provider value={pageOnly ? 0 : header ? pageTop : openPageTop}>
          <PaintBoundary top={coveredTop} clip={!!header || pageOnly}>{box}</PaintBoundary>
        </PageHeaderBottom.Provider> : box}
      </Frame>
    </Inherited.Provider>
  );
}

/** Widgets whose press target draws no focus itself: their box shows it. */
const RINGED_WIDGETS = new Set(['select']);

/** A widget draws inside its node's box. The widget reports its own hover and focus
 * (useWidgetInteraction), and the box shows the node's hover and focus looks for them. */
export function Widget({ node, ctx }: { node: Extract<RNode, { kind: 'widget' }>; ctx: Ctx }) {
  const [ui, setUi] = useState<Interaction>({ hover: false, focus: false, active: false });
  const reportGroup = useContext(GroupReporter);
  const routeFocus = useRouteFocusContext();
  const episodeNav = useContext(EpisodeNavigation);
  const interaction = useMemo(() => ({
    report(kind: 'hover' | 'focus', on: boolean) {
      setUi(u => (u[kind] === on ? u : { ...u, [kind]: on }));
      reportGroup?.(kind, on);
      // A widget taking focus (a text field) settles the route's first focus.
      if (kind === 'focus' && on) routeFocus?.focused();
    },
  }), [reportGroup, routeFocus]);
  const { style, text, fx } = useLeafStyle(node, ctx, ui);
  const host = useHost();
  const { still } = host.env;
  const measuring = useContext(Measuring);
  const Part = WIDGETS[node.widget];
  const Frame = frameFor(node);
  if (fx.hidden || !Part) return null;
  // An observer measures its parent without inserting a box into the card's layout.
  if (node.widget === 'observe') return measuring ? null : <Part params={node.params} ctx={ctx} />;
  // A row's end card with nothing to open draws nothing, not an empty styled frame.
  if (node.widget === 'rowLink' && node.params?.end === 'true' && !rowLinkAvailable(ctx.row, host.openRow, ctx.rowVisibleCount, node.params.limit)) return null;
  // A focused drop-down always shows it: in its document's focus look, else the shared ring (as a
  // press box without a look of its own), since the widget draws no focus of its own.
  const showFocus = ui.focus && RINGED_WIDGETS.has(node.widget);
  const insetRing = showFocus && !supportsOutsetFocusShadow();
  const ring = showFocus && !insetRing && !focusLook(node) ? focusStyle(style.transform, still) : undefined;
  const selectHeight = node.widget === 'select' && typeof style.height === 'number'
    ? { ...controlHeight(Math.max(style.height, Number(style.minHeight) || 0)), height: undefined } : undefined;
  const titleActionsSize = node.widget === 'titleActions' ? { flexShrink: 0, maxWidth: '100%' } : undefined;
  return (
    <Inherited.Provider value={text}>
      <WidgetInteractionContext.Provider value={interaction}>
        {/* React Native Web draws a style's box-none only from the prop: inline CSS has no box-none. */}
        <Frame style={{ ...style, ...selectHeight, ...titleActionsSize, ...ring } as ViewStyle} pointerEvents={style.pointerEvents === 'box-none' ? 'box-none' : undefined}><Part params={node.params} ctx={ctx} />{insetRing && <InsetFocusRing corners={style as ViewStyle} />}</Frame>
      </WidgetInteractionContext.Provider>
    </Inherited.Provider>
  );
}

const styles = StyleSheet.create({
});
