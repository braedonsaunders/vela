import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, ScrollView, findNodeHandle, Text, TVFocusGuideView, View, useWindowDimensions, type HostInstance, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { msg, number, plural } from '@vela/core';
import { useVela } from '@vela/core/react';
import { shellHasLibraryTabs } from './navigation';
import { activeFilters, hasFilterControls, libraryTitleTotal, lockedFacet, tabSearchEnabled, toolbarPresentation, toolbarTabs } from './toolbar-model';
import { focusOn, type Focusable } from '../../escape';
import { RegisterSectionEntry } from '../../focus-boundary';
import { HomeHeaderDestination, RouteLayout } from '../../render-shared';
import { useHost, type WidgetProps } from '../../host';
import { guidedTvFocus, isTvFocus } from '../../tv-focus';
import { tvInterfaceMultiplier } from '../../tv-pixel-scale';
import { viewTag } from '../../view-tag';
import { useLook } from '../common/look';
import type { ComponentRef } from 'react';
import { TextField } from '../common/text-field';
import { tabOverflow, toolbarFrame } from './toolbar-layout';
import { Button, COMPACT_CHIP, control, controlText, useCompactControls } from './toolbar-controls';
import { anchorOf, ToolbarChoices, type Anchor } from '../common/choice-panel';
import { FiltersPanel, JumpPanel, SortPanel } from './filters';
import { activeJumpBucket, useJumpFocus } from './jump';
import { LibraryBackContext, LibraryTabChoiceContext, PinnedLibraryStrip } from './back';
import { CHAIN, ToolbarChainProvider, useChainLink, useToolbarChain } from './toolbar-chain';

/** The tab strip is its own scroll owner so large sets cannot squeeze the page. */
export function LibraryTabs({ atToolbar }: Partial<WidgetProps> & { atToolbar?: boolean } = {}) {
  const host = useHost();
  const page = host.env.library;
  if (page?.facetTitle) return <CollectionHeading compact={host.env.small} />;
  return <LibraryTabStrip tabs={toolbarTabs(page)} activeId={page?.tabId ?? page?.view}
    select={id => host.dispatch('libraryView', id)} atToolbar={atToolbar} />;
}

const noSubscription = () => () => undefined;

function useSelectedTab(enabled: boolean) {
  const region = useContext(LibraryBackContext);
  const pinned = useContext(PinnedLibraryStrip);
  const back = enabled && pinned ? region : null;
  const [destination, setDestination] = useState<ComponentRef<typeof Button> | null>(null);
  const unregister = useRef<() => void>(undefined);
  // Down from the shell's navigation goes to the open tab, not to whichever tab lies below.
  const enter = useContext(RegisterSectionEntry);
  const entry = enabled && isTvFocus() ? enter : null;
  const ref = useCallback((node: ComponentRef<typeof Button> | null) => {
    entry?.(node as Focusable | null);
    unregister.current?.();
    unregister.current = node ? back?.tab(node) : undefined;
    setDestination(node);
  }, [back, entry]);
  const returning = useSyncExternalStore(back?.subscribe ?? noSubscription, () => back?.returning());
  const returnDown = isTvFocus() && returning?.nativeNode ? findNodeHandle(returning.nativeNode as never) ?? undefined : undefined;
  return { ref, destination, returnDown };
}

type ViewChoice = { id: string; label: string };
type ViewChoices = { tabs: readonly ViewChoice[]; activeId?: string; select(id: string): void };

export function LibraryTabStrip({ tabs, activeId, select, atToolbar }: ViewChoices & { atToolbar?: boolean }) {
  const look = useLook();
  // The scroll clips what leaves it: the focus ring gets its room inside, and the row keeps its size and edge.
  const ringRoom = Math.ceil(5 * tvInterfaceMultiplier(useHost().viewport.tvInterfaceSize));
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const metrics = useRef({ x: 0, width: 0, content: 0 });
  const positions = useRef<Record<string, { x: number; width: number }>>({});
  const [overflow, setOverflow] = useState({ before: false, after: false });
  const selected = useSelectedTab(tabs.length > 1);
  const choice = useContext(LibraryTabChoiceContext);
  const section = useContext(HomeHeaderDestination);
  const sectionTag = guidedTvFocus() ? viewTag(section) : undefined;
  const update = () => {
    const { x, width, content } = metrics.current;
    setOverflow(old => {
      const next = tabOverflow(x, width, content);
      return old.before === next.before && old.after === next.after ? old : next;
    });
  };
  const scrollTo = (x: number, animated: boolean) => {
    metrics.current.x = Math.max(0, Math.min(metrics.current.content - metrics.current.width, x));
    strip.current?.scrollTo({ x: metrics.current.x, animated });
    update();
  };
  const reveal = (id: string | undefined, animated = false) => {
    const position = id && positions.current[id];
    if (position && metrics.current.width) scrollTo(position.x - (metrics.current.width - position.width) / 2, animated);
  };
  const wheel = Platform.OS === 'web' ? { onWheel: (event: { nativeEvent?: { deltaX?: number; deltaY?: number } }) => {
    const { deltaX = 0, deltaY = 0 } = event.nativeEvent ?? event as { deltaX?: number; deltaY?: number };
    const delta = Math.abs(deltaY) > Math.abs(deltaX) ? deltaY : deltaX;
    if (delta && metrics.current.content > metrics.current.width) scrollTo(metrics.current.x + delta, false);
  } } : {};
  useEffect(() => reveal(activeId), [activeId]);
  if (!tabs.length) return null;
  const content = <>
    <ScrollView ref={strip} horizontal testID="library-scrolling-tabs" showsHorizontalScrollIndicator={false}
      {...wheel} keyboardShouldPersistTaps="handled" accessibilityRole="tablist" accessibilityLabel={msg('library.views')}
      onLayout={event => { metrics.current.width = event.nativeEvent.layout.width; update(); reveal(activeId); }}
      onContentSizeChange={width => { metrics.current.content = width; update(); reveal(activeId); }}
      onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => { metrics.current.x = event.nativeEvent.contentOffset.x; update(); }}
      scrollEventThrottle={16} style={{ minWidth: 0, margin: -ringRoom }} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: ringRoom }}>
      {tabs.map((tab, index) => <Button key={tab.id} id={`vela-library-view-${tab.id}`} role="tab" singleLine label={tab.label}
        chain={{ key: `tab:${tab.id}`, rank: index }} ref={activeId === tab.id ? selected.ref : undefined}
        nextFocusDown={activeId === tab.id ? selected.returnDown : undefined} nextFocusUp={sectionTag}
        onLayout={event => {
          positions.current[tab.id] = event.nativeEvent.layout;
          if (activeId === tab.id) reveal(tab.id);
        }}
        preferred={activeId === tab.id && choice?.takes(tab.id)} onBlur={() => choice?.left(tab.id)}
        onFocus={() => reveal(tab.id, true)} selected={activeId === tab.id}
        onPress={() => { choice?.choose(tab.id); select(tab.id); }} />)}
    </ScrollView>
    {(['left', 'right'] as const).map(edge => overflow[edge === 'left' ? 'before' : 'after'] && (
      <LinearGradient key={edge} testID={`library-tabs-fade-${edge}`} pointerEvents="none" colors={['transparent', look.ui.page]}
        start={{ x: edge === 'left' ? 1 : 0, y: 0.5 }} end={{ x: edge === 'left' ? 0 : 1, y: 0.5 }}
        style={{ position: 'absolute', [edge]: -ringRoom, top: 0, bottom: 0, width: 24 + ringRoom }} />
    ))}
  </>;
  const style = { position: 'relative', minWidth: 0, flexShrink: 1 } as const;
  return isTvFocus() && !atToolbar ? <TVFocusGuideView autoFocus destinations={selected.destination ? [selected.destination] : undefined} style={[style, { flexGrow: 1 }]}>{content}</TVFocusGuideView>
    : <View style={style}>{content}</View>;
}

function ViewMenu({ tabs, activeId, select, iconOnly }: ViewChoices & { iconOnly: boolean }) {
  const [open, setOpen] = useState<{ anchor?: Anchor }>();
  const selected = useSelectedTab(tabs.length > 1);
  const label = tabs.find(tab => tab.id === activeId)?.label ?? msg('library.views');
  if (!tabs.length) return null;
  return <>
    <Button ref={selected.ref} chain={{ key: 'views', rank: 0 }} nextFocusDown={selected.returnDown}
      testID="library-view-menu" singleLine label={label} trailing={iconOnly ? undefined : 'down-chevron'}
      icon={iconOnly ? 'down-chevron' : undefined} iconOnly={iconOnly} expanded={!!open}
      onPress={() => anchorOf(selected.destination, anchor => setOpen({ anchor }))} />
    {open && <ToolbarChoices title={msg('library.views')} anchor={open.anchor} items={tabs} selected={activeId}
      onClose={() => setOpen(undefined)} onChoose={id => { setOpen(undefined); select(id); }} />}
  </>;
}

/** An opened collection: back to the tab it was opened from, and its title, on one row. */
function CollectionHeading({ compact }: { compact?: boolean }) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const tab = toolbarTabs(page).find(candidate => candidate.id === page?.tabId);
  const back = tab?.label ?? msg('library.view.collections');
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0, flexShrink: 1 }}>
    <Button icon="back" singleLine iconOnly={compact} label={back} accessibilityLabel={msg('library.backTo', { tab: back })} chain={{ key: 'tab:back', rank: 0 }} onPress={() => host.dispatch('libraryView', page?.tabId ?? 'collections')} />
    <Text accessibilityRole="header" aria-level={2} numberOfLines={1} style={[look.text({ 'font-size': '20px', 'font-weight': '650' }), { flexShrink: 1, minWidth: 0 }]}>{page?.facetTitle}</Text>
  </View>;
}

/** Names for the facet values in force, from the server's facet pages. */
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
      }).catch(() => {}); // The Filters panel offers its own retry; filters still clear by ID.
    }
    return () => { active = false; };
  }, [store, model?.id, model?.canSearch, selectedKey, tab]);
  const add = (field: string, values: Record<string, string>) => setLabels(previous => ({ ...previous, [field]: { ...previous[field], ...values } }));
  return [labels, add] as const;
}

const noLetters = () => false;
const noLetterSubscription = () => () => {};

type Open = { panel: 'filters' | 'sort' | 'jump'; anchor?: Anchor } | undefined;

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

/** One row in either mode. The compact search editor replaces its contents in place. */
export function LibraryToolbar(props: WidgetProps) {
  return <LibraryToolbarFrame ctx={props.ctx} includeViews />;
}

export function LibraryFacets(props: Partial<WidgetProps> = {}) {
  const host = useHost();
  if (!host.env.library?.model?.canSearch) return null;
  return <LibraryToolbarFrame ctx={props.ctx ?? { index: 0 }} includeViews={false} />;
}

function LibraryToolbarFrame({ ctx, includeViews }: { ctx: WidgetProps['ctx']; includeViews: boolean }) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const route = useContext(RouteLayout);
  const toolbar = useCallback((view: HostInstance | null) => {
    if (!route || !includeViews) return;
    route.toolbar = view ?? undefined;
    route.scrolled();
  }, [route, includeViews]);
  const [width, setWidth] = useState(0);
  const [lastControl, setLastControl] = useState<HostInstance>();
  const rememberControl = useCallback((node: unknown) => setLastControl(node as HostInstance | undefined), []);
  const chain = useToolbarChain(rememberControl);
  const { fontScale } = useWindowDimensions();
  const unit = look.px(100) / 100;
  const presentation = toolbarPresentation(width || host.viewport.width, unit, fontScale);
  const tabsInShell = host.env.small && shellHasLibraryTabs(host.doc.document.slots?.shell);
  const hasViews = includeViews && (!tabsInShell || !!page?.facetTitle);
  const browse = !includeViews || (page?.view ?? 'library') === 'library';
  const tab = page?.model?.tabs?.find(candidate => candidate.id === page?.tabId);
  const search = browse ? page?.model?.canSearch : tabSearchEnabled(tab);
  if (!hasViews && !browse && !search && !page?.liveFilters?.length) return null;
  const row = <LibraryToolbarRow key={`${page?.model?.id}:${page?.tabId ?? page?.view}:${page?.facetTitle ?? ''}`}
    ctx={ctx} hasViews={hasViews} browse={browse} search={!!search} presentation={presentation} />;
  return <ToolbarChainProvider value={chain}>
    <View ref={toolbar} onLayout={event => { setWidth(event.nativeEvent.layout.width); route?.scrolled(); }} collapsable={false}
      testID="library-toolbar" accessibilityRole="toolbar" accessibilityLabel={msg('library.toolbar')} style={toolbarFrame(unit)}>
      {isTvFocus() ? <TVFocusGuideView autoFocus destinations={lastControl ? [lastControl] : undefined}>{row}</TVFocusGuideView> : row}
    </View>
  </ToolbarChainProvider>;
}

function LibraryToolbarRow({ ctx, hasViews, browse, search, presentation: { compact, menu, iconOnly, inlineSearch, countInSearch } }: {
  ctx: WidgetProps['ctx']; hasViews: boolean; browse: boolean; search: boolean;
  presentation: ReturnType<typeof toolbarPresentation>;
}) {
  const host = useHost();
  const look = useLook();
  const phoneControls = useCompactControls();
  const page = host.env.library;
  const model = page?.model;
  const tab = model?.tabs?.find(candidate => candidate.id === page?.tabId);
  const { fontScale } = useWindowDimensions();
  const [searchOpen, setSearchOpen] = useState(false);
  const focusSearchButton = useRef(false);
  const searchButton = useRef<ComponentRef<typeof Button>>(null);
  const editor = useRef<ComponentRef<typeof TextField>>(null);
  const editing = !inlineSearch && searchOpen && search;
  const wideField = editing || menu || !hasViews;
  const query = (browse ? model?.query : page?.tabQuery) ?? '';
  const [draft, setDraft] = useState(query);
  useEffect(() => setDraft(query), [query]);
  useEffect(() => {
    if (!search || (browse ? draft : draft.trim()) === query) return;
    const timer = setTimeout(() => host.dispatch('libraryFilter', `${browse ? 'query' : 'tabQuery'}|${draft}`), 350);
    return () => clearTimeout(timer);
  }, [browse, draft, query, search, host.dispatch]);
  useEffect(() => {
    if (editing) editor.current?.focus();
    else if (focusSearchButton.current) {
      focusSearchButton.current = false;
      if (searchButton.current) focusOn(searchButton.current);
    }
  }, [editing]);

  const fieldLink = useChainLink('search-field', CHAIN.search);
  const count = browse ? libraryTitleTotal(page, host.env.load) : undefined;
  const countString = model?.media === 'photo'
    ? tab?.level === 'album' ? 'media.count.albums' : 'gallery.photoCount'
    : 'library.count';
  const total = count === undefined ? undefined : msg(`${countString}.${plural(count)}`, { count: number(count) });
  const placeholder = browse ? msg('library.search') : tab?.searchPlaceholder || msg('library.searchTab', { tab: tab?.label ?? '' });
  const fieldText = look.text(controlText);
  const controlHeight = Number(look.box(control).height) || look.px(44);
  const fieldHeight = Math.max(phoneControls ? COMPACT_CHIP : controlHeight, Math.ceil((Number(fieldText.fontSize) || 16) * fontScale * 1.25));
  const height = Math.max(phoneControls ? 44 : 0, search ? fieldHeight : controlHeight);
  const field = <TextField ref={editor} testID="library-search-field" accessibilityLabel={placeholder}
    accessibilityHint={compact ? total : undefined} placeholder={!compact ? placeholder : total && countInSearch ? msg('library.searchWithCount', { count: total }) : browse ? msg('ui.search') : placeholder}
    placeholderTextColor={look.ui.inkSecondary} value={draft} maxLength={browse ? undefined : 100} onChangeText={setDraft}
    entryRef={fieldLink.ref} onFocus={fieldLink.focused} nextFocusLeft={fieldLink.nextFocusLeft} nextFocusRight={fieldLink.nextFocusRight}
    frameStyle={[look.box({ ...control, width: wideField ? 'auto' : '180px' }),
      { flexGrow: wideField ? 1 : 0, flexShrink: 1, minWidth: 0, height: fieldHeight }, wideField && { flexBasis: 0 }]}
    style={fieldText} />;
  const lead = hasViews && (page?.facetTitle ? <CollectionHeading compact={menu} />
    : menu ? <ViewMenu tabs={toolbarTabs(page)} activeId={page?.tabId ?? page?.view} iconOnly={iconOnly}
      select={id => host.dispatch('libraryView', id)} /> : <LibraryTabs atToolbar />);
  return <View style={{ flexDirection: 'row', alignItems: 'center', minWidth: 0, minHeight: height, gap: compact ? 8 : 12 }}>
    {editing ? <>
      {field}
      <Button chain={{ key: 'search-close', rank: CHAIN.close }} icon="close" iconOnly label={msg('library.closeSearch')}
        testID="library-search-close" singleLine onPress={() => { focusSearchButton.current = true; setSearchOpen(false); }} />
    </> : <>
      {lead && <View style={{ flexShrink: 1, flexGrow: menu ? 0 : 1, maxWidth: menu && search ? '46%' : undefined, minWidth: 0, flexDirection: 'row' }}>{lead}</View>}
      {search && (!inlineSearch
        ? <Button ref={searchButton} chain={{ key: 'search-button', rank: CHAIN.search }} testID="library-search-open"
          icon="search" iconOnly label={placeholder} selected={!!(draft || query)} expanded={false}
          accessibilityLabel={draft || query ? msg('library.searchActive', { search: placeholder, query: draft || query }) : placeholder}
          onPress={() => setSearchOpen(true)} />
        : field)}
      {browse ? <BrowseControls ctx={ctx} compact={compact} /> : page?.view === 'live' && <LiveFilters compact={compact} />}
      {!compact && !!total && <Text accessibilityLiveRegion="polite" numberOfLines={1}
        style={[look.text({ color: '$ui.inkSecondary', 'font-size': '$ui.controlFontSize', 'font-weight': '500' }),
          { flexShrink: 1, minWidth: 0, maxWidth: look.px(140) }]}>{total}</Text>}
    </>}
  </View>;
}

/** Browse actions, with Jump available from Sort at compact widths. */
function BrowseControls({ ctx, compact }: { ctx: WidgetProps['ctx']; compact: boolean }) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const model = page?.model;
  const [labels, addLabels] = useFacetLabels();
  const [open, setOpen] = useState<Open>();
  const filtersButton = useRef<ComponentRef<typeof Button>>(null);
  const sortButton = useRef<ComponentRef<typeof Button>>(null);
  const jumpButton = useRef<ComponentRef<typeof Button>>(null);
  const layout = useContext(RouteLayout);
  const lettersShown = useSyncExternalStore(layout?.lettersShown.listen ?? noLetterSubscription, layout?.lettersShown.get ?? noLetters);
  const jumpFocus = useJumpFocus(page, layout);
  if (!model) return null;
  const locked = lockedFacet(page);
  const active = activeFilters(model, labels, locked).length;
  const sort = model.sorts.find(candidate => candidate.id === model.sort);
  const direction = model.direction === 'asc' ? msg('library.ascending') : msg('library.descending');
  const sortLabel = sort ? `${sort.label} ${sort.directions.length === 2 ? model.direction === 'asc' ? '↑' : '↓' : ''}`.trim() : msg('library.sort');
  const filtersLabel = active ? msg('library.filtersActive', { count: active }) : msg('library.filters');
  const jumpBuckets = page?.jumpBuckets;
  const activeJump = activeJumpBucket(jumpBuckets, page?.jumpStart);
  const showJumpInSort = compact && !!jumpBuckets?.length;
  const openJump = (anchor?: Anchor) => {
    jumpFocus.cancel();
    setOpen({ panel: 'jump', anchor });
  };
  return <>
    {(active > 0 || hasFilterControls(model, locked)) && <View style={{ flexShrink: 0 }}>
      <Button ref={filtersButton} chain={{ key: 'filters', rank: CHAIN.filters }} testID="library-filters" icon="filter" iconOnly={compact}
        singleLine label={msg('library.filters')} accessibilityLabel={filtersLabel} badge={active} selected={active > 0}
        expanded={open?.panel === 'filters'} onPress={() => anchorOf(filtersButton.current, anchor => setOpen({ panel: 'filters', anchor }))} />
    </View>}
    {(model.sorts.length > 1 || showJumpInSort) && <View style={{ flexShrink: compact ? 0 : 1, minWidth: 0 }}>
      <Button ref={sortButton} chain={{ key: 'sort', rank: CHAIN.sort }} testID="library-sort" icon="sort" iconOnly={compact}
        singleLine label={sortLabel} accessibilityLabel={msg('library.sortSummary', { sort: sort?.label ?? '', direction })}
        expanded={open?.panel === 'sort'} onPress={() => anchorOf(sortButton.current, anchor => setOpen({ panel: 'sort', anchor }))} />
    </View>}
    {!compact && !!jumpBuckets?.length && (lettersShown
      ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ opacity: 0 }}>
        <Button testID="library-jump-slot" singleLine disabled focusable={false} label={activeJump?.label ?? msg('library.jump')} onPress={() => {}} />
      </View>
      : <Button ref={jumpButton} chain={{ key: 'jump', rank: CHAIN.jump }} testID="library-jump" singleLine label={activeJump?.label ?? msg('library.jump')}
        accessibilityLabel={activeJump ? msg('library.jumpActive', { letter: activeJump.label }) : msg('library.jumpLabel')}
        selected={!!activeJump} expanded={open?.panel === 'jump'}
        onPress={() => anchorOf(jumpButton.current, openJump)} />)}
    {open?.panel === 'filters' && <FiltersPanel ctx={ctx} anchor={open.anchor} labels={labels} onLabels={addLabels} onClose={() => setOpen(undefined)} />}
    {open?.panel === 'sort' && <SortPanel model={model} anchor={open.anchor} onClose={() => setOpen(undefined)}
      onJump={showJumpInSort ? () => openJump(open.anchor) : undefined} />}
    {open?.panel === 'jump' && <JumpPanel anchor={open.anchor} onClose={() => setOpen(undefined)} onJump={jumpFocus.focusAfterJump} />}
  </>;
}

function LiveFilters({ compact }: { compact: boolean }) {
  const host = useHost();
  const page = host.env.library;
  const button = useRef<ComponentRef<typeof Button>>(null);
  const [open, setOpen] = useState<{ anchor?: Anchor }>();
  const items = page?.liveFilters?.map(filter => ({ id: filter.key, label: filter.label }));
  const selected = page?.liveFilter;
  const filter = (id: string) => host.dispatch('libraryFilter', `liveFilter|${id === selected ? '' : id}`);
  if (!items?.length) return null;
  return <>
    <Button ref={button} chain={{ key: 'live-filters', rank: CHAIN.filters }} testID="library-live-filters"
      label={msg('library.filters')} accessibilityLabel={selected ? msg('library.filtersActive', { count: 1 }) : undefined}
      icon="filter" iconOnly={compact} singleLine selected={!!selected} badge={selected ? 1 : 0} expanded={!!open}
      onPress={() => anchorOf(button.current, anchor => setOpen({ anchor }))} />
    {open && <ToolbarChoices title={msg('library.filters')} anchor={open.anchor} items={items} selected={selected}
      onChoose={filter} onClose={() => setOpen(undefined)} clear={selected ? () => filter('') : undefined} />}
  </>;
}
