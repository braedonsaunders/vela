// The `sections` layout block (`docs/plugin-screens.md` §6): vertical page scroll of sections.
// - Isolates each section child inside an error boundary (`SectionBoundary`) so one bad section
//   never takes down the page.
// - Mounts the leading section on the initial frame and streams the remaining
//   sections one per animation frame (`useStreamedCount`).
// - Wraps each section in a staggered entrance motion (`SectionRise`: opacity + 18px translateY, delay
//   `min(index, 3) * 70ms`, skipped when `still` is true).
// - Calls `requestNeeds` when a section with `needs: string[]` is about to mount.
// - Gives standalone pages a hidden level-1 heading on the web.
// - Wraps sections with focusable children on hosts with system focus in a `FocusBand` for per-section focus
//   memory.
import { Component, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, ScrollView, Text, TVFocusGuideView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle } from 'react-native';
import { MiniPlayerInset } from '../widgets/media/mini-player-inset';
import { RevealContext, revealer } from '../tv-reveal';
import { canScrollSelectedPage, useNavigationTop } from '../navigation-top';
import { ScreenRetry } from '../screen/retry';
import { failedSections, hasChoiceControls, heldSourceConditions, sectionContent, sectionKeepsRows, sectionVisibility } from '../screen/transition';
import { pageScrollMemory } from '../screen/scroll-memory';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { ScreenActive } from '../screen-active';
import { InheritedContext, useHost } from '../host';
import { guidedTvFocus, isTvFocus, type TvFocusGuideRef } from '../tv-focus';
import { useFocusedDirectionKeys } from '../tv-keys';
import { fill, holds, screenNodeReads, type Template } from '../resolve';
import { inheritText } from '../text-inheritance';
import type { Ctx, Env } from '../vocabulary';
import { PageFocusGroup } from '../escape';
import { FocusBand, hasFocusableChild } from './focus';
import { initialStreamedCount, nextStreamedCount, parsePoints, sectionResumeOffset } from './layout-math';
import { SectionChoice, sectionChoicePlacement, sectionChoiceRelease, sectionChoiceScrollAnchor, type SectionChoiceBounds } from './section-choice';
import { sectionsContentPadding, sectionsPagePadding } from './sections-padding';
import { boxStyle } from '../translate';
import { PageContentWidth, useBlockLook, type BlockLook } from './look';
import { useScreenBlockRuntime, type BlockRNodeCommon, type SectionsBlockNode } from './types';

type SectionNode = SectionsBlockNode['children'][number];
interface RetrySlot {
  sources: readonly string[];
  guide: { current: TvFocusGuideRef | null };
  landed?: SectionNode;
}

const HIDDEN_H1: TextStyle = {
  position: 'absolute',
  width: 1,
  height: 1,
  opacity: 0,
  overflow: 'hidden',
};

export class SectionBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.warn(`[skin/sections] section "${this.props.name}" failed to render`, error);
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function useStreamedCount(count: number, active: boolean, page: string) {
  const [mounted, setMounted] = useState(() => initialStreamedCount(count));
  // Only the opening is staged. Afterwards a section that comes, goes or waits for its source
  // must not push the last ones out of the page and build them again.
  const [openedPage, setOpenedPage] = useState<string>();
  const leading = initialStreamedCount(count);
  const shown = openedPage === page ? count : Math.min(count, openedPage === undefined ? Math.max(mounted, leading) : leading);
  const advance = useCallback(() => {
    // Scroll and the next frame can both ask for this section. Advance only from the count
    // they observed, so a queued transition cannot add another section to an urgent commit.
    setMounted(previous => previous <= shown ? nextStreamedCount(shown, count) : previous);
  }, [count, shown]);
  useEffect(() => {
    if (openedPage === page) return;
    if (openedPage !== undefined) { setOpenedPage(undefined); setMounted(leading); return; }
    if (count > 0 && shown >= count) { setOpenedPage(page); return; }
    if (mounted > count) setMounted(count);
    if (!active || shown >= count) return;
    let next = 0;
    const frame = requestAnimationFrame(() => {
      const expand = () => startTransition(advance);
      if (shown === leading) next = requestAnimationFrame(expand);
      else expand();
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(next); };
  }, [count, leading, mounted, shown, active, advance, openedPage, page]);
  return { shown, advance };
}

function SectionRise({ still, index, children, onLayout, dimmed, height }: { still: boolean; index: number; children: ReactNode; dimmed: boolean; height?: number; onLayout: () => void }) {
  const t = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    if (still) { t.value = 1; return; }
    if (t.value === 1) return;
    t.value = withDelay(
      Math.min(index, 8) * 70,
      withTiming(1, { duration: 620, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
    );
    return () => cancelAnimation(t);
  }, [still, index, t]);
  const animated = useAnimatedStyle(() => ({
    opacity: t.value * (dimmed ? 0.55 : 1),
    transform: [{ translateY: (1 - t.value) * 18 }],
  }));
  return <Animated.View collapsable={false} onLayout={onLayout} style={[animated, { height }]}>{children}</Animated.View>;
}

function SectionsPlaceholder({ look }: { look: BlockLook }) {
  const { px } = look;
  const cardWidth = look.small ? Math.min(px(272), look.width * 0.74) : px(look.tv ? 300 : 286);
  return (
    <View accessibilityRole="progressbar" accessibilityState={{ busy: true }} style={{ paddingHorizontal: look.gutter, gap: px(14) }}>
      <View
        style={{
          width: px(180),
          height: px(20),
          borderRadius: px(6),
          backgroundColor: look.chipFill,
        }}
      />
      <View style={{ flexDirection: 'row', gap: px(14), overflow: 'hidden' }}>
        {[0, 1, 2, 3, 4].map(i => (
          <View
            key={i}
            style={{
              width: cardWidth,
              height: px(128),
              borderRadius: Math.min(px(look.ui.radiusCard), px(18)),
              backgroundColor: look.chipFill,
            }}
          />
        ))}
      </View>
    </View>
  );
}

const SectionFrame = memo(function SectionFrame({ child, id, index, loading, retaining, minHeight, ctx, look, renderNode, directional, guided, measured, reflowed, captureChoice, retry, guide }: {
  child: SectionNode; id: string; index: number; loading: boolean; retaining: boolean; minHeight?: number; ctx: Ctx;
  look: BlockLook; renderNode: NonNullable<ReturnType<typeof useScreenBlockRuntime>>['renderNode'];
  directional: boolean; guided: boolean; measured(child: SectionNode, height: number): void; reflowed(): void;
  captureChoice(child: SectionNode, bounds: SectionChoiceBounds): void; retry: ReactNode; guide?: RetrySlot['guide'];
}) {
  const [height, setHeight] = useState<number>();
  if (loading && height !== minHeight) setHeight(minHeight);
  const contentView = useRef<ComponentRef<typeof View>>(null);
  const record = useCallback((next: number) => {
    measured(child, next);
    setHeight(undefined);
  }, [child, measured]);
  useLayoutEffect(() => {
    if (loading || height === undefined) return;
    // A replacement of the same height does not emit another layout event.
    let current = true;
    contentView.current?.measure((_x, _y, _width, next) => { if (current) record(next); });
    return () => { current = false; };
  }, [loading, height, record]);
  const onContentLayout = useCallback((event: LayoutChangeEvent) => {
    if (!loading && height === undefined) measured(child, event.nativeEvent.layout.height);
  }, [loading, height, child, measured]);
  const keepControls = hasChoiceControls(child);
  const choose = useCallback((bounds: SectionChoiceBounds) => captureChoice(child, bounds), [captureChoice, child]);
  const [content, placeholder] = sectionContent<ReactNode>(
    renderNode(child, ctx),
    loading && !retaining ? <SectionsPlaceholder look={look} /> : null, loading && !retaining, keepControls,
  );
  const rendered = <>{content}{placeholder}{retry}</>;
  // Guided focus is already remembered inside tabs and shelves. Empty outer guides steal it.
  const band = guide || (directional && retry) ? <>
    <TVFocusGuideView autoFocus ref={guide}>{content}{placeholder}</TVFocusGuideView>{retry}
  </> : directional && !guided && (keepControls || (!loading || retaining) && hasFocusableChild(child))
    ? <FocusBand>{rendered}</FocusBand> : rendered;
  const body = directional ? <PageFocusGroup kind="section">{band}</PageFocusGroup> : band;
  return <SectionBoundary name={id}>
    <SectionRise still={look.still || !!guide} index={index} onLayout={reflowed} dimmed={retaining} height={loading ? minHeight : height}>
      <View ref={contentView} collapsable={false} style={{ flexShrink: 0 }} onLayout={onContentLayout}>
        <SectionChoice.Provider value={choose}>{body}</SectionChoice.Provider>
      </View>
    </SectionRise>
  </SectionBoundary>;
});

function collectNodeNeeds(node: unknown, shown?: (node: unknown) => boolean): string[] {
  if (!node || typeof node !== 'object') return [];
  if (shown && !shown(node)) return [];
  const n = node as BlockRNodeCommon & { children?: unknown[]; item?: unknown };
  const out = new Set<string>();
  if (Array.isArray(n.needs)) {
    for (const s of n.needs) if (typeof s === 'string' && s) out.add(s);
  }
  if (Array.isArray(n.children)) {
    for (const child of n.children) {
      for (const s of collectNodeNeeds(child, shown)) out.add(s);
    }
  }
  return [...out];
}

function sectionWhenHolds(node: unknown, ctx: Ctx, env: Env): boolean {
  if (!node || typeof node !== 'object') return false;
  const when = (node as { when?: Parameters<typeof holds>[0] }).when;
  if (!when || !when.length) return true;
  return holds(when, ctx, env);
}

export function SectionsBlock({ node, ctx }: { node: SectionsBlockNode; ctx: Ctx }) {
  const host = useHost();
  const look = useBlockLook();
  const runtime = useScreenBlockRuntime();
  const loadingNode = runtime?.loadingNode;
  const loading = ctx.screen?.page.load === 'loading' && runtime?.loadingRoot === node ? loadingNode : undefined;
  const parentText = useContext(InheritedContext);
  const inheritedContentWidth = useContext(PageContentWidth);
  const { px } = look;

  const isPage = runtime?.presentation === 'page';
  const guidedTV = guidedTvFocus();
  const directional = isTvFocus();
  // A page inside an experience's shell (renderer 20) lays out its own column: the shell keeps it
  // clear of its bars, so no inset, no end space and no gap of the section's own.
  const embedded = !!runtime?.scrollKey;
  const miniPlayerInset = useContext(MiniPlayerInset);
  const defaultGap = embedded ? 0 : px(isPage ? 22 : 30);
  const gap = parsePoints(node.gap, px, defaultGap);
  // An embedded page's own padding rows (from the style in force) pad its scroll content, so the end
  // space counts in the scroll, as the music pages' contentContainerStyle did.
  const content = embedded ? sectionsContentPadding(node, ctx, host.env, px) : {};
  // Android scrolls upward to expose the focused control at the viewport's top edge.
  // Place that edge below the shell bar so focus stays visible on the way back up.
  const viewportTop = guidedTV && !embedded && !isPage ? look.barTop : 0;
  const bottomPad = embedded ? content.bottom ?? 0 : px(isPage ? 48 : 64) + (isPage ? 0 : gap);
  // The surrounding route has already applied the horizontal safe area.
  // Pre-27 plugin pages keep their own insets on child sections.
  const measure = { viewport: host.viewport, fontSize: parentText.fontSize, axis: 'x' as const };
  const rootPadding = !embedded && node.pageGutter
    ? boxStyle(sectionsPagePadding(node, ctx, host.env), measure).style
    : undefined;
  const left = rootPadding?.paddingLeft ?? look.gutter;
  const right = rootPadding?.paddingRight ?? look.gutter;
  const sidePads = embedded ? { paddingLeft: content.left ?? 0, paddingRight: content.right ?? 0 }
    : rootPadding ? { paddingLeft: left, paddingRight: right } : {};
  const paddingPoints = (value: unknown) => typeof value === 'number' ? Math.max(0, value)
    : typeof value === 'string' && value.endsWith('%') ? Math.max(0, look.width * parseFloat(value) / 100) : undefined;
  const contentWidth = rootPadding ? Math.max(0, look.width - (paddingPoints(left) ?? 0) - (paddingPoints(right) ?? 0))
    : inheritedContentWidth;
  const headerClearance = isPage ? 0 : look.barTop;
  const topPad = embedded ? content.top ?? 0 : headerClearance + (rootPadding
    ? paddingPoints(rootPadding.paddingTop) ?? px(22)
    : isPage ? 0 : px(look.tv ? 8 : 12));

  const inheritedRows: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.base.style ?? {})) {
    if (k === 'font-family' || k === 'color' || k === 'font-size' || k === 'line-height' || k === 'font-weight') {
      inheritedRows[k] = fill(v, ctx, host.env);
    }
  }
  const text = inheritText(parentText, inheritedRows, host.viewport);

  const held = useMemo(() => heldSourceConditions(ctx), [ctx]);
  const env = host.env;
  const failed = useMemo(() => failedSections(node.children, ctx, env, directional), [node.children, ctx, env, directional]);
  const page = ctx.screen?.page;
  const previous = useRef<{ key?: string; slots: Map<SectionNode, RetrySlot> }>(undefined);
  const [, refreshRetries] = useState(0);
  const slots = new Map(previous.current?.key === page?.key ? previous.current?.slots : undefined);
  for (const [child, sources] of failed) {
    const slot = slots.get(child);
    if (!slot || slot.landed) slots.set(child, { sources, guide: slot?.guide ?? { current: null } });
    else if (sources.some(source => !slot.sources.includes(source))) slots.set(child, { ...slot, sources: [...new Set([...slot.sources, ...sources])] });
  }
  useLayoutEffect(() => { previous.current = { key: page?.key, slots }; }, [page?.key, slots]);
  const wanted = (slot: RetrySlot) => slot.sources.some(source => page?.errors[source] || page?.pending[source]);
  const sections = useMemo(() => node.children.map((child, index) => ({
    child, index, visibility: sectionVisibility(child, ctx, env, held),
  })), [node.children, ctx, env, held]);
  const shownSections = slots.size ? sections.filter(section => section.visibility !== 'hidden').map(section => section.child) : [];
  // A failed empty branch can give way to a sibling that reads the same source.
  const landing = (child: SectionNode, slot: RetrySlot) => slot.landed ?? (wanted(slot) || shownSections.includes(child)
    ? child : shownSections.find(sibling => slot.sources.some(source => screenNodeReads.get(sibling)?.has(source))) ?? child);
  const landings = directional ? [...slots].map(([child, slot]) => [landing(child, slot), slot.guide] as const) : [];
  const visibleChildren = loading ? [] : sections.flatMap(({ child, index, visibility }) => {
    const slot = slots.get(child);
    return visibility === 'hidden' && (!slot || slot.landed) ? [] : [{ child, index, loading: visibility === 'held' }];
  });
  const retrySources = runtime?.retrySources;
  const active = useContext(ScreenActive);
  const { shown: mountedCount, advance } = useStreamedCount(visibleChildren.length, active, runtime?.scrollKey ?? runtime?.restoreScrollKey ?? '');
  const preloads = useMemo(() => embedded ? [] : node.children.flatMap(child => collectNodeNeeds(child)), [embedded, node]);

  // Standalone pages prefetch all lazy sources once. Experience pages ask only for shown
  // branches of the mounted and upcoming sections (music Home leaves spoken shelves alone).
  useEffect(() => {
    if (!loading && active && preloads.length) runtime?.requestNeeds?.(preloads);
  }, [runtime, loading, active, preloads]);
  useEffect(() => {
    if (!embedded || !runtime?.requestNeeds || loading || !active) return;
    const shown = (n: unknown) => sectionWhenHolds(n, ctx, env);
    const needed = new Set(visibleChildren.slice(0, mountedCount + 1).flatMap(({ child }) => collectNodeNeeds(child, shown)));
    if (needed.size > 0) runtime.requestNeeds([...needed]);
  }, [runtime, loading, active, visibleChildren, mountedCount, embedded, ctx, env]);
  // A page in an experience's shell keeps its scroll by its key and is put back where it was once its
  // content is tall enough (a drag first leaves it where the viewer takes it).
  const scrollKey = runtime?.scrollKey ?? runtime?.restoreScrollKey;
  const resume = useRef(0);
  useLayoutEffect(() => { resume.current = scrollKey ? pageScrollMemory.resume(scrollKey) : 0; }, [scrollKey]);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  useNavigationTop(canScrollSelectedPage() && active, () => {
    resume.current = 0;
    if (scrollKey) pageScrollMemory.keep(scrollKey, 0);
    scroller.current?.scrollTo({ y: 0, animated: false });
  });
  const [holdOpeningExtent, setHoldOpeningExtent] = useState(false);
  const viewportHeight = useRef(look.height - viewportTop);
  const contentHeight = useRef(0);
  const scrollOffset = useRef(0);
  const reveal = useMemo(() => guidedTV && !viewportTop ? revealer(scroller, scrollOffset, look.height) : null,
    [guidedTV, look.height, viewportTop]);
  const anchor = useRef<{ bounds: SectionChoiceBounds; chipViewportY?: number }>(undefined);
  const anchorFrame = useRef(0);
  const [anchorSection, setAnchorSection] = useState<SectionNode>();
  const clearAnchor = () => {
    anchor.current = undefined;
    setAnchorSection(undefined);
  };
  const [choiceExtent, setChoiceExtent] = useState(0);
  const [choiceLead, setChoiceLead] = useState(0);
  const laidOutLead = useRef(0);
  const releasedTo = useRef<number>(undefined);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  useLayoutEffect(() => {
    laidOutLead.current = choiceLead;
    const y = releasedTo.current;
    releasedTo.current = undefined;
    if (y === undefined || choiceLead) return;
    scroller.current?.scrollTo({ y, animated: false });
    scrollOffset.current = y;
  }, [choiceLead]);
  const releaseLead = (y: number) => {
    // The chip's own placement stays at zero while there is a lead, so an offset past it is the viewer's.
    const released = sectionChoiceRelease(choiceLead, y, choiceExtent);
    if (!released) return;
    clearAnchor();
    releasedTo.current = released.offset;
    setChoiceLead(0);
    setChoiceExtent(released.minimumContentHeight);
  };
  const reflowed = useCallback(() => {
    const choice = anchor.current;
    if (choice?.chipViewportY === undefined) return;
    cancelAnimationFrame(anchorFrame.current);
    anchorFrame.current = requestAnimationFrame(() => {
      const view = scroller.current;
      const content = view?.getInnerViewRef();
      if (!view || !content || anchor.current !== choice) return;
      choice.bounds.measureLayout(content, (_x, y) => {
        if (anchor.current !== choice || choice.chipViewportY === undefined) return;
        const target = sectionChoicePlacement(y - laidOutLead.current, choice.chipViewportY, viewportHeight.current);
        setChoiceLead(Math.round(target.leadingSpace));
        setChoiceExtent(target.minimumContentHeight);
        if (contentHeight.current >= target.minimumContentHeight && Math.abs(scrollOffset.current - target.offset) > 0.5) {
          view.scrollTo({ y: target.offset, animated: false });
          scrollOffset.current = target.offset;
        }
      });
    });
  }, []);
  const captureChoice = useCallback((child: SectionNode, bounds: SectionChoiceBounds) => {
    const content = scroller.current?.getInnerViewRef();
    if (!content) return;
    const choice: NonNullable<typeof anchor.current> = { bounds };
    anchor.current = choice;
    setAnchorSection(child);
    resume.current = 0;
    const offset = scrollOffset.current;
    setChoiceExtent(contentHeight.current);
    bounds.measureLayout(content, (_x, y) => {
      if (anchor.current !== choice) return;
      choice.chipViewportY = y - offset;
      reflowed();
    });
  }, [reflowed]);
  useLayoutEffect(reflowed, [page, reflowed]);
  useLayoutEffect(() => { setChoiceExtent(0); setChoiceLead(0); }, [scrollKey]);
  useLayoutEffect(() => {
    setAnchorSection(undefined);
    return () => {
      anchor.current = undefined;
      cancelAnimationFrame(anchorFrame.current);
    };
  }, [scrollKey, active]);
  const keep = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (active && scrollKey && resume.current === 0) pageScrollMemory.keep(scrollKey, event.nativeEvent.contentOffset.y);
  };

  // Keep the pending tail in the scroll extent. It has no focus targets or pointer handlers.
  const title = embedded ? undefined : runtime?.pageTitle;
  const shown = visibleChildren.slice(0, mountedCount);
  const tail = visibleChildren.slice(mountedCount);
  const staging = tail.length > 0;
  useFocusedDirectionKeys(active && directional && (staging || !!page), event => {
    if (event.eventKeyAction === 1) return;
    if (event.eventType && ['up', 'down', 'left', 'right'].includes(event.eventType)) clearAnchor();
    if (staging && event.eventType === 'down') advance();
  });
  const endPad = bottomPad + (runtime?.scrollKey?.startsWith('listen:') ? miniPlayerInset : 0);
  const heights = useMemo(() => new Map<SectionsBlockNode['children'][number], number>(), [node, look.width, look.height, px]);
  const measured = useCallback((child: SectionsBlockNode['children'][number], height: number) => {
    if (height > 0) heights.set(child, height);
  }, [heights]);
  const restore = (height: number, hasTail: boolean) => {
    if (resume.current <= 0 || loading || !active) return;
    const y = sectionResumeOffset(resume.current, height, viewportHeight.current, hasTail);
    if (y === undefined) return;
    scroller.current?.scrollTo({ y, animated: false });
    scrollOffset.current = y;
    resume.current = 0;
  };
  const reserve = tail.reduce((height, { child }) => {
    const authored = child.base.style.height ?? child.base.style['min-height'];
    return height + (heights.get(child) ?? parsePoints(typeof authored === 'string' ? authored : undefined, px, px(260))) + gap;
  }, 0);
  const openingHeight = look.height + px(180);
  const tailTop = useRef<number>(0);
  if (!runtime) return null;
  const testID = node.testId ? fill(node.testId as Template, ctx, host.env).trim() || undefined : undefined;

  const scroll = (
    <ScrollView
      testID={testID}
      style={{ flex: 1, marginTop: viewportTop }}
      contentContainerStyle={{
        paddingTop: loading ? headerClearance - viewportTop : topPad - viewportTop + choiceLead,
        paddingBottom: loading ? 0 : endPad,
        ...(loading ? {} : sidePads),
        minHeight: loading || holdOpeningExtent ? openingHeight : choiceExtent || undefined,
        gap,
      }}
      // Native anchoring adjusts the offset in the mount that replaces the shelves.
      // A measurement on the next JS frame is only needed to correct a clamped edge.
      maintainVisibleContentPosition={sectionChoiceScrollAnchor(shown, anchorSection)}
      showsVerticalScrollIndicator={!Platform.isTV}
      ref={scroller}
      onLayout={event => { viewportHeight.current = event.nativeEvent.layout.height; }}
      onScrollEndDrag={scrollKey || choiceLead ? event => {
        keep(event);
        if (!event.nativeEvent.velocity?.y) releaseLead(event.nativeEvent.contentOffset.y);
      } : undefined}
      onMomentumScrollEnd={scrollKey || choiceLead ? event => {
        keep(event);
        releaseLead(event.nativeEvent.contentOffset.y);
      } : undefined}
      scrollEventThrottle={staging || choiceLead ? 16 : 64}
      onScroll={staging || scrollKey || page ? event => {
        const { contentOffset, layoutMeasurement } = event.nativeEvent;
        scrollOffset.current = contentOffset.y;
        if (!anchor.current && choiceExtent && contentOffset.y <= 0) setChoiceExtent(0);
        if (staging && tailTop.current > 0) {
          const edge = tailTop.current - gap;
          if (contentOffset.y + layoutMeasurement.height * 2 >= edge) advance();
          // A fling can outrun the next commit. Keep one real section in reach instead of
          // letting the entire viewport land on the unmounted tail.
          if (contentOffset.y >= edge && edge > 0) {
            scroller.current?.scrollTo({ y: Math.max(0, edge - layoutMeasurement.height / 2), animated: false });
            return;
          }
        }
        if (!loading) keep(event);
        // A wheel or a remote ends a scroll without an event of its own.
        if (choiceLead && (Platform.OS === 'web' || Platform.isTV)) {
          clearTimeout(settle.current);
          settle.current = setTimeout(() => releaseLead(scrollOffset.current), 200);
        }
      } : undefined}
      onScrollBeginDrag={() => {
        resume.current = 0;
        clearAnchor();
        if (loading) setHoldOpeningExtent(true);
      }}
      onContentSizeChange={(_width, height) => {
        contentHeight.current = height;
        reflowed();
        if (!loading && holdOpeningExtent && height > openingHeight) setHoldOpeningExtent(false);
        if (!staging) restore(height, false);
      }}
    >
      {loading ? runtime.renderNode(loading, ctx) : null}
      {!loading && Platform.OS === 'web' && title ? (
        <Text accessibilityRole="header" {...{ 'aria-level': 1 }} style={HIDDEN_H1}>
          {title}
        </Text>
      ) : null}
      {shown.map(({ child, index, loading }, idx) => {
        const rawId = child.id ?? child.testId;
        // A bound label cannot identify a section that stays mounted while its data changes.
        const id = typeof rawId === 'string' && rawId.trim() || `section-${index}`;
        const retaining = loading && sectionKeepsRows(child, held);
        const slot = slots.get(child);
        const guide = landings.find(([target]) => target === child)?.[1];
        const retry = retrySources && slot && !slot.landed ? <ScreenRetry host={host} align="flex-start" inset={{ side: rootPadding ? 0 : look.gutter, top: px(12) }} visible={wanted(slot)} target={() => slot.guide.current}
            working={slot.sources.some(source => !!page?.pending[source])} retry={() => retrySources(slot.sources.filter(source => !!page?.errors[source]))}
            onGone={() => { slot.landed = landing(child, slot); refreshRetries(value => value + 1); }} /> : null;
        const frame = <SectionFrame key={id} id={id} child={child} index={Math.min(idx, 3)} loading={loading}
          retaining={retaining} minHeight={loading ? heights.get(child) : undefined}
          ctx={retaining ? held ?? ctx : ctx} look={look} renderNode={runtime.renderNode}
          directional={directional} guided={guidedTV} measured={measured} reflowed={reflowed} captureChoice={captureChoice} retry={retry} guide={guide} />;
        return (guide || slot) && reveal
          ? <RevealContext.Provider key={id} value={reveal}>{frame}</RevealContext.Provider>
          : frame;
      })}
      {staging ? <View onLayout={({ nativeEvent: { layout } }) => {
        tailTop.current = layout.y;
        restore(layout.y - gap, true);
      }} pointerEvents="none" accessible={false} accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants" style={{ height: Math.max(0, reserve - gap), overflow: 'hidden' }}>
        <SectionsPlaceholder look={look} />
      </View> : null}
    </ScrollView>
  );
  return (
    <InheritedContext.Provider value={text}>
      <PageContentWidth.Provider value={contentWidth}>
        {directional && TVFocusGuideView
          ? <TVFocusGuideView style={{ flex: 1 }} trapFocusDown={staging}>{scroll}</TVFocusGuideView>
          : scroll}
      </PageContentWidth.Provider>
    </InheritedContext.Provider>
  );
}
