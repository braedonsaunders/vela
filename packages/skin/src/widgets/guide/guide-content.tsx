import { SidewaysGuideMenu } from './shell-menu';
import { useGuideClockEpoch } from './clock';
import { NativeGuideGrid } from './native-grid';
import { nativeTvPaintedRow } from './native-data';
import { documentScale } from '../../css';
import { guideSelection } from './diagnostics';
import { GuideFocusScope, GuideToolbar, useGuideLightweight } from './focus';
import { programmeSelection } from './selection';
import { guideAiringSuccessor, guideHeroSelection, guidePageSelection, type GuideDetailsSelection, type GuidePlaybackPlace } from './focus-selection';
import { hasFlowHeader } from '../../resolve/inherit';
import { PageHeaderBottom, usePageTop } from '../../page-header';
// The channel guide as an app (widget `guide`, and the Live TV route): a half-height header with
// the selected programme beside the live preview tile, a toolbar of days, time and filters, the
// owner's named Guides, then the EPG grid scrolling inside its panel. Phones open on the On now
// list and switch to the grid. Its look comes from the document's `ui` block.
import { memo, useContext, useMemo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Dimensions, Platform, StyleSheet, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { guideModelTrace, guideScaleOf, viewerGuideView, msg, type GuideScale, type GuideChannel, type GuideModel, type GuideProgramme } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { HostContext, useHost, type WidgetProps } from '../../host';
import { hasBackPressPhases, isTvFocus, isTvFormFactor, systemTvFocus } from '../../tv-focus';
import { sameGuidePreview, type LiveController, type LiveView } from './controller';
import { ChannelSearchField, DayChips, DayMenu, FilterMenu, GuideChoiceButton, IconButton, NowChip, PHONE_CONTROL, Segments, TouchGuideToolbar, channelFilterOptions, filterLabel } from './controls-bar';
import { indexGuideChannelSearch, searchGuideChannelIndex, gutter, keeps, programmeAt, keptGuideRows, rowHeight, wideGuideSearchControls, type ChannelFilter } from './geometry';
import { guideHeaderLayout } from './preview-layout';
import { GuideGrid, type GridHandle, type GridProps } from './grid';
import { guideFavouriteRows, guideGroupRows, projectedGuideGroup, guideClockChannel, guideClockEpoch, guideClockProgramme, guideClockRows, guideRowById, guideRowIndex, guideRowsBasis, restoredGuideRow } from '@vela/core';
import { GuideTile, GuideTileTargets } from './header-tile';
import { createTileFocus, type TileView } from './tile';
import { GuideHero, GuideProgrammeDetails } from './hero';
import { RecordingsContext } from './recording';
import { useGuideReminderWindow, useReminderAction } from './reminder-button';
import { useGuideCovered, useGuideInForeground, useLiveContext, useLiveTile, useLiveView } from './live';
import { useGuideLook, type GuideLook } from './look';
import { NowList } from './now-list';
import { GuideStatus } from './status';
import { tenFootUnit, tvInterfaceMultiplier } from '../../tv-pixel-scale';
import { guideDayStart, guideGridVisit, guideHandOffKey, guidePageDay, guideProgrammeLanding, guideRenderView, type GuideFocus, type GuideGridVisit } from './timeline';
import { focusShellNavigation, useGuideTopRequest } from './top';
import { notePress } from '../../escape';
import { PhoneGuidePreviewSlot, usePhoneGuidePicture } from './phone-picture';
import { guideReturnClock } from './return-time';
import { phoneGuideTap, selectTunesPreview, type PhoneGuideActivation } from './phone-activation';
import { guideHeaderSpace, guidePhoneOrientation, GUIDE_PREVIEW_GAP, phoneGuideActions, phoneGuideSidebar, TOUCH_GUIDE_HEADER_ESTIMATE, TV_GUIDE_HEADER_ESTIMATE } from './phone-layout';
import { TvLivePanel } from './tv-panel';
import { tvProgrammeOptions } from './tv-programme-options';
import { TvGuideSettings, TvGuideViewport } from './tv-guide-settings';
import { TvGuideGroups, useTvGuidePanels } from './tv-guide-panels';
import { GUIDE_GROUP_TRIGGER, GuideGroupPanel, useGuideGroupPanel } from './group-panel';

export type { GuideFocus } from './timeline';

export function GuideWidget({ params }: WidgetProps) {
  return <Guide layout={params.layout === 'cinematic' ? 'cinematic' : undefined} />;
}

interface GuideProps {
  focus?: GuideFocus;
  layout?: 'cinematic';
  active?: boolean;
  onGridBack?(): void;
  canvasScale?: number;
}

export const Guide = memo(function Guide({ active = true, ...props }: GuideProps) {
  const host = useHost();
  const barBottom = usePageTop(host);
  const [area, setArea] = useState({ width: host.viewport.width, height: host.viewport.height });
  // The guide's authored geometry is a 1080-point TV canvas. Density-scaled TV canvases (such as
  // 540-point dp) scale the whole widget, including grid measurements and focus.
  const { width, height, tvInterfaceSize } = host.viewport;
  const scale = tvInterfaceSize === undefined ? 1
    : isTvFocus() ? tenFootUnit(width, height, tvInterfaceSize) : tvInterfaceMultiplier(tvInterfaceSize);
  const scaledHost = useMemo(() => tvInterfaceSize === undefined ? host : ({
    ...host, viewport: { ...host.viewport,
      headerTop: (host.viewport.headerTop ?? host.viewport.insets.top) / scale, width: area.width / scale, height: area.height / scale, pxScale: documentScale(host.viewport) / scale },
  }), [host, area, scale, tvInterfaceSize]);
  if (tvInterfaceSize === undefined) return <GuideContent {...props} active={active} />;
  const { viewport } = scaledHost;
  return (
    <View style={{ flex: 1, overflow: 'hidden' }} onLayout={event => {
      const { width, height } = event.nativeEvent.layout;
      setArea(old => old.width === width && old.height === height ? old : { width, height });
    }}>
      <View style={{ width: viewport.width, height: viewport.height, transform: [{ scale }], transformOrigin: 'top left' }}>
        <HostContext.Provider value={scaledHost}>
          <PageHeaderBottom.Provider value={barBottom / scale}>
            <GuideContent {...props} active={active} canvasScale={scale} />
          </PageHeaderBottom.Provider>
        </HostContext.Provider>
      </View>
    </View>
  );
});

function GuideContent({ active, ...props }: GuideProps & { active: boolean }) {
  useLayoutEffect(() => {
    if (active) guideModelTrace('route shown');
  }, [active]);
  const { viewport } = useHost();
  const look = useGuideLook();
  const live = useLiveContext();
  const controller = live?.controller;
  useLayoutEffect(() => { if (active) controller?.setGuideWidth(viewport.width); }, [active, controller, viewport.width]);
  const nativeChrome = live?.GuideSurface?.rowBudgetMs !== undefined && !props.focus;
  const current = useLiveView(active, nativeChrome, nativeChrome && live?.GuideSurface?.retainWhileCovered === true);
  const retained = useDeferredValue(current);
  // The mounted grid can continue to navigate its existing listings while
  // the next response renders. Opening and the full-screen handoff are urgent.
  const staged = active && props.focus ? controller?.programmeGuideFrame(props.focus) : undefined;
  const view = staged ? { ...current, guide: staged, day: staged.day }
    : props.focus || nativeChrome && live?.GuideSurface?.retainWhileCovered ? current : guideRenderView(current, retained);
  if (!live) return <GuideStatus look={look} text={msg('ui.loadingTheGuide')} sectionEntry={active} busy />;
  if (!view.guide) {
    if (view.load === 'failed') {
      return (
        <GuideStatus
          look={look}
          text={msg('ui.theGuideCouldnTBeLoadedCheckYourConnection')}
          sectionEntry={active}
          onRetry={() => live.controller.retry()}
        />
      );
    }
    return <GuideStatus look={look} text={msg('ui.loadingTheGuide')} sectionEntry={active} busy />;
  }
  return <GuidePage look={look} model={view.guide} view={view} tile={current.tile} controller={live.controller} {...props} active={active} />;
}

interface PageProps extends GuideProps {
  look: GuideLook;
  model: GuideModel;
  view: LiveView;
  tile: TileView;
  controller: LiveController;
  active: boolean;
}

const GuidePage = memo(function GuidePage({ look, model, view, tile, controller, focus, layout, active, onGridBack, canvasScale = 1 }: PageProps) {
  const host = useHost();
  const Surface = useLiveContext()?.GuideSurface;
  const { viewport, env, doc } = host;
  const barBottom = usePageTop(host);
  const small = viewport.width < 640;
  const landscape = env.landscapePhone === true;
  const orientation = guidePhoneOrientation(env, Dimensions.get('screen'));
  const sideways = orientation === 'sideways';
  const shellMenu = useContext(SidewaysGuideMenu);
  const phone = small && !landscape;
  const phonePicture = usePhoneGuidePicture();
  const phoneLayout = env.phoneLayout === true;
  const previewEnabled = !sideways && phoneLayout && controller.guidePreviewEnabled;
  const sidebar = !sideways && phoneLayout && phoneGuideSidebar(landscape, viewport.height - barBottom - viewport.insets.bottom);
  const compactPhone = phoneLayout && sidebar;
  const tvHeader = isTvFormFactor();
  const touchGuide = !tvHeader && host.primaryInput === 'touch' && !Platform.isTV;
  const tvPromote = tvHeader && hasBackPressPhases();
  const sharedPicture = !!phonePicture && (touchGuide || phoneLayout || tvPromote || phonePicture.supportsPreviewPiP);
  const [tileFocus] = useState(createTileFocus);
  const remoteTile = sharedPicture && tvHeader ? tileFocus : undefined;
  const touchHeader = !sideways && touchGuide && !phone && !sidebar;
  const fittedHeader = touchHeader || tvHeader;
  const horizontalPreview = !sideways && !touchHeader && (landscape || sidebar);
  const fixedPreview = previewEnabled;
  const still = env.still;
  const side = Math.max(gutter(small, viewport.width), viewport.insets.left, viewport.insets.right);
  const touchToolbar = sideways || touchGuide && !phone && viewport.width - 2 * side >= 420;
  const rawListingRows = guideClockRows(model);
  const [favouriteChoices, setFavouriteChoices] = useState(() => controller.readGuideFavourites());
  useEffect(() => setFavouriteChoices(controller.readGuideFavourites()), [controller]);
  const listingRows = useMemo(() => tvHeader ? guideFavouriteRows(rawListingRows, favouriteChoices) : rawListingRows,
    [tvHeader, rawListingRows, favouriteChoices]);
  const liveEpoch = useGuideClockEpoch(active);
  // The guide's clock stands while no guide is on show, and a page draws once before it runs again. What the
  // page opens on is taken then, so it is taken at the time it is.
  const [openedAt, setOpenedAt] = useState(() => controller.clockNow());
  const shownEpoch = liveEpoch ?? guideClockEpoch(model);
  const epoch = shownEpoch === undefined ? undefined : Math.max(shownEpoch, openedAt);
  const handOff = focus?.channelId ? focus : undefined;
  const handOffKey = useMemo(() => guideHandOffKey(handOff), [handOff]);
  const [selection, setSelection] = useState<{
    key: string; ordinary: GuideDetailsSelection; handed?: GuideDetailsSelection;
  }>(() => {
    const original = guideRowById(listingRows, view.tunedId) ?? listingRows[0];
    const channel = original && guideClockChannel(original, epoch);
    return { key: handOffKey, ordinary: { channel: channel?.id ?? '', programme: channel?.nowId ?? '' } };
  });
  // Section history can change the destination on this same mounted page.
  const sameHandOff = selection.key === handOffKey;
  const selected = guidePageSelection(selection.ordinary, sameHandOff ? selection.handed : undefined, handOff);
  const setSelected = useCallback((next: GuideDetailsSelection) => {
    setSelection(old => {
      if (old.key !== handOffKey) return old;
      const previous = handOffKey ? old.handed : old.ordinary;
      if (previous && previous.channel === next.channel && previous.programme === next.programme &&
        previous.snapshot !== undefined && previous.snapshot?.at === next.snapshot?.at) return old;
      return handOffKey ? { ...old, handed: next } : { ...old, ordinary: next };
    });
  }, [handOffKey]);
  // The guide opens on this viewer's remembered zoom, filter and named Guide for this server
  // (through the live controller; defaults when they have none). A pick is saved when it is made.
  const [filter, setFilterState] = useState<ChannelFilter>(() => controller.guideView.filter as ChannelFilter);
  const [tab, setTabState] = useState(() => controller.guideView.tab);
  // A phone opens on what is on now; a programme handed over with its time is only in the listings.
  const handedTime = !!handOff && handOff.minute >= 0;
  if (!sameHandOff) setSelection({ key: handOffKey, ordinary: selection.ordinary });
  const guideScale = useVelaState(state => guideScaleOf(viewerGuideView(state)));
  const normalTv = tvHeader && (viewport.tvInterfaceSize === undefined || viewport.tvInterfaceSize === 'normal');
  const [choiceTouched, setChoiceTouched] = useState(false);
  const [channelQuery, setChannelQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const heldController = useRef(controller);
  useEffect(() => {
    if (heldController.current === controller) return;
    heldController.current = controller;
    const remembered = controller.guideView;
    setFilterState(remembered.filter as ChannelFilter);
    setTabState(remembered.tab);
    setChoiceTouched(false);
    setChannelQuery('');
    setSearchOpen(false);
  }, [controller]);
  const setFilter = useCallback((next: ChannelFilter) => {
    setChoiceTouched(true); setFilterState(next); controller.setGuideView({ filter: next });
  }, [controller]);
  const setTab = useCallback((next: string) => {
    setChoiceTouched(true); setTabState(next); controller.setGuideView({ tab: next });
  }, [controller]);
  const [expanded, setExpanded] = useState(false);
  const hiddenTouchPreview = expanded && touchGuide && sharedPicture;
  // Expanding changes the viewport, not the channel. The next focus move or tune can take over.
  const keepPreviewChannel = useRef(false);
  const toggleExpanded = () => {
    if (touchGuide && !expanded) keepPreviewChannel.current = true;
    setExpanded(!expanded);
  };
  const [dayReveal, setDayReveal] = useState(0);
  const grid = useRef<GridHandle>(null);
  /** Counts the times the grid opens afresh in a guide that stays mounted. */
  const [opening, setOpening] = useState(0);
  const [gridVisit, setGridVisit] = useState<GuideGridVisit>(() => guideGridVisit(undefined, opening, handOffKey, handedTime));
  const visitState = guideGridVisit(gridVisit, opening, handOffKey, handedTime);
  // Keep the same grid on the way back to portrait once the sideways guide has opened it.
  const shownVisit = sideways && visitState.mode !== 'guide' ? { ...visitState, mode: 'guide' as const } : visitState;
  if (shownVisit !== gridVisit) setGridVisit(shownVisit);
  const mode = shownVisit.mode;
  const setMode = (next: GuideGridVisit['mode']) => setGridVisit(old => ({ ...old, mode: next }));
  const nowList = useRef<{ toTop(): void }>(null);
  const visible = active && (Surface?.retainWhileCovered || !tile.fullscreen);
  // Always leave a strip of guide to tap for closing.
  const tvGroups = useTvGuidePanels(visible, grid);
  const panelOpen = tvGroups.open || tvGroups.options;
  const [details, setDetails] = useState<{ channel: GuideChannel; programme: GuideProgramme }>();
  const showDetails = useCallback((channel: GuideChannel, programme: GuideProgramme) => {
    setDetails({ channel, programme });
  }, []);
  useEffect(() => { if (!sideways || !active) setDetails(undefined); }, [sideways, active]);
  const [optionPick, setOptionPick] = useState<{ channel: GuideChannel; programme: GuideProgramme }>();
  const showProgrammeOptions = useCallback((channel: GuideChannel, programme: GuideProgramme) => {
    setOptionPick({ channel, programme });
    tvGroups.showOptions();
  }, [tvGroups.showOptions]);
  const [previewMode, setPreviewMode] = useState(() => controller.guidePreviewMode);
  const tvPreview = previewMode !== 'off';
  const [favouritesFirst, setFavouritesFirst] = useState(() => controller.guideFavouritesFirst);
  const groupWidth = Math.min(420, viewport.width - 56);
  const [groupSerial, setGroupSerial] = useState(0);
  const groupChoices = useMemo(() => Surface?.nativeGroups ? channelFilterOptions(model.groups)
    .map(({ value, label }) => ({ id: value, label })) : [], [Surface?.nativeGroups, model.groups]);
  const guideChoices = useMemo(() => [{ id: '', label: msg('live.allChannels') },
    ...model.guides.map(guide => ({ id: guide.id, label: guide.name }))], [model.guides]);
  const returnFromPlayback = useRef<GuidePlaybackPlace | null>(null);

  const resetOpening = () => {
    if (handOff) return false;
    returnFromPlayback.current = null;
    controller.chooseDay(0);
    const now = controller.clockNow();
    setOpenedAt(now);
    const channel = guideRowById(listingRows, controller.view().tunedId);
    if (channel) setSelected({ channel: channel.id, programme: guideClockChannel(channel, now).nowId });
    setOpening(count => count + 1);
    return true;
  };
  const landOpening = () => {
    if (controller.takeGuideWatchPlace()) {
      returnFromPlayback.current = null;
      return true;
    }
    return controller.takeGuideOpening() && resetOpening();
  };
  useLayoutEffect(() => {
    if (orientation !== 'upright' || !visible || !controller.takeUprightGuideOpening()) return;
    setMode('now');
    setExpanded(false);
    resetOpening();
  }, [orientation, visible, controller, tile.fullscreen]);

  const tabOn = model.guides.some(g => g.id === tab) ? tab : '';
  // Retained pages share the controller. Keep the ordinary day while a Search visit borrows it.
  const visit = useRef<{ controller: LiveController; key: string; active: boolean; day?: number; ordinaryDay?: number }>(
    { controller, key: handOffKey, active: false },
  );
  const sameController = visit.current.controller === controller;
  const sameVisit = sameController && visit.current.key === handOffKey;
  const entering = !visit.current.active || !sameVisit;
  const ordinaryDay = sameController ? visit.current.ordinaryDay : undefined;
  const keptDay = sameVisit ? visit.current.day : handOff ? undefined : ordinaryDay;
  const pageDay = guidePageDay(entering, view.day, keptDay, handOff?.day);
  useLayoutEffect(() => {
    if (!active) { visit.current.active = false; return; }
    const shown = controller.view().day;
    const day = entering ? pageDay : shown;
    visit.current = { controller, key: handOffKey, active, day, ordinaryDay: handOffKey ? ordinaryDay : day };
    if (!(handOff && entering && controller.adoptProgrammeGuide(handOff)) && day !== shown) controller.chooseDay(day);
    // Keep the mounted grid while the ordinary day is restored after Search.
    if (sameController && !sameVisit && !handOffKey && day !== model.day) {
      if (day === 0) grid.current?.jumpNow();
      else grid.current?.jumpDay(day);
    }
  }, [active, controller, entering, handOff, handOffKey, model.day, ordinaryDay, pageDay, sameController, sameVisit, view.day]);
  const handOffDay = handOff?.day ?? 0;
  const handOffOffset = handedTime ? guideDayStart(model, handOffDay) : 0;
  // A remembered filter that matches nothing (no favourites left, a named Guide that is gone)
  // opens on All channels instead of an empty guide; the stored choice is kept as it is.
  const lineupBase = guideRowsBasis(listingRows)?.base ?? listingRows;
  const tvGroupIndex = useMemo(() => tvHeader ? guideGroupRows(lineupBase, tabOn, favouritesFirst ? undefined : model.tuneOrder) : undefined, [lineupBase, tabOn, tvHeader, favouritesFirst, model.tuneOrder]);
  const rowsForGroup = (group: ChannelFilter) => projectedGuideGroup(listingRows, tabOn, group, tvGroupIndex);
  const { rows: committedRows, fallsBack, pinned } = useMemo(() => {
    const kept = tvGroupIndex && filter !== 'listed' ? rowsForGroup(filter) : keptGuideRows(listingRows, filter, tabOn);
    const fallsBack = !choiceTouched && !kept.length;
    const pinned = handOff && !fallsBack && guideRowIndex(kept, handOff.channelId) < 0 ? handOff.channelId : undefined;
    return {
      pinned,
      fallsBack: fallsBack || kept === listingRows,
      rows: fallsBack ? listingRows : pinned ? listingRows.filter(c => keeps(c, filter, tabOn) || c.id === pinned) : kept,
    };
  }, [listingRows, filter, tabOn, handOff?.channelId, choiceTouched, tvGroupIndex]);
  const filteredBaseRows = useMemo(() => tvGroups.filter !== undefined && tvGroups.filter !== 'listed'
    ? rowsForGroup(tvGroups.filter) : committedRows, [tvGroups.filter, listingRows, tabOn, tvGroupIndex, committedRows]);
  const channelSearchActive = !!channelQuery.trim();
  const guideSearchIndex = useMemo(() => channelSearchActive
    ? indexGuideChannelSearch(filteredBaseRows, model.guides) : undefined,
  [filteredBaseRows, model.guides, channelSearchActive]);
  const rows = useMemo(() => channelSearchActive && guideSearchIndex
    ? searchGuideChannelIndex(guideSearchIndex, channelQuery) : filteredBaseRows,
  [guideSearchIndex, channelSearchActive, channelQuery, filteredBaseRows]);
  const nativeGroupControls = Surface?.nativeGroups === true && rows.length > 0;
  const groupPanel = useGuideGroupPanel(phone && visible && !nativeGroupControls, groupWidth, still);
  const shownFilter = fallsBack ? 'all' as ChannelFilter : filter;
  const tvGroupNames = useMemo(() => model.groups.filter(group => tvGroupIndex?.has(`group:${group}`)), [model.groups, tvGroupIndex]);
  const showTvGroups = useCallback(() => tvGroups.show(shownFilter === 'listed' ? 'all' : shownFilter),
    [tvGroups.show, shownFilter]);
  const commitTvGroup = (next: ChannelFilter) => {
    if (next !== 'listed') {
      setFilter(next);
      tvGroups.finish(rowsForGroup(next)[0]?.id);
    }
  };
  const shownTab = fallsBack ? '' : tabOn;
  // The temporary filter is independent of the saved named Guide. Highlight a matching
  // tab when present, and clear the underline for a preview with no corresponding tab.
  const groupTabs = useMemo(() => new Map(model.guides.map(guide => [`group:${guide.name}`, guide.id])), [model.guides]);
  const shownFilterTab = !tvGroups.filter || tvGroups.filter === 'all' ? shownTab : groupTabs.get(tvGroups.filter);
  const cinematic = (layout ?? doc.guideLayout) === 'cinematic';
  const showGrid = tvHeader || hiddenTouchPreview || (landscape && phoneLayout) || !small || mode === 'guide';
  const listPresented = visible && !panelOpen && !!view.guide && (!showGrid || !rows.length);
  useEffect(() => listPresented ? controller.presentChannelList() : undefined, [controller, listPresented]);
  const blankLineup = guideRowsBasis(listingRows)?.base;
  const nowBase = useMemo(() => {
    if (!blankLineup || showGrid || shownFilter === 'listed') return undefined;
    return pinned
      ? blankLineup.filter(channel => keeps(channel, shownFilter, shownTab) || channel.id === pinned)
      : keptGuideRows(blankLineup, shownFilter, shownTab);
  }, [blankLineup, showGrid, shownFilter, shownTab, pinned]);
  const nowSearchIndex = useMemo(() => channelSearchActive && nowBase
    ? indexGuideChannelSearch(nowBase, model.guides) : undefined,
  [nowBase, model.guides, channelSearchActive]);
  const nowLineup = useMemo(() => {
    return nowBase && channelSearchActive && nowSearchIndex
      ? searchGuideChannelIndex(nowSearchIndex, channelQuery) : nowBase;
  }, [nowBase, nowSearchIndex, channelSearchActive, channelQuery]);
  const gridInstance = shownVisit.mountKey;
  const [shownWindow, setShownWindow] = useState<{ instance: number; day: number }>();
  const viewportDay = shownWindow?.instance === gridInstance ? shownWindow.day : undefined;
  const setViewportDay = useCallback((day: number) => {
    setShownWindow(old => old?.instance === gridInstance && old.day === day ? old : { instance: gridInstance, day });
  }, [gridInstance]);
  useEffect(() => {
    controller.setRecordingListTime(visible && !showGrid && model.startsAt !== undefined
      ? model.startsAt + model.nowMinute * 60_000 : undefined);
  }, [controller, visible, showGrid, model.startsAt, model.nowMinute]);
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => setFolded(false), [gridInstance, showGrid]);
  const [previewHeight, setPreviewHeight] = useState(0);
  const fold = useSharedValue(0);
  const nativeFold = !phoneLayout && Surface?.nativeFold === true;
  useLayoutEffect(() => { if (nativeFold) fold.value = 0; }, [nativeFold, fold, gridInstance, showGrid, phone]);
  // The panel previews a lineup. The header and its running picture still belong to the committed guide.
  const heroRows = panelOpen ? committedRows : rows;
  const fromTvRunway = !!Surface?.selfDrawn && !Surface.touch && !Surface.web;
  const latestGuide = Surface?.rowBudgetMs === undefined ? undefined : controller.view().guide;
  const currentRow = latestGuide && latestGuide.day === model.day && latestGuide.startsAt === model.startsAt && guideRowById(heroRows, selected.channel)
    ? guideRowById(guideClockRows(latestGuide), selected.channel) : undefined;
  const previousRows = useRef(rows);
  const before = previousRows.current;
  let displayed = selected;
  if (before !== rows && selected.channel && guideRowIndex(rows, selected.channel) < 0 && guideRowIndex(listingRows, selected.channel) < 0) {
    const old = guideRowIndex(before, selected.channel);
    if (old >= 0) {
      const index = guideRowsBasis(rows)?.index ?? new Map(rows.map((item, at) => [item.id, at]));
      const at = restoredGuideRow(before, old, rows.length, id => index.get(id));
      if (at >= 0) displayed = { channel: rows[at]!.id, programme: '' };
    }
  }
  useLayoutEffect(() => {
    previousRows.current = rows;
    if (displayed !== selected) setSelected(displayed);
  }, [displayed, rows, selected, setSelected]);
  // The TV canvas paints its own day-ahead answer. The header names the programme from that same row.
  const paintsRunway = fromTvRunway && Surface?.rowBudgetMs === undefined;
  const listedRow = currentRow ?? (paintsRunway ? guideRowById(heroRows, displayed.channel) : undefined);
  const headerRow = listedRow && paintsRunway && model.startsAt !== undefined
    ? nativeTvPaintedRow(listedRow, controller.tvGuideRunways(), model.startsAt) : listedRow;
  const selectedDetails = guideHeroSelection(headerRow ? [headerRow] : heroRows, epoch, displayed);
  const liveSelection = useRef<{ channel: string; programme: GuideProgramme } | undefined>(undefined);
  const armed = liveSelection.current?.channel === displayed.channel &&
    liveSelection.current.programme.id === displayed.programme ? liveSelection.current.programme : undefined;
  const successor = visible && !panelOpen && selectedDetails && armed
    ? guideAiringSuccessor(selectedDetails.channel, armed, epoch) : undefined;
  const picked = successor && selectedDetails
    ? { channel: selectedDetails.channel, programme: guideClockProgramme(successor, epoch) }
    : selectedDetails;
  useLayoutEffect(() => {
    // A programme opened live can end behind the full-screen picture, so it is remembered there too.
    if (panelOpen || !visible && returnFromPlayback.current?.replay) return;
    const programme = picked?.programme;
    if (programme?.airing && picked?.channel.id === displayed.channel &&
        (programme.id === displayed.programme || successor)) {
      liveSelection.current = { channel: displayed.channel, programme };
    } else if (!armed) liveSelection.current = undefined;
    if (successor && programme && picked) {
      setSelected({ channel: picked.channel.id, programme: programme.id, snapshot: programme });
      if (returnFromPlayback.current?.channel === picked.channel.id && !returnFromPlayback.current.replay) {
        returnFromPlayback.current = { channel: picked.channel.id, programme: programme.id };
      }
      grid.current?.followAiring?.(picked.channel, programme);
    }
  }, [visible, panelOpen, displayed.channel, displayed.programme, picked, armed, successor, setSelected]);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const lastPreviewPick = useRef(picked);
  if (picked) lastPreviewPick.current = picked;
  const previewPick = picked ?? (keepPreviewChannel.current ? lastPreviewPick.current : undefined);
  const followsPreview = (!tvHeader || tvPreview) && !panelOpen && !phoneLayout && visible && (Surface?.retainWhileCovered || !tile.fullscreen) && !landscape && !expanded && (showGrid || cinematic);
  const previewAvailable = !sideways && !!previewPick && (fixedPreview || (showGrid || cinematic) && (!expanded || hiddenTouchPreview));
  const phoneFolded = phone && !phoneLayout && folded;
  const previewReserve = useDerivedValue(() => phone && !phoneLayout && previewAvailable ? previewHeight * fold.value : 0);
  useLayoutEffect(() => {
    if (nativeFold) return;
    const next = Number(phoneFolded);
    fold.value = still ? next : withTiming(next, { duration: 160 });
  }, [fold, nativeFold, phoneFolded, still]);
  useLayoutEffect(() => {
    if (!phone || !rows.length) setFolded(false);
    if (!phone || !previewAvailable) setPreviewHeight(0);
  }, [phone, rows.length, previewAvailable]);
  const chosen = picked?.programme;
  const phoneTimes = phone && chosen ? msg('ui.startEnd', { start: chosen.startLabel, end: chosen.endLabel }) : '';
  const phoneGrid = useMemo<GridProps['phone']>(() => phone ? ({
    times: phoneTimes,
    previewReserve, fixedPreview: phoneLayout, nativeFoldProgress: nativeFold ? fold : undefined, nativePreviewHeight: previewAvailable && !hiddenTouchPreview ? previewHeight : 0, bottomInset: viewport.insets.bottom, onFold: setFolded, railGesture: groupPanel.gestures.rail,
  }) : undefined, [phone, phoneTimes, previewReserve, phoneLayout, nativeFold, fold, previewAvailable, hiddenTouchPreview, previewHeight, viewport.insets.bottom, groupPanel.gestures.rail]);
  const previewChannel = followsPreview && pageDay === view.day && tile.state !== 'off' ? picked?.channel.id : undefined;
  const previewFocus = useCallback((channelId: string) => {
    if (followsPreview) {
      keepPreviewChannel.current = false;
      controller.focusGuideSelection(channelId);
    }
  }, [controller, followsPreview]);
  const previewVisit = useRef<{ controller: LiveController; key: string } | undefined>(undefined);
  useEffect(() => {
    if (keepPreviewChannel.current || panelOpen) return;
    if (!previewChannel) { previewVisit.current = undefined; return; }
    let cancelled = false;
    // The route opens its preview surface in an effect. Follow the page after it owns the tile.
    queueMicrotask(() => {
      if (cancelled) return;
      const previous = previewVisit.current;
      previewVisit.current = { controller, key: handOffKey };
      controller.followGuideSelection(previewChannel, previous?.controller !== controller || previous?.key !== handOffKey);
    });
    return () => { cancelled = true; };
  }, [controller, handOffKey, panelOpen, previewChannel]);

  const select = useCallback((channel: GuideChannel, programme: GuideProgramme | null) => {
    guideSelection(channel.id, programme?.id ?? '');
    if (followsPreview && !keepPreviewChannel.current) controller.followGuideSelection(channel.id);
    setSelected({ channel: channel.id, programme: programme?.id ?? '', snapshot: programme });
  }, [controller, followsPreview, setSelected]);
  useEffect(() => {
    if ((Surface?.retainWhileCovered && !visible) || !view.zapping || !view.tunedId || view.tunedId === selected.channel) return;
    if (grid.current?.selectChannel(view.tunedId)) return;
    const channel = guideRowById(listingRows, view.tunedId);
    if (channel) select(channel, programmeAt(channel, Math.max(0, model.nowMinute)) ?? null);
  }, [Surface?.retainWhileCovered, visible, view.zapping, view.tunedId, selected.channel, listingRows, model.nowMinute, select]);
  const watch = useCallback((channelId: string, programmeId?: string) => {
    // Preview changes should not recreate the watch and press handlers on every grid cell.
    const current = pickedRef.current;
    returnFromPlayback.current = { channel: channelId, programme: programmeId ??
      (current?.channel.id === channelId ? current.programme?.id : undefined) ?? '' };
    // The grid restores its own focus on return. The shell's last press can still be the Live TV tab.
    if (grid.current) notePress(null, '');
    const promote = !sideways && sharedPicture && phonePicture?.promote(channelId);
    controller.watch(channelId, Surface?.retainWhileCovered, promote,
      sideways && controller.guidePreviewEnabled ? 'sideways' : undefined);
  }, [controller, Surface, sharedPicture, phonePicture, sideways]);
  /** Channels flicked past in full screen take the guide along: it comes back on the one still playing. */
  const followWatched = () => {
    const place = returnFromPlayback.current;
    const watched = controller.watchedChannel;
    if (!place || place.replay || !watched) return;
    const channel = guideRowById(rows, watched);
    if (!channel) return;
    if (watched === place.channel) {
      // A touch that opens full screen at once leaves the header on the channel chosen before it.
      if (selected.channel !== watched) setSelected({ channel: watched, programme: place.programme || guideClockChannel(channel, epoch).nowId });
      return;
    }
    returnFromPlayback.current = { channel: watched, programme: channel.nowId, flicked: true };
    select(channel, programmeAt(channel, Math.max(0, model.nowMinute)) ?? null);
  };
  const watchPreview = useCallback(() => {
    const playing = controller.view().tile;
    if (!tvPromote || playing.fullscreen || playing.state !== 'playing' || !playing.channelId) return false;
    watch(playing.channelId);
    return true;
  }, [controller, tvPromote, watch]);
  const tapChannel = useCallback((channelId: string, programmeId?: string) => {
    const playing = controller.view().tile;
    // A tap never tunes a picture the viewer cannot see: an expanded or folded guide watches at once.
    const previewShown = controller.guidePreviewEnabled && !sideways && !expanded && !phoneFolded;
    if (!selectTunesPreview(previewShown ? controller.guidePreviewMode : 'off', channelId, playing)
        && phoneGuideTap(channelId, phoneLayout && controller.guidePreviewEnabled, playing, sideways) === 'watch') {
      watch(channelId, programmeId);
      return;
    }
    if (!hiddenTouchPreview) keepPreviewChannel.current = false;
    controller.preview(channelId);
    const guide = controller.view().guide;
    const row = guide && guideRowById(guideClockRows(guide), channelId);
    const channel = row && guideClockChannel(row, guideClockEpoch(guide));
    setSelected({ channel: channelId, programme: programmeId ?? channel?.nowId ?? '' });
  }, [controller, expanded, hiddenTouchPreview, phoneFolded, phoneLayout, setSelected, sideways, watch]);
  const playingInPreview = tile.state === 'playing' && !tile.fullscreen ? tile.channelId : '';
  const activation = useMemo<PhoneGuideActivation | undefined>(() => previewEnabled
    ? { playing: playingInPreview, preview: msg('live.playInPreview'), watch: msg('live.watchFullScreen') } : undefined,
  [previewEnabled, playingInPreview]);
  const replay = useCallback((channelId: string, programmeId: string, kind: 'catchUp' | 'startOver') => {
    returnFromPlayback.current = { channel: channelId, programme: programmeId, replay: true };
    liveSelection.current = undefined;
    if (grid.current) notePress(null, '');
    controller.playProgramme(channelId, programmeId, kind);
  }, [controller]);
  // Select opens airing programmes in full screen; focus changes only update details.
  const press = useCallback((channel: GuideChannel, programme: GuideProgramme) => {
    if (!Surface?.retainWhileCovered) select(channel, programme);
    const guide = controller.view().guide;
    const listed = guide && guideRowById(guideClockRows(guide), channel.id)?.programmes.find(p => p.id === programme.id);
    const epoch = guideClockEpoch(guide);
    // With confirmed day-ahead listings the pressed programme is the server's latest answer.
    const current = fromTvRunway && controller.tvGuideRunways().length > 0
      ? guideClockProgramme(programme, epoch ?? Date.now())
      : listed ? guideClockProgramme(listed, epoch)
      : fromTvRunway ? guideClockProgramme(programme, epoch ?? Date.now()) : undefined;
    const action = programmeSelection(current?.airing ?? false, current?.replay ?? programme.replay);
    if (action === 'watch') tapChannel(channel.id, programme.id);
    else if (action === 'replay') replay(channel.id, programme.id, 'catchUp');
    else {
      if (Surface?.retainWhileCovered) select(channel, programme);
      if (sideways) showDetails(channel, current ?? programme);
    }
  }, [controller, select, tapChannel, replay, Surface, fromTvRunway, sideways, showDetails]);
  const archive = controller.catchUpOffer.archive;
  const optionReminder = useReminderAction(tvGroups.options ? optionPick?.programme : undefined);
  const programmeOptions = tvGroups.options && optionPick ? tvProgrammeOptions(optionPick.channel, optionPick.programme, {
    watch: () => watch(optionPick.channel.id, optionPick.programme.id),
    replay: archive ? kind => replay(optionPick.channel.id, optionPick.programme.id, kind) : undefined,
    recordings: controller.recordings,
    favourite: () => setFavouriteChoices(controller.favouriteGuideChannel(favouriteChoices, optionPick.channel)),
    ...controller.guideProgrammeActions(optionPick.channel, optionPick.programme),
    ...(optionReminder && { reminder: { label: msg(optionReminder.marked ? 'liveReminder.remove' : 'liveReminder.remind'), run: optionReminder.run } }),
  }) : undefined;
  useEffect(() => {
    if (Surface?.retainWhileCovered && (!visible || controller.guideIsCovered)) return;
    controller.setRetainedChannels([selected.channel, handOff?.channelId ?? "", view.tunedId]);
  }, [controller, selected.channel, handOff?.channelId, view.tunedId, visible, Surface]);
  useEffect(() => () => controller.setRetainedChannels([]), [controller]);
  const [reminderRange, setReminderRange] = useState<{ from: number; to: number }>();
  const reminderStart = Math.max(0, model.nowMinute);
  const remindersOffered = useGuideReminderWindow(visible, model.startsAt, model.minutes,
    reminderRange ?? { from: reminderStart, to: reminderStart + 180 });
  const onRange = useCallback<BodyProps['onRange']>((from, to, near) => {
    controller.setGuideRange(from, to, near);
    if (!remindersOffered) return;
    const first = Math.floor((near?.from ?? from) / 180) * 180;
    const last = Math.ceil((near?.to ?? to) / 180) * 180;
    setReminderRange(old => old?.from === first && old.to === last ? old : { from: first, to: last });
  }, [controller, remindersOffered]);
  const onVisible = useCallback((ids: string[]) => controller.setGuideChannels(ids), [controller]);
  const onViewport = useCallback<GridProps['onViewport']>((rows, first, visible, drive) => controller.setGuideViewport(rows, first, visible, drive), [controller]);
  const pickDay = (day: number) => {
    controller.chooseDay(day);
    grid.current?.jumpDay(day);
    setDayReveal(value => value + 1);
  };
  const jumpNow = () => {
    controller.chooseDay(0);
    grid.current?.jumpNow();
    setDayReveal(value => value + 1);
  };
  // Pressing the active Live TV destination goes back to the first channel at now.
  const liveLibraries = (env.libraries ?? []).filter(library => library.kind === 'live').map(library => library.id);
  const rewind = useCallback(() => {
    controller.chooseDay(0);
    grid.current?.toTop();
    nowList.current?.toTop();
  }, [controller]);
  const openGroups = useCallback(() => {
    if (nativeGroupControls) setGroupSerial(serial => serial + 1);
    else groupPanel.settle(true);
  }, [nativeGroupControls, groupPanel.settle]);
  const nativeGroups = useMemo<GridProps['nativeGroups']>(() => nativeGroupControls ? {
    data: { serial: groupSerial, selected: shownFilter, title: msg('live.filter'), close: msg('ui.close'), choices: groupChoices },
    onPick: id => setFilter(id as ChannelFilter),
  } : undefined, [nativeGroupControls, groupSerial, shownFilter, groupChoices, setFilter]);
  const toNavigation = () => { focusShellNavigation(liveLibraries); };
  const escape = shellMenu?.open ? shellMenu.dismiss : onGridBack ?? toNavigation;
  useGuideTopRequest(visible, rewind);
  const shift = (hours: number) => {
    const day = grid.current?.shift(hours);
    if (day !== undefined && day !== model.day) controller.chooseDay(day);
  };

  const flowHeader = hasFlowHeader(doc.document.slots?.shell);
  const previewWidth = Math.min(232, Math.round(viewport.width * (sidebar && !landscape ? 0.34 : 0.25)));
  const [contentHeight, setContentHeight] = useState(tvHeader ? TV_GUIDE_HEADER_ESTIMATE : TOUCH_GUIDE_HEADER_ESTIMATE);
  const pageRef = useRef<ComponentRef<typeof View>>(null);
  const [pageFrame, setPageFrame] = useState<{ y: number; height: number }>();
  const measurePage = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { height } = nativeEvent.layout;
    if (height <= 0) return;
    pageRef.current?.measureInWindow((_x, windowY) => {
      const y = windowY / canvasScale;
      setPageFrame(previous => previous?.y === y && previous.height === height ? previous : { y, height });
    });
  }, [canvasScale]);
  const canvasSafeTop = viewport.headerTop ?? viewport.insets.top;
  const { top, previous, reclaimed } = guideHeaderSpace(barBottom, canvasSafeTop,
    flowHeader, tvHeader, pageFrame?.y, fittedHeader || phoneLayout);
  const fallbackPageY = flowHeader ? barBottom : 0;
  const pageY = pageFrame?.y ?? fallbackPageY;
  const [requiredCopy, setRequiredCopy] = useState(0);
  const { band, headerHeight, tileHeight, fitCopy } = guideHeaderLayout({
    width: viewport.width, height: viewport.height, side, topBefore: previous, reclaimed, pageY,
    pageHeight: pageFrame?.height ?? viewport.height - fallbackPageY, bottom: viewport.insets.bottom,
    groupHeight: 0, contentHeight, requiredCopy,
    hasProgramme: !!picked?.programme, touchHeader, tvHeader, phone, sidebar, landscape, cinematic, previewWidth, sideways,
  });
  const foldStyle = useAnimatedStyle(() => ({
    height: fittedHeader || horizontalPreview ? undefined : phone ? (previewHeight || headerHeight) - previewReserve.value
      : landscape ? undefined : headerHeight,
  }));
  const rememberedOpening = Surface?.selfDrawn && !Surface.touch && !Surface.web && model.partialLineup
    ? guideRowById(rows, view.rememberedId)?.id : undefined;
  const handOffRow = handOff && guideRowById(rows, handOff.channelId);
  const waitingForHandOffDay = handedTime && pageDay === handOffDay &&
    (model.day !== pageDay || handOffOffset === undefined);
  const handOffMinute = handedTime && handOffOffset !== undefined ? handOff!.minute + handOffOffset : undefined;
  const openedMinute = model.startsAt === undefined ? -1 : Math.min(model.minutes - 1, (openedAt - model.startsAt) / 60_000);
  const landingMinute = model.nowMinute >= 0 ? Math.max(model.nowMinute, openedMinute) : model.landing;
  const landingId = (!view.tunedId ? rememberedOpening : undefined) ||
    picked?.channel.id || view.tunedId || rows[0]?.id || '';
  const exactMinute = handOff && guideProgrammeLanding(model, handOff);
  const landing: GridProps['landing'] = exactMinute !== undefined && handOff
    ? { minute: exactMinute, channelId: handOff.channelId, explicit: true, known: true,
        programmeId: handOff.programmeId, handOff: handOffKey, request: handOffKey }
    : { minute: landingMinute, channelId: landingId, explicit: false,
        known: !!landingId && landingId === view.rememberedId, handOff: handOffKey || undefined };

  const landedHandOff = useRef('');
  useLayoutEffect(() => {
    if (!handOffKey) { landedHandOff.current = ''; return; }
    if (Surface && landing.request) { landedHandOff.current = handOffKey; return; }
    if (!visible || !showGrid || waitingForHandOffDay || !handOffRow || landedHandOff.current === handOffKey) return;
    const minute = handOffMinute ?? landingMinute;
    const covered = !model.loadedRanges || model.loadedRanges.some(range => range.from <= minute && range.to > minute);
    if (!handOffRow.listingsUnavailable && (!handOffRow.listingsLoaded || !covered)) {
      onVisible([handOffRow.id]);
      if (!covered) onRange(minute - 60, minute + 240);
      return;
    }
    if (grid.current?.land(handOffRow.id, minute, handOff?.programmeId)) landedHandOff.current = handOffKey;
  }, [handOffKey, handOffRow, handOffMinute, handOff?.programmeId, landingMinute, visible, showGrid,
    waitingForHandOffDay, model.loadedRanges, onVisible, onRange, gridInstance, Surface, landing.request]);
  const favourites = shownFilter === 'favourites';
  const toggleFavourites = () => setFilter(favourites ? 'all' : 'favourites');
  const pageTop = shellMenu?.pageOnly ? canvasSafeTop : top;
  const page = {
    flex: 1,
    minHeight: 0,
    backgroundColor: look.page,
    paddingTop: pageTop,
    paddingBottom: sideways ? viewport.insets.bottom : 0,
  } as ViewStyle;
  // The glow ends 42% down the page. A layer of just that part keeps it from being worked out for every
  // pixel under the grid on every frame.
  const aura = <View pointerEvents="none" style={{
    position: 'absolute', top: 0, left: 0, right: 0, height: '42%',
    backgroundImage: `radial-gradient(ellipse 70% 142.86% at 82% 0%, ${look.aura}, transparent 70%)`,
  } as ViewStyle} />;
  const highlighted = picked
    ? { channel: picked.channel.id, programme: picked.programme?.id ?? '' }
    : { channel: '', programme: '' };

  // Keep the selection and return place in GuidePage, while freeing the native
  // lineup, artwork and drawable layers for the full-screen decoder.
  if (!Surface?.retainWhileCovered && Surface?.releaseDuringPlayback && tile.fullscreen) return null;
  const renderPreview = (tile: TileView) => {
    if (!previewPick) return null;
    const tileVisible = tileHeight > 0 && (!tvHeader || tvPreview) && (touchHeader || !landscape || fixedPreview) && tile.state !== 'off' &&
      (panelOpen || keepPreviewChannel.current || guideRowIndex(rows, tile.channelId) >= 0);
    const tuned = guideRowById(listingRows, tile.channelId), tunedName = tuned?.name ?? '';
    const tileChrome = <GuideTile look={look} tile={tile} channelName={tunedName} logo={tuned?.logo} height={tileHeight}
      channelChrome={touchGuide || tvHeader ? (tile.channelId === previewPick.channel.id ? 'none' : 'name') : undefined}
      small={small || sidebar} phone={phone || sidebar} folded={phoneFolded} still={still} controller={controller} onWatch={watch}
      externalPicture={sharedPicture} fittedTv={tvHeader} targets={remoteTile} />;
    return (
      <>
        <GuideHero
          look={look}
          channel={previewPick.channel}
          programme={previewPick.programme}
          localClock={Surface?.compactListings === true}
          small={small}
          still={still}
          touchHeader={touchHeader}
          tvHeader={tvHeader}
          touchActions={touchGuide}
          onContentHeight={setContentHeight}
          alignPreview={tileVisible && !horizontalPreview && (!cinematic || !band.stacked || phone)}
          side={fittedHeader ? side : sidebar ? 8 : landscape ? 12 : side}
          inset={fittedHeader ? side + (tileVisible ? tileHeight * 16 / 9 + GUIDE_PREVIEW_GAP : 0) : sidebar ? 8 : phone ? (tileVisible ? side + tileHeight * 16 / 9 + GUIDE_PREVIEW_GAP : side) : landscape ? 12 : cinematic && band.stacked ? side : side + (tileVisible ? tileHeight * 16 / 9 + GUIDE_PREVIEW_GAP : 0)}
          spacious={cinematic && !landscape && !phone}
          height={headerHeight}
          headerTop={top}
          pageHeight={viewport.height}
          onRequiredHeight={fitCopy ? setRequiredCopy : undefined}
          sidebar={horizontalPreview}
          phone={phone && !sidebar}
          tileMarksLive={!touchGuide && tileVisible && tile.channelId === previewPick.channel.id}
          copyTop={sidebar && tileVisible ? tileHeight + 8 : landscape ? 8 : cinematic && band.stacked ? tileHeight + band.gap : 0}
          compact={horizontalPreview || cinematic && band.stacked}
          onWatch={watch}
          onReplay={archive ? replay : undefined}
          recordings={controller.recordings}
        />
        {tileVisible ? (
          <View style={{ position: 'absolute',
            right: sidebar ? 8 : cinematic && !fittedHeader && !phone && band.stacked ? (viewport.width - tileHeight * 16 / 9) / 2 : side,
            top: 0, zIndex: 2 }}>
            <GuidePreviewPicture>
              {sharedPicture ? <PhoneGuidePreviewSlot transformed={tvHeader} height={tileHeight} pageTop={pageY + pageTop} radius={small ? 10 : look.radiusTile}
                shown={visible && !phoneFolded && !hiddenTouchPreview} holdWhileHidden={visible && hiddenTouchPreview} chrome={tileChrome}>
                {remoteTile ? <GuideTileTargets tile={tile} channelName={tunedName} small={small || sidebar} controller={controller} onWatch={watch} focus={remoteTile} /> : null}
              </PhoneGuidePreviewSlot> : tileChrome}
            </GuidePreviewPicture>
          </View>
        ) : null}
      </>
    );
  };
  const previewContent = previewAvailable && (Surface?.retainWhileCovered
    ? <RetainedGuidePreview shown={visible} render={renderPreview} />
    : renderPreview(tile));
  // Portrait split screen can switch between the tablet and phone layout
  // without changing the channel. Keep the playback surface mounted.
  // A covered native grid also keeps the header's space, so hiding its
  // preview leaves the viewport and the delivered row window intact.
  const preview = previewContent ? (
    <Animated.View collapsable={false} style={[
      { flexShrink: 0, overflow: tvHeader ? 'visible' : 'hidden', zIndex: tvHeader ? 11 : undefined },
      horizontalPreview && { width: previewWidth },
      fittedHeader && tile.state !== 'off' && { minHeight: headerHeight },
      foldStyle,
      hiddenTouchPreview && { position: 'absolute', top: 0, left: 0, right: horizontalPreview ? undefined : 0, opacity: 0 },
    ]} pointerEvents={phoneFolded || hiddenTouchPreview ? 'none' : 'auto'}
      aria-hidden={phoneFolded || hiddenTouchPreview}
      importantForAccessibility={phoneFolded || hiddenTouchPreview ? 'no-hide-descendants' : 'auto'}
      {...{ inert: phoneFolded || hiddenTouchPreview }}>
      <View collapsable={false} style={phone && !horizontalPreview ? { position: 'absolute', top: 0, left: 0, right: 0 } : fittedHeader ? undefined : { flex: 1 }}
        onLayout={phone && !horizontalPreview ? event => setPreviewHeight(event.nativeEvent.layout.height) : undefined}>
        {previewContent}
      </View>
    </Animated.View>
  ) : null;

  const guides = model.guides.length > 0 ? <GuideChoiceButton look={look} label={msg('live.guides')} glyph="layers"
    testID="guide-views-menu" options={guideChoices.map(({ id, label }) => ({ value: `guide:${id}`, label }))}
    selected={`guide:${shownFilterTab ?? shownTab}`} onPick={id => setTab(id.slice('guide:'.length))}
    covered={groupPanel.open} remote={tvHeader} /> : null;

  const toggleChannelSearch = useCallback(() => {
    if (searchOpen && !channelQuery) setSearchOpen(false);
    else setSearchOpen(open => !open);
  }, [searchOpen, channelQuery]);
  const showCompactSearch = searchOpen || channelQuery.length > 0;
  const searchToggleActive = showCompactSearch;
  const wideTvToolbar = tvHeader && !phone && !(touchToolbar && showGrid) && !small;
  const wideSearchControls = wideGuideSearchControls(wideTvToolbar, showCompactSearch);

  return (
    <GuideFocusScope active={visible} enter={() => grid.current?.focusGrid()} leave={() => grid.current?.leaveGrid()}
      moveFromSelection={showGrid ? key => grid.current?.moveFromSelection?.(key) : undefined}
      escape={escape} top={toNavigation} rewind={rewind}>
    <GuideReturnFocus key={gridInstance} shown={visible} grid={grid} place={returnFromPlayback}
      followWatched={followWatched} landOpening={landOpening} landNow={() => {
        controller.chooseDay(0);
        grid.current?.jumpNow(highlighted.channel);
      }} />
    <RecordingsContext.Provider value={controller.recordings}>
    <View ref={pageRef} testID="guide-page" collapsable={false} onLayout={measurePage}
      style={{ flex: 1, minHeight: 0 }}>
    <View style={page} aria-hidden={groupPanel.open || undefined}
      importantForAccessibility={groupPanel.open ? 'no-hide-descendants' : undefined} {...{ inert: groupPanel.open }}>
      {aura}
      {!horizontalPreview ? preview : null}
      <GuideToolbar>
      {phone ? (
        <View style={{ zIndex: 10 }}>
          <PhoneGuideToolbar look={look} side={side} mode={mode} onMode={setMode} touch={touchGuide}
            showGrid={showGrid} expanded={expanded} toggleExpanded={toggleExpanded} rewind={rewind}
            favourites={favourites} toggleFavourites={toggleFavourites} filter={shownFilter} openGroups={openGroups}
            model={model} viewportDay={viewportDay} pickDay={pickDay} covered={groupPanel.open} jumpNow={jumpNow} guides={guides}
            searchActive={searchToggleActive} onToggleSearch={toggleChannelSearch} />
          {showCompactSearch ? (
            <View style={{ paddingHorizontal: side, paddingBottom: 8 }}>
              <ChannelSearchField look={look} value={channelQuery} onChange={setChannelQuery}
                onClear={() => setChannelQuery('')} phone autoFocus={searchOpen && !channelQuery} testID="guide-channel-search" />
            </View>
          ) : null}
        </View>
      ) : touchToolbar && showGrid ? (
        <View style={{ zIndex: 10 }}>
          <TouchGuideToolbar look={look} model={model} viewportDay={viewportDay} onDay={pickDay}
            side={side} covered={groupPanel.open} sideways={sideways}
            leading={sideways && shellMenu?.available ? <IconButton look={look} label={msg('ui.mainNavigation')}
              glyph="menu" on={shellMenu.open} onPress={shellMenu.toggle} phone testID="guide-shell-menu" /> : undefined}>
            <IconButton look={look} label={msg('ui.search')} glyph="search" on={searchToggleActive}
              color={searchToggleActive ? look.accent : look.inkSecondary} onPress={toggleChannelSearch} phone testID="guide-channel-search-toggle" />
            <IconButton look={look} label={msg('live.jumpToNow')} glyph="clock" color={look.now} onPress={jumpNow} phone />
            {guides}
            {!sideways && <IconButton look={look} label={expanded ? msg('live.exitFullGuide') : msg('live.fullGuide')}
              glyph={expanded ? 'close' : 'layers'} on={expanded} onPress={toggleExpanded} phone />}
            <IconButton look={look} label={msg('live.favourites')} glyph="star-fill" on={favourites}
              color={favourites ? look.accent : look.inkSecondary} onPress={toggleFavourites} phone />
            {nativeGroups ? <IconButton look={look} label={`${msg('live.filter')}: ${filterLabel(shownFilter)}`}
              glyph="sliders" onPress={openGroups} phone /> : <FilterMenu look={look} filter={shownFilter} groups={model.groups} onPick={setFilter} phone />}
            <IconButton look={look} label={msg('live.backToTop')} glyph="arrow-up" onPress={rewind} phone />
          </TouchGuideToolbar>
          {showCompactSearch ? (
            <View style={{ paddingHorizontal: side, paddingBottom: 8 }}>
              <ChannelSearchField look={look} value={channelQuery} onChange={setChannelQuery}
                onClear={() => setChannelQuery('')} compact autoFocus={searchOpen && !channelQuery} testID="guide-channel-search" />
            </View>
          ) : null}
        </View>
      ) : small ? (
        <View style={{ zIndex: 10 }}>
          <View
            style={{
              zIndex: 1,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: side,
              paddingTop: 10,
              paddingBottom: showCompactSearch ? 8 : showGrid ? 8 : 12,
            }}
          >
            <Segments<'now' | 'guide'>
              look={look}
              label={msg('live.view')}
              value={mode}
              onPick={setMode}
              compact
              options={[
                { value: 'now', label: msg('live.onNow'), name: msg('live.onNow') },
                { value: 'guide', label: msg('live.guide'), name: msg('live.guide') },
              ]}
            />
            <View style={{ flex: 1 }} />
            <IconButton
              look={look}
              label={msg('ui.search')}
              glyph="search"
              on={searchToggleActive}
              color={searchToggleActive ? look.accent : look.inkSecondary}
              onPress={toggleChannelSearch}
              compact
              testID="guide-channel-search-toggle"
            />
            <IconButton
              look={look}
              label={msg('live.favourites')}
              glyph="star-fill"
              on={favourites}
              color={favourites ? look.accent : look.inkSecondary}
              onPress={toggleFavourites}
              compact
            />
            {nativeGroups ? <IconButton look={look} label={`${msg('live.filter')}: ${filterLabel(shownFilter)}`}
              glyph="sliders" onPress={openGroups} compact /> : <FilterMenu look={look} filter={shownFilter} groups={model.groups}
                onPick={setFilter} compact maxWidth={Math.min(320, viewport.width - 2 * side - 82)} />}
            {guides}
            {showGrid && <DayMenu look={look} model={model} viewportDay={viewportDay} onPick={pickDay} covered={groupPanel.open} />}
            {showGrid ? <NowChip sectionEntry={visible} look={look} still={still} onPress={jumpNow} compact /> : null}
          </View>
          {showCompactSearch ? (
            <View style={{ paddingHorizontal: side, paddingBottom: 8 }}>
              <ChannelSearchField look={look} value={channelQuery} onChange={setChannelQuery}
                onClear={() => setChannelQuery('')} compact autoFocus={searchOpen && !channelQuery} testID="guide-channel-search" />
            </View>
          ) : null}
        </View>
      ) : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 14,
            paddingHorizontal: side,
            paddingTop: 4,
            paddingBottom: landscape ? 2 : 8,
            zIndex: 10,
          }}
        >
          <View style={{ flexShrink: 1, minWidth: 0, marginLeft: -side }}>
            <DayChips look={look} model={model} viewportDay={viewportDay} onPick={pickDay} side={side} reveal={dayReveal} fadeEdges />
          </View>
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexShrink: 0 }}>
            {!touchGuide && !tvHeader ? <IconButton look={look} label={msg('ui.earlierProgrammes')} glyph="back" onPress={() => shift(-2)} /> : null}
            <NowChip sectionEntry={visible} look={look} still={still} onPress={jumpNow} />
            {!touchGuide && !tvHeader ? <IconButton look={look} label={msg('ui.laterProgrammes')}
              glyph="forward-chevron" onPress={() => shift(2)} /> : null}
          </View>
          <View style={{ flex: 1, minWidth: 0 }} />
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexShrink: 0 }}>
            <IconButton
              look={look}
              label={expanded ? msg('live.exitFullGuide') : msg('live.fullGuide')}
              glyph={expanded ? 'close' : 'layers'}
              on={expanded}
              onPress={toggleExpanded}
            />
            <IconButton
              look={look}
              label={msg('live.favourites')}
              glyph="star-fill"
              on={favourites}
              color={favourites ? look.accent : look.inkSecondary}
              onPress={toggleFavourites}
            />
            {wideSearchControls.toggle ? (
              <IconButton
                look={look}
                label={msg('ui.search')}
                glyph="search"
                on={searchToggleActive}
                color={searchToggleActive ? look.accent : look.inkSecondary}
                onPress={toggleChannelSearch}
                testID="guide-channel-search-toggle"
              />
            ) : null}
            {guides}
            {wideSearchControls.toolbarField ? (
              <ChannelSearchField
                look={look}
                value={channelQuery}
                onChange={setChannelQuery}
                onClear={() => setChannelQuery('')}
                testID="guide-channel-search"
              />
            ) : null}
            {nativeGroups ? <IconButton look={look} label={`${msg('live.filter')}: ${filterLabel(shownFilter)}`}
              glyph="sliders" onPress={openGroups} /> : <FilterMenu look={look} filter={shownFilter} groups={model.groups} onPick={setFilter} />}
          </View>
        </View>
      )}
      {wideSearchControls.expandedField ? (
        <View style={{ paddingHorizontal: side, paddingBottom: 8, alignItems: 'flex-end' }}>
          <View style={{ width: 380, maxWidth: '100%' }}>
            <ChannelSearchField
              look={look}
              value={channelQuery}
              onChange={setChannelQuery}
              onClear={() => setChannelQuery('')}
              compact
              autoFocus={searchOpen && !channelQuery}
              testID="guide-channel-search"
            />
          </View>
        </View>
      ) : null}
      </GuideToolbar>
      <View style={{ flex: 1, minHeight: 0, overflow: tvHeader ? 'hidden' : undefined }}
        onTouchEnd={shellMenu?.open ? shellMenu.dismiss : undefined}
        onPointerUp={shellMenu?.open ? shellMenu.dismiss : undefined}>
      <TvGuideViewport tv={tvHeader} groupsOpen={tvGroups.open} panelOpen={panelOpen} still={still} horizontal={horizontalPreview} inset={side}>
        {horizontalPreview ? preview : null}
        <GuideBody
          look={look}
          liveView={controller.view}
          model={model}
          rows={rows}
          nowLineup={nowLineup}
          nowPreviewHeight={previewAvailable && !hiddenTouchPreview ? previewHeight : 0}
          initialWidth={viewport.width - (horizontalPreview && preview && !hiddenTouchPreview ? previewWidth : 0) - (small ? 0 : 16)}
          small={small}
          compact={landscape || compactPhone}
          compactPhone={compactPhone}
          landscapeRows={sideways}
          fixedPreview={phoneLayout}
          touchGuide={touchGuide}
          cornerCount={touchGuide || tvHeader}
          topInToolbar={sideways || touchGuide && (phone || touchToolbar) && showGrid}
          activation={activation}
          phone={phoneGrid}
          showGrid={showGrid}
          active={visible}
          guideScale={guideScale}
          normalTv={normalTv}
          still={still}
          selected={highlighted}
          landing={landing}
          gridKey={gridInstance}
          dayFailed={waitingForHandOffDay && view.dayFailed ? () => controller.retry() : undefined}
          lite={env.lite}
          onViewportDay={setViewportDay}
          grid={grid}
          nowList={nowList}
          onSelect={select}
          onPreviewFocus={previewFocus}
          onPress={press}
          onWatch={tapChannel}
          onWatchFull={watch}
          onTop={rewind}
          onNow={jumpNow}
          onTimeShift={shift}
          onGroups={phone && !nativeGroups ? openGroups : undefined}
          nativeGroups={nativeGroups}
          onTvGroups={showTvGroups}
          onTvHoldBack={tvPromote ? watchPreview : undefined}
          tvPreviewing={tvPromote && playingInPreview !== ''}
          tvPanelOpen={panelOpen}
          onTvOptions={sideways ? showDetails : tvHeader ? showProgrammeOptions : undefined}
          onRange={onRange}
          onVisible={onVisible}
          onViewport={onViewport}
          onAll={() => { setChannelQuery(''); setSearchOpen(false); setFilter('all'); setTab(''); }}
        />
      </TvGuideViewport>
      {programmeOptions && optionPick ? <TvLivePanel look={look} rows={programmeOptions} still={still}
        title={optionPick.programme.name} initialFocus="watch" inset={side} onClose={tvGroups.finish}
        onSide={side => { if (side === 'right') tvGroups.finish(); }} onPick={id => {
          tvGroups.finish(); programmeOptions.find(option => option.id === id)?.run();
        }} /> : null}
      {tvGroups.settings ? <TvGuideSettings look={look} still={still} inset={side} scale={guideScale}
        onScale={scale => controller.setGuideView({ scale, zoom: undefined })}
        preview={previewMode} previews={controller.guidePreviewModes} onPreview={mode => {
          setPreviewMode(mode); controller.setGuidePreview(mode);
        }} favouritesFirst={favouritesFirst} onFavouritesFirst={first => {
          setFavouritesFirst(first); controller.guideFavouritesFirst = first;
        }}
        guides={guideChoices} tab={shownTab} onTab={setTab} close={tvGroups.closeSettings} />
      : tvGroups.open ? <TvGuideGroups look={look} inset={side} filter={tvGroups.filter ?? shownFilter} groups={tvGroupNames} still={still} favourites={tvGroupIndex?.has('favourites') === true}
        close={tvGroups.finish} preview={tvGroups.preview} commit={commitTvGroup} settings={tvGroups.showSettings} /> : null}
      </View>
    </View>
    {sideways && visible && details ? <GuideProgrammeDetails look={look} side={side} channel={details.channel}
      programme={guideClockProgramme(details.programme, epoch)} recordings={controller.recordings}
      onClose={() => setDetails(undefined)} onWatch={watch} onReplay={archive ? replay : undefined} /> : null}
    {phone && visible && !nativeGroups ? <GuideGroupPanel look={look} filter={shownFilter} groups={model.groups} onPick={setFilter}
      panel={groupPanel} width={groupWidth} top={Math.max(top, viewport.insets.top)} bottom={viewport.insets.bottom}
      left={viewport.insets.left} /> : null}
    </View>
    </RecordingsContext.Provider>
    </GuideFocusScope>
  );
});

interface BodyProps {
  liveView: LiveController['view'];
  look: GuideLook;
  model: GuideModel;
  rows: GuideChannel[];
  nowLineup?: GuideChannel[];
  nowPreviewHeight: number;
  initialWidth: number;
  small: boolean;
  compact: boolean;
  compactPhone: boolean;
  landscapeRows: boolean;
  fixedPreview: boolean;
  touchGuide: boolean;
  cornerCount: boolean;
  topInToolbar: boolean;
  activation?: PhoneGuideActivation;
  phone?: GridProps['phone'];
  showGrid: boolean;
  active: boolean;
  guideScale: GuideScale;
  normalTv: boolean;
  still: boolean;
  selected: { channel: string; programme: string };
  landing: GridProps['landing'];
  gridKey: number;
  dayFailed?: () => void;
  lite?: boolean;
  onViewportDay: GridProps['onViewportDay'];
  grid: React.RefObject<GridHandle | null>;
  nowList: React.RefObject<{ toTop(): void } | null>;
  onSelect(channel: GuideChannel, programme: GuideProgramme | null): void;
  onPreviewFocus(channelId: string): void;
  onPress(channel: GuideChannel, programme: GuideProgramme): void;
  onWatch(channelId: string, programmeId?: string): void;
  onWatchFull(channelId: string, programmeId?: string): void;
  onRange(from: number, to: number, near?: { from: number; to: number; blockMinutes?: number }): void;
  onVisible(ids: string[]): void;
  onViewport: GridProps['onViewport'];
  onTop(): void;
  onNow(): void;
  onTimeShift(hours: number): void;
  onGroups?(): void;
  onTvGroups: GridProps['onTvGroups'];
  onTvHoldBack?: GridProps['onTvHoldBack'];
  tvPreviewing?: boolean;
  tvPanelOpen: boolean;
  onTvOptions?: GridProps['onTvOptions'];
  nativeGroups?: GridProps['nativeGroups'];
  onAll(): void;
}

function GuideBody(props: BodyProps) {
  const { look, model, rows, small } = props;
  const Surface = useLiveContext()?.GuideSurface;
  const ownsPanel = !!Surface;
  const keepTvGrid = props.showGrid && !!Surface && !Surface.touch && (systemTvFocus() || props.tvPanelOpen);
  const status = !guideClockRows(model).length ? <GuideStatus look={look} text={msg('live.noChannels')} />
    : rows.length === 0 ? <GuideStatus look={look} text={msg('live.noMatches')} action={msg('live.allChannels')}
      onRetry={() => { props.onAll(); if (keepTvGrid) props.grid.current?.focusGrid(); }} /> : null;
  if (status && !keepTvGrid) return status;
  if (Surface?.touch && Surface.directRowDelivery) return <View style={{ flex: 1, minHeight: 0, marginHorizontal: props.showGrid && !small ? 8 : 0,
    borderTopWidth: props.showGrid ? 1 : 0, borderColor: look.edge }}>
    <GuideGrid {...props} key={props.gridKey} handle={props.showGrid ? props.grid : null} nowHandle={props.nowList}
      nowList={!props.showGrid} />
  </View>;
  if (!props.showGrid && Surface?.touch) return <NativeGuideGrid {...props} Surface={Surface} handle={null} nowHandle={props.nowList} nowList />;
  if (!props.showGrid) return <NowList handle={props.nowList} look={look} rows={rows}
    onWatch={props.onWatch} onVisible={props.onVisible} phone={props.phone} still={props.still}
    active={props.active} compactPhone={props.compactPhone} touchGuide={props.touchGuide} activation={props.activation} lineup={props.nowLineup} previewHeight={props.nowPreviewHeight} />;
  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        marginHorizontal: small ? 0 : 8,
        marginBottom: small || props.compact || props.touchGuide ? 0 : 8,
        // A native guide paints its whole panel itself. A rounded clip and another full panel under it cost a
        // TV's graphics chip more than the guide does.
        ...(ownsPanel ? null : { overflow: 'hidden', borderRadius: small ? 0 : 8, backgroundColor: look.panel }),
        borderTopWidth: 1,
        borderColor: look.edge,
      }}
    >
      <GuideGrid
        key={props.gridKey}
        handle={props.grid}
        liveView={props.liveView}
        look={look}
        model={model}
        rows={rows}
        initialWidth={props.initialWidth}
        small={small}
        compact={props.compact}
        compactPhone={props.compactPhone}
        landscapeRows={props.landscapeRows}
        fixedPreview={props.fixedPreview}
        touchGuide={props.touchGuide}
        cornerCount={props.cornerCount}
        topInToolbar={props.topInToolbar}
        activation={props.activation}
        phone={props.phone}
        guideScale={props.guideScale}
        normalTv={props.normalTv}
        lite={props.lite}
        onViewportDay={props.onViewportDay}
        still={props.still}
        active={props.active}
        selected={props.selected}
        landing={props.landing}
        onSelect={props.onSelect}
        onPreviewFocus={props.onPreviewFocus}
        onPress={props.onPress}
        onWatch={props.onWatch}
        onWatchFull={props.onWatchFull}
        onTop={props.onTop}
        onNow={props.onNow}
        onTimeShift={props.onTimeShift}
        onGroups={props.onGroups}
        nativeGroups={props.nativeGroups}
        onTvGroups={props.onTvGroups}
        onTvHoldBack={props.onTvHoldBack}
        tvPreviewing={props.tvPreviewing}
        tvPanelOpen={props.tvPanelOpen}
        onTvOptions={props.onTvOptions}
        onRange={props.onRange}
        onVisible={props.onVisible}
        onViewport={props.onViewport}
      />
      {status && <View style={StyleSheet.absoluteFill}>{status}</View>}
      {props.dayFailed && <View style={{ position: 'absolute', bottom: 0, alignSelf: 'center' }}>
        <GuideStatus look={look} text={msg('ui.theGuideCouldnTBeLoadedCheckYourConnection')} onRetry={props.dayFailed} />
      </View>}
    </View>
  );
}

function PhoneGuideToolbar({ look, side, mode, onMode, touch, showGrid, expanded, toggleExpanded, rewind,
  favourites, toggleFavourites, filter, openGroups, model, viewportDay, pickDay, covered, jumpNow, guides,
  searchActive, onToggleSearch }: {
  look: GuideLook; side: number; mode: 'now' | 'guide'; onMode(value: 'now' | 'guide'): void;
  touch: boolean; showGrid: boolean; expanded: boolean; toggleExpanded(): void; rewind(): void;
  favourites: boolean; toggleFavourites(): void; filter: ChannelFilter; openGroups(): void;
  model: GuideModel; viewportDay?: number; pickDay(day: number): void; covered: boolean; jumpNow(): void; guides: ReactNode;
  searchActive: boolean; onToggleSearch(): void;
}) {
  const [width, setWidth] = useState(0);
  const [switchWidth, setSwitchWidth] = useState(0);
  const gap = 4;
  const count = phoneGuideActions(width, switchWidth, gap, PHONE_CONTROL.target) - (guides ? 1 : 0) - 1;
  const switcher = <Segments<'now' | 'guide'> look={look} label={msg('live.view')} value={mode} onPick={onMode}
    phone whole options={[
      { value: 'now', label: msg('live.onNow'), name: msg('live.onNow') },
      { value: 'guide', label: msg('live.guide'), name: msg('live.guide') },
    ]} />;
  const filterButton = <IconButton look={look} label={`${msg('live.filter')}: ${filterLabel(filter)}`} glyph="sliders"
    nativeID={GUIDE_GROUP_TRIGGER} color={filter === 'listed' || filter.startsWith('group:') ? look.accent : look.inkSecondary}
    onPress={openGroups} phone />;
  const day = touch ? <GuideChoiceButton look={look} label={msg('live.day')} glyph="calendar" testID="guide-day-menu"
    options={model.days.map(item => ({ value: item.offset, label: `${item.label} ${item.date}` }))}
    selected={viewportDay ?? model.day} onPick={pickDay} covered={covered} />
    : <DayMenu look={look} model={model} viewportDay={viewportDay} onPick={pickDay} covered={covered} />;
  const full = <IconButton look={look} label={msg(expanded ? 'live.exitFullGuide' : 'live.fullGuide')}
    glyph={expanded ? 'close' : 'layers'} on={expanded} onPress={toggleExpanded} phone />;
  return <View style={{ zIndex: 10, paddingHorizontal: side }}>
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: 'row', alignItems: 'center', minHeight: PHONE_CONTROL.target, gap }}>
      <View onLayout={event => setSwitchWidth(event.nativeEvent.layout.width)} style={{ flexShrink: 0 }}>{switcher}</View>
      <View style={{ flex: 1, marginLeft: -gap }} />
      {showGrid && touch && count >= (expanded ? 3 : 4) ? full : null}
      {showGrid && touch && count >= 5 ? <IconButton look={look} label={msg('live.backToTop')}
        glyph="arrow-up" onPress={rewind} phone /> : null}
      {!showGrid && count >= 2 ? <IconButton look={look} label={msg('live.favourites')} glyph="star-fill" on={favourites}
        color={favourites ? look.accent : look.inkSecondary} onPress={toggleFavourites} phone /> : null}
      {guides}
      <IconButton look={look} label={msg('ui.search')} glyph="search" on={searchActive}
        color={searchActive ? look.accent : look.inkSecondary} onPress={onToggleSearch} phone testID="guide-channel-search-toggle" />
      {count >= 1 ? filterButton : null}
      {showGrid && count >= 2 ? day : null}
      {showGrid && count >= (touch && expanded ? 4 : 3) ? <IconButton look={look} label={msg('live.jumpToNow')} glyph="clock" color={look.now}
        nativeID="guide-toolbar-now" onPress={jumpNow} phone /> : null}
    </View>
  </View>;
}

/** Route and foreground changes share the return policy for every mounted grid. */
function GuideReturnFocus({ shown, grid, place, followWatched, landOpening, landNow }: {
  shown: boolean;
  followWatched(): void;
  grid: React.RefObject<GridHandle | null>;
  place: React.RefObject<GuidePlaybackPlace | null>;
  landOpening(): boolean;
  landNow(): void;
}) {
  const covered = useGuideCovered();
  const foreground = useGuideInForeground();
  const routeVisible = shown && !covered;
  const visible = routeVisible && foreground;
  const [visit] = useState(() => guideReturnClock(visible));
  const land = useRef({ followWatched, landOpening, landNow });
  land.current = { followWatched, landOpening, landNow };
  useEffect(() => {
    if (!routeVisible) grid.current?.leaveGrid();
  }, [grid, routeVisible]);
  useLayoutEffect(() => {
    const returning = visit(visible);
    if (!visible) return;
    let frame: number | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    if (returning) land.current.followWatched();
    if (returning) frame = requestAnimationFrame(() => {
      if (land.current.landOpening()) return;
      if (returning === 'stale' && grid.current) {
        place.current = null;
        land.current.landNow();
      } else if (place.current) {
        const watched = place.current;
        const deadline = Date.now() + 2500;
        const restore = () => {
          if (grid.current?.restoreAfterPlayback(watched) || Date.now() >= deadline) {
            place.current = null;
          } else retry = setTimeout(restore, 50);
        };
        restore();
      }
    });
    return () => {
      // A navigator Activity can disconnect effects before sending a focus render.
      visit(false);
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(retry);
    };
  }, [grid, place, visible, visit]);
  return null;
}

function RetainedGuidePreview({ shown, render }: { shown: boolean; render(tile: TileView): ReactNode }) {
  const covered = useGuideCovered();
  const visible = shown && !covered;
  const tile = useLiveTile(true, visible);
  const last = useRef(tile);
  if (visible && !tile.fullscreen && !sameGuidePreview(last.current, tile)) last.current = tile;
  const retained = last.current;
  return useMemo(() => render(retained), [render, retained]);
}

/** The header keeps its height. Keep the existing preview player attached while its picture is hidden. */
function GuidePreviewPicture({ children }: { children: ReactNode }) {
  const lightweight = useGuideLightweight();
  const deferred = useDeferredValue(lightweight);
  return <View style={lightweight || deferred ? { display: 'none' } : undefined}>{children}</View>;
}
