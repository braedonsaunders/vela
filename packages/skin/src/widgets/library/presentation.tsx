// The library toolbar (widget `libraryToolbar`, placed by every built-in skin through the
// velaLibraryViews template): the library's tabs, or an opened collection's way back and title,
// then on the same row its search, one Filters button (every facet, kind, watched, genre and year
// control in a panel, with a count of those in force), one Sort button, an optional A–Z jump
// button for title-sorted libraries and the count. Filters in force show as removable chips under
// it, only while there are any. A failed view's Try again is the view's own
// (velaLibraryAlternative), never the toolbar's.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, ScrollView, findNodeHandle, Text, TVFocusGuideView, View, useWindowDimensions, type HostInstance, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { msg, number, plural } from '@vela/core';
import { useVela } from '@vela/core/react';
import { shellHasLibraryTabs } from './navigation';
import { activeFilters, clearFiltersArg, hasFilterControls, libraryTitleTotal, lockedFacet, tabSearchEnabled, TAB_SEGMENT, toolbarPresentation, toolbarTabLabel, toolbarTabMode, toolbarTabs } from './toolbar-model';
import { RouteLayout } from '../../render-shared';
import { useHost, type WidgetProps } from '../../host';
import { isTvFocus } from '../../tv-focus';
import { useLook } from '../common/look';
import type { ComponentRef } from 'react';
import { TextField } from '../common/text-field';
import { shouldReflowLibraryToolbar, tabOverflow, toolbarFrame } from './toolbar-layout';
import { tenFootUnit } from './jump-model';
import { tvInterfaceMultiplier } from '../../tv-pixel-scale';
import { Button, control, controlText } from './toolbar-controls';
import { FiltersPanel, JumpPanel, SortPanel, type Anchor } from './filters';
import { activeJumpBucket, useJumpFocus } from './jump';
import { LibraryBackContext, PinnedLibraryStrip } from './back';
import { CHAIN, ToolbarChainProvider, useChainLink, useToolbarChain } from './toolbar-chain';

/** A horizontal strip that scrolls on its own and shows real buttons at a clipped edge, so
 * hidden tabs or filters are both hinted at and reachable with a pointer. Keyboard and remote
 * focus scroll the strip by themselves, so the edge buttons stay out of the focus order. */
function useOverflowStrip(names: { before: string; after: string } | undefined, resized?: () => void) {
  const look = useLook();
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const metrics = useRef({ x: 0, width: 0, content: 0 });
  const [overflow, setOverflow] = useState({ before: false, after: false });
  const update = () => {
    const { x, width, content } = metrics.current;
    setOverflow(value => {
      const next = tabOverflow(x, width, content);
      return value.before === next.before && value.after === next.after ? value : next;
    });
  };
  const scrollTo = (x: number, animated: boolean) => {
    metrics.current.x = Math.max(0, Math.min(Math.max(0, metrics.current.content - metrics.current.width), x));
    strip.current?.scrollTo({ x: metrics.current.x, animated });
    update();
  };
  const page = (direction: -1 | 1) => scrollTo(metrics.current.x + direction * Math.max(80, metrics.current.width * 0.75), true);
  const wheel = Platform.OS === 'web' ? { onWheel: (event: { nativeEvent?: { deltaX?: number; deltaY?: number } }) => {
    const native = event.nativeEvent ?? event as never as { deltaX?: number; deltaY?: number };
    const delta = Math.abs(native.deltaY ?? 0) > Math.abs(native.deltaX ?? 0) ? native.deltaY ?? 0 : native.deltaX ?? 0;
    if (delta && metrics.current.content > metrics.current.width) scrollTo(metrics.current.x + delta, false);
  } } : {};
  const scrollProps = {
    ref: strip,
    onLayout: (event: LayoutChangeEvent) => { metrics.current.width = event.nativeEvent.layout.width; update(); resized?.(); },
    onContentSizeChange: (width: number) => { metrics.current.content = width; update(); resized?.(); },
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => { metrics.current.x = event.nativeEvent.contentOffset.x; update(); },
    scrollEventThrottle: 16,
    ...wheel,
  };
  const edge = (side: 'before' | 'after') => <Pressable key={side} onPress={() => page(side === 'before' ? -1 : 1)} focusable={false}
    accessibilityRole="button" accessibilityLabel={names?.[side]} {...(Platform.OS === 'web' ? { tabIndex: -1 } as object : {})}
    style={{ position: 'absolute', top: 0, bottom: 0, [side === 'before' ? 'left' : 'right']: 0, width: 40, alignItems: 'center', justifyContent: 'center', backgroundColor: look.ui.page,
      ...(Platform.OS === 'web' ? { boxShadow: `${side === 'before' ? 12 : -12}px 0px 12px ${look.ui.page}`, cursor: 'pointer' } as object : {}) }}>
    <View style={look.box({ width: '30px', height: '30px', 'border-radius': '15px', 'background-color': '$ui.control', border: '1px solid $ui.glassEdge', 'align-items': 'center', 'justify-content': 'center' })}>
      <Text accessible={false} style={[look.text({ color: '$ui.ink', 'font-size': '20px', 'font-weight': '700' }), { lineHeight: 22, marginTop: -2 }]}>{side === 'before' ? '‹' : '›'}</Text>
    </View>
  </Pressable>;
  const edges = names && <>{overflow.before && edge('before')}{overflow.after && edge('after')}</>;
  return { metrics, scrollProps, scrollTo, edges, overflow };
}

/** The tab strip is its own scroll owner so large server-declared sets cannot squeeze the page.
 * Inside an opened collection it gives way to the collection's way back and title. */
export function LibraryTabs(_props: Partial<WidgetProps> = {}) {
  const host = useHost();
  const page = host.env.library;
  if (page?.facetTitle) return <CollectionHeading />;
  return <TabStrip />;
}

function TabStrip() {
  const host = useHost();
  const page = host.env.library;
  return <LibraryTabStrip tabs={toolbarTabs(page)} activeId={page?.tabId ?? page?.view} select={id => host.dispatch('libraryView', id)}
    compact={toolbarPresentation(host.viewport.width, Platform.isTV).compact} />;
}

const noSubscription = () => () => undefined;

export function LibraryTabStrip({ tabs, activeId, select, compact = false }: {
  tabs: readonly { id: string; label: string; kind?: string }[];
  activeId?: string;
  select(id: string): void;
  compact?: boolean;
}) {
  const look = useLook();
  const labels = tabs.map(tab => toolbarTabLabel(tab, compact));
  const [width, measureWidth] = useState(0);
  const [measured, measureLabels] = useState<Record<string, number>>({});
  const weights = ['500', '700'] as const;
  const measureKey = (label: string, weight: string) => JSON.stringify([look.ui.font, look.ui.controlFontSize, label, weight]);
  const labelWidths = labels.map(label => {
    const regular = measured[measureKey(label, '500')], bold = measured[measureKey(label, '700')];
    return regular === undefined || bold === undefined ? undefined : Math.max(regular, bold);
  });
  const mode = toolbarTabMode(compact, width, labelWidths);
  const positions = useRef<Record<string, { x: number; width: number }>>({});
  const reveal = (id: string, animated: boolean) => {
    const position = positions.current[id];
    if (!position || !metrics.current.width) return;
    scrollTo(position.x - (metrics.current.width - position.width) / 2, animated);
  };
  const { metrics, scrollProps, scrollTo, overflow } = useOverflowStrip(undefined, () => { if (activeId) reveal(activeId, false); });
  useEffect(() => { if (activeId && mode === 'scroll') reveal(activeId, false); }, [activeId, mode]);
  const [destination, setDestination] = useState<ComponentRef<typeof Button> | null>(null);
  const tvFocus = isTvFocus();
  const region = useContext(LibraryBackContext);
  // Back from the cards comes to the selected tab only where the strip stays put above them.
  const pinned = useContext(PinnedLibraryStrip);
  const back = tabs.length > 1 && pinned ? region : null;
  // Down from the selected tab returns to the card Back left (the web does this in the region).
  const returning = useSyncExternalStore(back?.subscribe ?? noSubscription, () => back?.returning());
  const returnDown = Platform.OS !== 'web' && returning?.nativeNode
    ? findNodeHandle(returning.nativeNode as never) ?? undefined : undefined;
  const tabRef = useMemo(() => {
    let unregister: (() => void) | undefined;
    // React Native Web's merged refs forward null on detach and discard returned cleanups.
    return (node: ComponentRef<typeof Button> | null) => {
      unregister?.();
      unregister = node ? back?.tab(node) : undefined;
      if (tvFocus) setDestination(node);
    };
  }, [back, tvFocus]);
  if (!tabs.length) return null;
  const button = (tab: typeof tabs[number], index: number) => <Button key={tab.id} id={`vela-library-view-${tab.id}`} role="tab"
    segment={mode === 'segmented'} label={labels[index]!} chain={{ key: `tab:${tab.id}`, rank: index }}
    ref={(tvFocus || back) && activeId === tab.id ? tabRef : undefined}
    nextFocusDown={activeId === tab.id ? returnDown : undefined}
    onLayout={mode === 'scroll' ? event => {
      positions.current[tab.id] = event.nativeEvent.layout;
      if (activeId === tab.id) reveal(tab.id, false);
    } : undefined}
    onFocus={mode === 'scroll' ? () => reveal(tab.id, true) : undefined}
    selected={activeId === tab.id} onPress={() => select(tab.id)} />;
  const stripStyle = { position: 'relative', minWidth: 0, flexShrink: 1 } as const;
  const content = <>
    {compact && <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, height: 1, opacity: 0 }}>
      <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false}>
        {[...new Set(labels)].flatMap(label => weights.map(weight => {
          const key = measureKey(label, weight);
          return <Text key={key} style={[look.text({ ...controlText, 'font-weight': weight }), { flexShrink: 0 }]}
            onLayout={({ nativeEvent: { layout } }) => measureLabels(old => old[key] === layout.width ? old : { ...old, [key]: layout.width })}>
            {label}
          </Text>;
        }))}
      </ScrollView>
    </View>}
    {mode === 'segmented' ? <View testID="library-segmented-tabs" accessibilityRole="tablist" accessibilityLabel={msg('library.views')}
      style={[look.box({ 'background-color': '$ui.control', border: `${TAB_SEGMENT.border}px solid $ui.glassEdge`, 'border-radius': '16px' }),
        { flexDirection: 'row', minWidth: 0, padding: TAB_SEGMENT.inset, gap: TAB_SEGMENT.gap }]}>
      {tabs.map(button)}
    </View> : <>
      <ScrollView horizontal testID="library-scrolling-tabs" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        accessibilityRole="tablist" accessibilityLabel={msg('library.views')}
        {...scrollProps} style={{ minWidth: 0 }} contentContainerStyle={{ flexDirection: 'row', gap: 10, padding: 5 }}>
        {tabs.map(button)}
      </ScrollView>
      {(['left', 'right'] as const).map(edge => overflow[edge === 'left' ? 'before' : 'after'] && (
        <LinearGradient key={edge} testID={`library-tabs-fade-${edge}`} pointerEvents="none" colors={['transparent', look.ui.page]}
          start={{ x: edge === 'left' ? 1 : 0, y: 0.5 }} end={{ x: edge === 'left' ? 0 : 1, y: 0.5 }}
          style={{ position: 'absolute', [edge]: 0, top: 0, bottom: 0, width: 24 }} />
      ))}
    </>}
  </>;
  return tvFocus
    ? <TVFocusGuideView autoFocus destinations={destination ? [destination] : []} style={[stripStyle, { flexGrow: 1 }]}>{content}</TVFocusGuideView>
    : <View onLayout={compact ? event => measureWidth(event.nativeEvent.layout.width) : undefined}
      style={[stripStyle, compact ? { width: '100%' } : Platform.OS === 'web' && { width: 'max-content', maxWidth: '100%' } as never]}>{content}</View>;
}

/** An opened collection: back to the tab it was opened from, and its title, on one row. */
function CollectionHeading() {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const tab = toolbarTabs(page).find(candidate => candidate.id === page?.tabId);
  const back = tab?.label ?? msg('library.view.collections');
  const { compact } = toolbarPresentation(host.viewport.width, Platform.isTV);
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0, flexShrink: 1, padding: 3 }}>
    <Button icon="back" iconOnly={compact} label={back} accessibilityLabel={msg('library.backTo', { tab: back })} chain={{ key: 'tab:back', rank: 0 }} onPress={() => host.dispatch('libraryView', page?.tabId ?? 'collections')} />
    <Text accessibilityRole="header" aria-level={2} numberOfLines={compact ? undefined : 1} style={[look.text({ 'font-size': '20px', 'font-weight': '650' }), { flexShrink: 1, minWidth: 0 }]}>{page?.facetTitle}</Text>
  </View>;
}

/** Names for the facet values in force (chips read them), from the server's facet pages. */
function useFacetLabels() {
  const host = useHost();
  const store = useVela();
  const model = host.env.library?.model;
  const [labels, setLabels] = useState<Record<string, Record<string, string>>>({});
  const selectedKey = JSON.stringify(model?.facetFilters ?? {});
  const tab = host.env.library?.tabId;
  useEffect(() => {
    if (!model?.canSearch) return;
    let active = true;
    for (const [field, ids] of Object.entries(model.facetFilters ?? {})) {
      if (model.facets?.some(facet => facet.id === field && facet.type === 'yearRange') || ids.every(id => labels[field]?.[id])) continue;
      void store.catalogue.libraryFacets(model.id, field, undefined, undefined, undefined, tab).then(page => {
        if (active) setLabels(previous => ({ ...previous, [field]: { ...previous[field], ...Object.fromEntries(page.items.map(value => [value.id, value.label])) } }));
      }).catch(() => {}); // The Filters panel offers its own retry; chips still clear by ID.
    }
    return () => { active = false; };
  }, [store, model?.id, model?.canSearch, selectedKey, tab]);
  const add = (field: string, values: Record<string, string>) => setLabels(previous => ({ ...previous, [field]: { ...previous[field], ...values } }));
  return [labels, add] as const;
}

/** The library's own search, sent once typing pauses. */
function LibrarySearch({ grow = false, compact = false, count, fullRow = false }: { grow?: boolean; compact?: boolean; count?: string; fullRow?: boolean }) {
  const host = useHost();
  const look = useLook();
  const model = host.env.library?.model;
  const [search, setSearch] = useState(model?.query ?? '');
  const link = useChainLink('search', CHAIN.search);
  useEffect(() => setSearch(model?.query ?? ''), [model?.query]);
  useEffect(() => {
    const timer = setTimeout(() => { if (search !== (model?.query ?? '')) host.dispatch('libraryFilter', `query|${search}`); }, 350);
    return () => clearTimeout(timer);
  }, [search, model?.query, host.dispatch]);
  if (!model?.canSearch) return null;
  return <TextField accessibilityLabel={msg('library.search')} accessibilityHint={count}
    placeholder={count ? msg('library.searchWithCount', { count }) : msg('library.search')} placeholderTextColor={look.ui.inkSecondary} value={search} onChangeText={setSearch}
    entryRef={link.ref} nextFocusLeft={link.nextFocusLeft} nextFocusRight={link.nextFocusRight}
    frameStyle={[look.box({ ...control, width: grow ? 'auto' : host.viewport.width >= 1200 || Platform.isTV ? '220px' : '180px' }),
      grow ? { flexGrow: 1, flexShrink: 1, minWidth: 84 } : { flexShrink: 1, minWidth: 140 },
      compact && { paddingHorizontal: 8 },
      fullRow && { flexBasis: '100%', height: 'auto', minHeight: 44, paddingVertical: 8 }]}
    style={[look.text(controlText), Platform.OS === 'web' && { fontSize: 16 }]} />;
}

const noLetters = () => false;
const noLetterSubscription = () => () => {};

type Open = { panel: 'filters' | 'sort' | 'jump'; anchor?: Anchor } | undefined;

/** Measures a button in the window, so its panel can open under it. */
function anchorOf(view: { measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void } | null, open: (anchor?: Anchor) => void) {
  if (!view?.measureInWindow || Platform.OS !== 'web') return open();
  view.measureInWindow((x, y, width, height) => open({ x, y, width, height }));
}

export function CollectionSort() {
  const model = useHost().env.collection?.model?.browse;
  const button = useRef<ComponentRef<typeof Button>>(null);
  const [open, setOpen] = useState<{ anchor?: Anchor }>();
  if (!model) return null;
  const sort = model.sorts.find(choice => choice.id === model.sort);
  const direction = model.direction === 'asc' ? msg('library.ascending') : msg('library.descending');
  return <View style={{ alignItems: 'flex-start' }}>
    <Button ref={button} testID="collection-sort" icon="sort" label={msg('library.sort')}
      accessibilityLabel={msg('library.sortSummary', { sort: sort?.label ?? '', direction })}
      expanded={!!open} onPress={() => anchorOf(button.current, anchor => setOpen({ anchor }))} />
    {open && <SortPanel model={model} anchor={open.anchor} onClose={() => setOpen(undefined)} />}
  </View>;
}

/** Search, Filters, Sort and optional A–Z Jump for browsing, and the quiet count. */
function BrowseControls({ ctx, presentation, grow, labels, onLabels }: {
  ctx: WidgetProps['ctx']; presentation: ReturnType<typeof toolbarPresentation>; grow: boolean;
  labels: Record<string, Record<string, string>>; onLabels(field: string, values: Record<string, string>): void;
}) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const model = page?.model;
  const [open, setOpen] = useState<Open>();
  const compact = presentation.layout === 'phone';
  const largeText = shouldReflowLibraryToolbar(useWindowDimensions().fontScale);
  const filtersButton = useRef<ComponentRef<typeof Button>>(null);
  const sortButton = useRef<ComponentRef<typeof Button>>(null);
  const layout = useContext(RouteLayout);
  const lettersShown = useSyncExternalStore(layout?.lettersShown.listen ?? noLetterSubscription, layout?.lettersShown.get ?? noLetters);
  const jumpButton = useRef<ComponentRef<typeof Button>>(null);
  const jumpFocus = useJumpFocus(page, layout);
  if (!model) return null;
  const locked = lockedFacet(page);
  const active = activeFilters(model, labels, locked).length;
  const sort = model.sorts.find(candidate => candidate.id === model.sort);
  const direction = model.direction === 'asc' ? msg('library.ascending') : msg('library.descending');
  const sortLabel = sort ? `${sort.label} ${sort.directions.length === 2 ? model.direction === 'asc' ? '↑' : '↓' : ''}`.trim() : msg('library.sort');
  const countString = model.media === 'photo'
    ? model.tabs?.some(tab => tab.id === page?.tabId && tab.level === 'album') ? 'media.count.albums' : 'gallery.photoCount'
    : 'library.count';
  const count = libraryTitleTotal(page, host.env.load);
  const total = count === undefined ? '' : msg(`${countString}.${plural(count)}`, { count: number(count) });
  const filtersLabel = active ? msg('library.filtersActive', { count: active }) : msg('library.filters');
  const jumpBuckets = page?.jumpBuckets;
  const activeJump = activeJumpBucket(jumpBuckets, page?.jumpStart);
  const countLabel = presentation.count === 'label' && !!total && <Text accessibilityLiveRegion="polite" numberOfLines={largeText ? undefined : 1} ellipsizeMode="tail"
    style={[look.text({ color: '$ui.inkSecondary', 'font-size': '$ui.controlFontSize', 'font-weight': '500' }), { flexShrink: 1, minWidth: 0 }, !largeText && { marginLeft: 4 }]}>{total}</Text>;
  const showJumpInSort = presentation.jump === 'sort' && !!jumpBuckets?.length;
  const openJump = (anchor?: Anchor) => {
    jumpFocus.cancel();
    setOpen({ panel: 'jump', anchor });
  };
  return <View style={{ gap: 8, minWidth: 0, flexShrink: grow ? 1 : 0, flexGrow: grow ? 1 : 0 }}>
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: compact ? 6 : 8, minWidth: 0 }, largeText && { flexWrap: 'wrap' }]}>
    <LibrarySearch grow={grow || compact} compact={compact} count={presentation.count === 'search' ? total : undefined} fullRow={compact && largeText} />
    {hasFilterControls(model, locked) && <Button ref={filtersButton} chain={{ key: 'filters', rank: CHAIN.filters }} testID="library-filters" icon="filter" iconOnly={compact} label={msg('library.filters')} accessibilityLabel={filtersLabel}
      badge={active || undefined} selected={active > 0} expanded={open?.panel === 'filters'} onPress={() => anchorOf(filtersButton.current as never, anchor => setOpen({ panel: 'filters', anchor }))} />}
    {(model.sorts.length > 1 || showJumpInSort) && <Button ref={sortButton} chain={{ key: 'sort', rank: CHAIN.sort }} testID="library-sort" icon="sort" iconOnly={compact} label={sortLabel} accessibilityLabel={msg('library.sortSummary', { sort: sort?.label ?? '', direction })}
      expanded={open?.panel === 'sort'} onPress={() => anchorOf(sortButton.current as never, anchor => setOpen({ panel: 'sort', anchor }))} />}
    {presentation.jump === 'toolbar' && !!jumpBuckets?.length && (lettersShown
      // The strip shows every letter: Jump keeps its slot, unseen, so the toolbar never rewraps
      // (and the cards never move) when the strip switches between all letters and a subset.
      ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
        style={Platform.OS === 'web' ? { visibility: 'hidden' } as never : { opacity: 0 }}>
        <Button testID="library-jump-slot" disabled focusable={false} label={activeJump ? activeJump.label : msg('library.jump')} onPress={() => {}} />
      </View>
      : <Button ref={jumpButton} chain={{ key: 'jump', rank: CHAIN.jump }} testID="library-jump" label={activeJump ? activeJump.label : msg('library.jump')}
        accessibilityLabel={activeJump ? msg('library.jumpActive', { letter: activeJump.label }) : msg('library.jumpLabel')}
        selected={!!activeJump} expanded={open?.panel === 'jump'}
        onPress={() => anchorOf(jumpButton.current as never, openJump)} />)}
    {!largeText && countLabel}
    </View>
    {largeText && countLabel}
    {open?.panel === 'filters' && <FiltersPanel ctx={ctx} anchor={open.anchor} labels={labels} onLabels={onLabels} onClose={() => setOpen(undefined)} />}
    {open?.panel === 'sort' && <SortPanel model={model} anchor={open.anchor} onClose={() => setOpen(undefined)}
      onJump={showJumpInSort ? () => openJump(open.anchor) : undefined} />}
    {open?.panel === 'jump' && <JumpPanel anchor={open.anchor} onClose={() => setOpen(undefined)} onJump={jumpFocus.focusAfterJump} />}
  </View>;
}

/** The filters in force, each removable, and Clear all; nothing while none are. */
function ActiveChips({ labels, compact }: { labels: Record<string, Record<string, string>>; compact: boolean }) {
  const host = useHost();
  const page = host.env.library;
  const active = activeFilters(page?.model, labels, lockedFacet(page));
  if (!active.length) return null;
  const row = { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 3 } as const;
  const chips = <>
    {active.map((filter, index) => <Button key={filter.key} chain={{ key: `chip:${filter.key}`, rank: CHAIN.chips + index }} label={filter.label} trailing="close" wrapLabel={compact} selected accessibilityLabel={msg('library.removeFilter', { label: filter.label })}
      onPress={() => host.dispatch('libraryFilter', filter.arg)} />)}
    {active.length > 1 && <Button chain={{ key: 'chips:clear', rank: CHAIN.chips + active.length }} label={msg('library.clearFilters')} quiet onPress={() => host.dispatch('libraryFilter', clearFiltersArg(page?.model, lockedFacet(page)))} />}
  </>;
  return compact
    ? <View accessibilityLabel={msg('library.activeFilters')} style={[row, { flexWrap: 'wrap' }]}>{chips}</View>
    : <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" accessibilityLabel={msg('library.activeFilters')}
      style={{ minWidth: 0 }} contentContainerStyle={row}>{chips}</ScrollView>;
}

export function LibraryToolbar(props: WidgetProps) {
  const host = useHost();
  const page = host.env.library;
  const route = useContext(RouteLayout);
  const toolbar = useCallback((view: HostInstance | null) => {
    if (!route) return;
    route.toolbar = view ?? undefined;
    route.scrolled();
  }, [route]);
  const [labels, addLabels] = useFacetLabels();
  const chain = useToolbarChain();
  const tabsInShell = host.env.small && shellHasLibraryTabs(host.doc.document.slots?.shell);
  const presentation = toolbarPresentation(host.viewport.width, Platform.isTV);
  const { layout } = presentation;
  const largeText = shouldReflowLibraryToolbar(useWindowDimensions().fontScale);
  const browse = (page?.view ?? 'library') === 'library';
  const tab = page?.model?.tabs?.find(candidate => candidate.id === page?.tabId);
  const hasFilters = browse || tabSearchEnabled(tab) || page?.view === 'live';
  // The shell already lists the tabs on a phone; an opened collection still needs its way back.
  const lead = tabsInShell && !page?.facetTitle ? null : <LibraryTabs />;
  if (!lead && !hasFilters) return null;
  // Native TV only: ten-foot web draws its documents unscaled at any viewport, so its frame stays as is.
  const { width, height, tvInterfaceSize } = host.viewport;
  const frame = toolbarFrame(isTvFocus() ? tenFootUnit(width, height, tvInterfaceSize) : tvInterfaceMultiplier(tvInterfaceSize));
  // A collections, people or live tab carries only its search (and live's filters): it shares the
  // tabs' row, the tabs scrolling inside their own strip when space runs short. On a phone the
  // tabs take their own row and the search fills the one under it, live's filters wrapping after
  // it; only the direction changes, so resizing keeps the search mounted (its focus and text).
  if (!browse) {
    const stack = !!lead && (layout === 'phone' || largeText);
    return <ToolbarChainProvider value={chain}><View testID="library-toolbar" accessibilityRole="toolbar" accessibilityLabel={msg('library.toolbar')} style={frame}>
      <View style={stack ? { flexDirection: 'column', gap: 6, minWidth: 0 } : { flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', gap: 12, minWidth: 0 }}>
        {lead && <View style={{ flexShrink: 1, flexGrow: isTvFocus() ? 1 : 0, minWidth: 0 }}>{lead}</View>}
        {hasFilters && <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, stack ? { flexWrap: 'wrap', minWidth: 0 } : { flexShrink: 0 }]}><TabSearch key={`${page?.model?.id}:${page?.tabId}`} grow={stack} />{page?.view === 'live' && <LiveFilters wrap={stack} />}</View>}
      </View>
    </View></ToolbarChainProvider>;
  }
  const controls = (grow: boolean) => <BrowseControls key={`${page?.model?.id}:${page?.tabId}`} ctx={props.ctx} presentation={presentation} grow={grow} labels={labels} onLabels={addLabels} />;
  // Browsing: one row where the width allows, the tabs taking what the controls leave and
  // scrolling inside it; otherwise the tabs over the controls. Chips only while filters are in force.
  return <ToolbarChainProvider value={chain}><View ref={toolbar} onLayout={route?.scrolled} collapsable={false}
    testID="library-toolbar" accessibilityRole="toolbar" accessibilityLabel={msg('library.toolbar')} style={frame}>
    {(layout === 'row' && !largeText) || !lead
      ? <View style={{ flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', gap: 12, minWidth: 0 }}>
        {lead && <View style={{ flexShrink: 1, flexGrow: 1, minWidth: 0, flexDirection: 'row' }}>{lead}</View>}
        {controls(!lead)}
      </View>
      : <>
        <View style={{ flexDirection: 'row', minWidth: 0 }}>{lead}</View>
        <View style={{ flexDirection: 'row', alignItems: 'center', minWidth: 0 }}>{controls(true)}</View>
      </>}
    <ActiveChips labels={labels} compact={layout === 'phone'} />
  </View></ToolbarChainProvider>;
}

function LiveFilters({ wrap = false }: { wrap?: boolean }) {
  const host = useHost();
  const page = host.env.library;
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, wrap ? { flexWrap: 'wrap', flexShrink: 1, minWidth: 0 } : { flexShrink: 0 }]}>
    {page?.liveFilters?.map((filter, index) => <Button key={filter.key} chain={{ key: `live:${filter.key}`, rank: CHAIN.live + index }} label={filter.label} role="checkbox" selected={page.liveFilter === filter.key}
      onPress={() => host.dispatch('libraryFilter', `liveFilter|${page.liveFilter === filter.key ? '' : filter.key}`)} />)}
  </View>;
}

function TabSearch({ grow = false }: { grow?: boolean }) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const tab = page?.model?.tabs?.find(tab => tab.id === page.tabId);
  const allowed = tabSearchEnabled(tab);
  const [text, setText] = useState(page?.tabQuery ?? '');
  const link = useChainLink('search', CHAIN.search);
  useEffect(() => setText(page?.tabQuery ?? ''), [page?.tabQuery]);
  useEffect(() => {
    const timer = setTimeout(() => { if (allowed && text.trim() !== (page?.tabQuery ?? '')) host.dispatch('libraryFilter', `tabQuery|${text}`); }, 350);
    return () => clearTimeout(timer);
  }, [text, page?.tabQuery, allowed, host.dispatch]);
  if (!allowed) return null;
  const placeholder = tab?.searchPlaceholder || `Search ${tab?.label}`;
  return <TextField accessibilityLabel={placeholder} placeholder={placeholder} value={text} maxLength={100} onChangeText={setText} placeholderTextColor={look.ui.inkSecondary}
    entryRef={link.ref} nextFocusLeft={link.nextFocusLeft} nextFocusRight={link.nextFocusRight}
    frameStyle={[look.box({ ...control, width: grow ? 'auto' : '220px' }), grow && { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }]}
    style={[look.text(controlText), Platform.OS === 'web' && { fontSize: 16 }]} />;
}

/** Widget `libraryFacets`, for documents placing browse controls themselves: search, Filters
 * and Sort, and the filters in force. */
export function LibraryFacets(props: Partial<WidgetProps> = {}) {
  const host = useHost();
  const [labels, addLabels] = useFacetLabels();
  if (!host.env.library?.model?.canSearch) return null;
  const presentation = toolbarPresentation(host.viewport.width, Platform.isTV);
  return <View style={{ gap: 6, minWidth: 0 }}>
    <BrowseControls ctx={props.ctx ?? ({} as WidgetProps['ctx'])} presentation={presentation} grow={false} labels={labels} onLabels={addLabels} />
    <ActiveChips labels={labels} compact={presentation.layout === 'phone'} />
  </View>;
}
