// The `sections` layout block (`docs/plugin-screens.md` §6): vertical page scroll of sections.
// - Isolates each section child inside an error boundary (`SectionBoundary`) so one bad section
//   never takes down the page.
// - Mounts the first `FIRST_SECTIONS = 3` sections on the initial frame and streams the remaining
//   sections one per animation frame (`useStreamedCount`).
// - Wraps each section in a staggered entrance motion (`SectionRise`: opacity + 18px translateY, delay
//   `min(index, 3) * 70ms`, skipped when `still` is true).
// - Calls `requestNeeds` when a section with `needs: string[]` is about to mount.
// - Gives standalone pages a hidden level-1 heading on the web.
// - Wraps sections with focusable children on hosts with system focus in a `FocusBand` for per-section focus
//   memory. `ScopedRecordNode` limits record-driven updates to the section reading the record.
import { Component, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle } from 'react-native';
import { MiniPlayerInset } from '../widgets/media/mini-player-inset';
import { hasChoiceControls, heldSourceConditions, sectionContent, sectionVisibility } from '../screen/transition';
import { pageScrollMemory } from '../screen/scroll-memory';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { InheritedContext, useHost } from '../host';
import { guidedTvFocus, isTvFocus } from '../tv-focus';
import { fill, holds, type Template } from '../resolve';
import { inheritText } from '../text-inheritance';
import type { Ctx, Env } from '../vocabulary';
import { PageFocusGroup } from '../escape';
import { FocusBand, hasFocusableChild } from './focus';
import { FIRST_SECTIONS, initialStreamedCount, nextStreamedCount, parsePoints } from './layout-math';
import { sectionsContentPadding, sectionsPagePadding } from './sections-padding';
import { boxStyle } from '../translate';
import { PageContentWidth, useBlockLook, type BlockLook } from './look';
import { ScopedRecordNode } from './record-scope';
import { useScreenBlockRuntime, type BlockRNodeCommon, type SectionsBlockNode } from './types';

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

export function useStreamedCount(count: number): number {
  const [mounted, setMounted] = useState(() => initialStreamedCount(count));
  const leading = initialStreamedCount(count);
  const shown = Math.min(count, Math.max(mounted, leading));
  useEffect(() => {
    if (mounted > count) setMounted(count);
    if (shown >= count) return;
    // Give the leading sections a paint before expanding the rest.
    let next = 0;
    const frame = requestAnimationFrame(() => {
      const expand = () => setMounted(nextStreamedCount(shown, count));
      if (shown === leading) next = requestAnimationFrame(expand);
      else expand();
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(next); };
  }, [count, leading, mounted, shown]);
  return shown;
}

function SectionRise({ look, index, children }: { look: BlockLook; index: number; children: ReactNode }) {
  const t = useSharedValue(look.still ? 1 : 0);
  useEffect(() => {
    if (look.still) { t.value = 1; return; }
    if (t.value === 1) return;
    t.value = withDelay(
      Math.min(index, 8) * 70,
      withTiming(1, { duration: 620, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
    );
    return () => cancelAnimation(t);
  }, [look.still, index, t]);
  const animated = useAnimatedStyle(() => ({
    opacity: t.value,
    transform: [{ translateY: (1 - t.value) * 18 }],
  }));
  return <Animated.View style={animated}>{children}</Animated.View>;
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

  const held = heldSourceConditions(ctx);
  const visibleChildren = loading ? [] : node.children.flatMap((child, index) => {
    const visibility = sectionVisibility(child, ctx, host.env, held);
    return visibility === 'hidden' ? [] : [{ child, index, loading: visibility === 'held' }];
  });
  const mountedCount = useStreamedCount(visibleChildren.length);

  // Trigger lazy `needs` for sections that are mounted or next up to mount.
  useEffect(() => {
    if (!runtime?.requestNeeds || loading) return;
    const upcoming = visibleChildren.slice(0, mountedCount + 1);
    const needed = new Set<string>();
    // An experience page reads only what its shown branches need (music Home never reads the spoken
    // shelves); a standalone page also preloads its other sections.
    for (const child of embedded ? [] : node.children) {
      for (const s of collectNodeNeeds(child)) needed.add(s);
    }
    const shown = embedded ? (n: unknown) => sectionWhenHolds(n, ctx, host.env) : undefined;
    for (const { child } of upcoming) {
      for (const s of collectNodeNeeds(child, shown)) needed.add(s);
    }
    if (needed.size > 0) runtime.requestNeeds([...needed]);
  }, [runtime, loading, visibleChildren.length, mountedCount, node.children, embedded, ctx, host.env]);

  // A page in an experience's shell keeps its scroll by its key and is put back where it was once its
  // content is tall enough (a drag first leaves it where the viewer takes it).
  const scrollKey = runtime?.scrollKey;
  const resume = useRef(scrollKey ? pageScrollMemory.resume(scrollKey) : 0);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const [holdOpeningExtent, setHoldOpeningExtent] = useState(false);
  const keep = (event: NativeSyntheticEvent<NativeScrollEvent>) => { if (scrollKey) pageScrollMemory.keep(scrollKey, event.nativeEvent.contentOffset.y); };
  const memory = scrollKey ? {
    ref: scroller,
    onScrollEndDrag: keep,
    onMomentumScrollEnd: keep,
    scrollEventThrottle: 64,
  } : {};

  if (!runtime) return null;

  // Pages in an experience shell draw their own headings. A second, invisible heading
  // with the document title would repeat the visible heading in the accessibility tree.
  const title = embedded ? undefined : runtime.pageTitle;
  const shown = visibleChildren.slice(0, mountedCount);
  const staging = mountedCount < visibleChildren.length;
  // Leave room for an opening swipe, including during the first staged content paint.
  const openingHeight = look.height + px(180);
  const testID = node.testId ? fill(node.testId as Template, ctx, host.env).trim() || undefined : undefined;

  return (
    <InheritedContext.Provider value={text}>
      <PageContentWidth.Provider value={contentWidth}>
      <ScrollView
        testID={testID}
        style={{ flex: 1, marginTop: viewportTop }}
        contentContainerStyle={{
          paddingTop: loading ? headerClearance - viewportTop : topPad - viewportTop,
          paddingBottom: loading ? 0 : bottomPad + (scrollKey?.startsWith('listen:') ? miniPlayerInset : 0),
          ...(loading ? {} : sidePads),
          minHeight: loading || holdOpeningExtent ? openingHeight : undefined,
          gap,
        }}
        showsVerticalScrollIndicator={!Platform.isTV}
        {...memory}
        onScrollBeginDrag={() => {
          resume.current = 0;
          if (loading) setHoldOpeningExtent(true);
        }}
        onContentSizeChange={(_width, height) => {
          if (!loading && holdOpeningExtent && height > openingHeight) setHoldOpeningExtent(false);
          if (resume.current > 0 && height > resume.current) {
            scroller.current?.scrollTo({ y: resume.current, animated: false });
            resume.current = 0;
          }
        }}
      >
        {loading ? runtime.renderNode(loading, ctx) : null}
        {!loading && Platform.OS === 'web' && title ? (
          <Text accessibilityRole="header" {...{ 'aria-level': 1 }} style={HIDDEN_H1}>
            {title}
          </Text>
        ) : null}
        {shown.map(({ child, index, loading }, idx) => {
          const keepControls = hasChoiceControls(child);
          const rawId = child.id ?? child.testId;
          // A label or id bound to the changing data cannot identify a mounted control shell.
          const id = (keepControls && typeof rawId !== 'string' ? '' : rawId
            ? fill(rawId, loading ? held ?? ctx : ctx, host.env).trim() : '') || `section-${index}`;
          const [content, placeholder] = sectionContent<ReactNode>(
            <ScopedRecordNode key="content" node={child} ctx={ctx} renderNode={runtime.renderNode} />,
            loading ? <SectionsPlaceholder key="loading" look={look} /> : null, loading, keepControls,
          );
          const rendered = <>{content}{placeholder}</>;
          // Hosts with guided focus already remember focus in tabs and shelves. An outer
          // guide would intercept vertical navigation when its conditional content is empty.
          const band = !guidedTV && (keepControls || !loading && hasFocusableChild(child))
            ? <FocusBand>{rendered}</FocusBand>
            : rendered;
          return (
            <SectionBoundary key={id} name={id}>
              <SectionRise look={look} index={Math.min(idx, FIRST_SECTIONS)}>
                {directional ? <PageFocusGroup kind="section">{band}</PageFocusGroup> : band}
              </SectionRise>
            </SectionBoundary>
          );
        })}
        {staging ? <SectionsPlaceholder look={look} /> : null}
      </ScrollView>
      </PageContentWidth.Provider>
    </InheritedContext.Provider>
  );
}
