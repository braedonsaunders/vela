// Shared single-row paused overlay primitive (Info | Chapters | Up next | Cast).
// Everything above the playback bar shares this one row: a compact left-aligned tab strip
// and the single active panel (Info or horizontally scrolling cards) to its right.
// Zero platform checks: all host capabilities, radii and sizes arrive through `look`.
import { Image as ExpoImage } from 'expo-image';
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  findNodeHandle,
  Image,
  ScrollView,
  Text,
  TVFocusGuideView,
  View,
  type ViewStyle,
} from 'react-native';
import { msg, type Card, type Person, type TrickplayFrame } from '@vela/core';
import { alpha } from '../../blocks/look';
import { FocusPressable } from '../../focus';
import { isFocusVisible } from '../../focus-visible';
import { roundedFill } from '../../rounded-fill';
import { initials } from '../../screen/pipes';
import { chapterAt, chapterProgress } from './chapters';
import { useChapterThumbnails } from './chapter-thumbnails';
import type { PlayQueue, PlayerChromeState } from './context';
import type { PlayerLook } from './look';
import {
  PAUSED_CAST_CREDIT_MAX_WIDTH,
  PAUSED_CAST_CREDIT_MIN_WIDTH,
  PAUSED_CAST_CREDIT_WIDTH,
} from './paused-cast-model';
import { PausedInfoContent } from './paused-info';
import { pausedInfoLayout } from './paused-info-model';
import {
  PAUSED_CAST_TEST_ID,
  PAUSED_CHAPTERS_TEST_ID,
  PAUSED_INFO_TEST_ID,
  PAUSED_PLAY_QUEUE_TEST_ID,
  PAUSED_RAIL_CARD_MAX_WIDTH,
  PAUSED_RAIL_CARD_MIN_WIDTH,
  PAUSED_RAIL_CARD_WIDTH,
  PAUSED_ROW_TEST_ID,
  PAUSED_TAB_TEST_ID,
  PAUSED_TAB_TOGGLE_TEST_ID,
  pausedRailEntryIndex,
  pausedRailGeometry,
  pausedRailStripLayout,
  pausedRowCardId,
  playQueueArtwork,
  playQueueMeta,
  railScrollOffset,
  type PausedCardTabKind,
  type PausedTabKind,
  type PausedRailLayout,
} from './paused-rails-model';
import { timecode, type ChapterMark, type PlayerView } from './present';

export interface PausedRowCardItem {
  key: string;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  accessibilityLabel: string;
  imageUri?: string;
  trickplayFrame?: TrickplayFrame;
  avatar?: { portrait: string; name: string };
  active?: boolean;
  progress?: number;
  disabled?: boolean;
  onPress?: () => void;
}

export interface PausedAccessoryRowProps {
  look: PlayerLook;
  tabs: readonly PausedTabKind[];
  activeTab: PausedTabKind;
  onSelectTab(tab: PausedTabKind): void;
  onCycleTab(): void;
  bottom: number;
  height: number;
  zIndex?: number;
  availableWidth: number;
  /** Info tab data. */
  episodeLine: string;
  onEpisodeFits?(fits: boolean): void;
  view: Pick<PlayerView, 'chapters' | 'position' | 'duration'>;
  /** Chapters tab data. */
  thumbnail?: PlayerChromeState['thumbnail'];
  seekDisabled: boolean;
  onSeek(seconds: number): void;
  /** Play Queue (Up next) tab data. */
  playQueue?: PlayQueue | null;
  /** Cast tab data. */
  cast?: { people: readonly Person[]; openPerson?(person: Person): void };
  /** Remembered card index per card tab. */
  remembered?: Partial<Record<PausedCardTabKind, number>>;
  onRememberCard?(tab: PausedCardTabKind, index: number): void;
  /** Native TV focus graph wiring (Up from timeline enters row; Down from row returns to timeline). */
  timelineNode?: number;
  onEntryNode?(tag: number | undefined): void;
  onFocusActivity?(): void;
}

function tabLabel(tab: PausedTabKind): string {
  switch (tab) {
    case 'info': return msg('player.pause.info');
    case 'chapters': return msg('ui.chapters');
    case 'playQueue': return msg('player.upNext');
    case 'cast': return msg('player.pausedCast');
  }
}

/**
 * Single paused accessory row directly above the timeline.
 * Renders at most one tab panel (Info | Chapters | Up next | Cast) beside a compact inline tab strip.
 */
export function PausedAccessoryRow({
  look,
  tabs,
  activeTab,
  onSelectTab,
  onCycleTab,
  bottom,
  height,
  zIndex,
  availableWidth,
  episodeLine,
  onEpisodeFits,
  view,
  thumbnail,
  seekDisabled,
  onSeek,
  playQueue,
  cast,
  remembered,
  onRememberCard,
  timelineNode,
  onEntryNode,
  onFocusActivity,
}: PausedAccessoryRowProps) {
  const [tabToggleNode, setTabToggleNode] = useState<number | undefined>();
  const [cardEntryNode, setCardEntryNode] = useState<number | undefined>();
  const [tabStripWidth, setTabStripWidth] = useState<number>();
  const [episodeMeasure, setEpisodeMeasure] = useState<{ line: string; width: number }>();
  const lastReportedEntry = useRef<number | undefined>(undefined);

  const hasTabStrip = tabs.length > 1;
  const geom = pausedRailGeometry(look.radiusCard, look.size);
  const infoInset = hasTabStrip ? look.size(8) : geom.cardInset;
  const borderWidth = 1;
  const innerWidth = Math.max(0, availableWidth - borderWidth * 2);
  const dividerWidth = 1 + look.size(4);
  const tabsWidth = hasTabStrip ? tabStripWidth ?? 0 : 0;
  const episodeWidth = episodeLine && episodeMeasure?.line === episodeLine ? episodeMeasure.width : 0;
  const infoLayout = activeTab === 'info'
    ? pausedInfoLayout(innerWidth, tabsWidth, episodeWidth,
      infoInset * 2 + (hasTabStrip ? dividerWidth : 0))
    : undefined;
  const episodeFits = infoLayout?.showEpisode;
  useEffect(() => {
    if (episodeFits !== undefined) onEpisodeFits?.(episodeFits);
  }, [episodeFits, onEpisodeFits]);
  const cardHeight = Math.max(look.size(38), height - (geom.rowPadding + borderWidth) * 2);
  const currentChapter = chapterAt(view.chapters, view.position);
  const trickplayFrames = useChapterThumbnails(
    activeTab === 'chapters' ? view.chapters : EMPTY_CHAPTERS,
    currentChapter,
    activeTab === 'chapters' ? thumbnail : undefined,
  );

  const cardItems = useMemo<PausedRowCardItem[]>(() => {
    if (activeTab === 'chapters') {
      return view.chapters.map((chapter, index) => {
        const start = timecode(chapter.seconds);
        const active = index === currentChapter;
        return {
          key: chapter.id,
          eyebrow: start,
          title: chapter.name,
          accessibilityLabel: `${start}, ${chapter.name}`,
          imageUri: chapter.thumbnail,
          trickplayFrame: chapter.thumbnail ? undefined : trickplayFrames.get(chapter.id),
          active,
          progress: active ? chapterProgress(view.chapters, index, view.position, view.duration) : undefined,
          disabled: seekDisabled,
          onPress: () => onSeek(chapter.seconds),
        };
      });
    }
    if (activeTab === 'playQueue') {
      return (playQueue?.episodes ?? []).map((episode: Card) => {
        const meta = playQueueMeta(episode, (season, number) => msg('player.nextEpisodeNumber', { season, episode: number }));
        const art = playQueueArtwork(episode);
        return {
          key: episode.id,
          eyebrow: meta,
          title: episode.name,
          accessibilityLabel: [meta, episode.name].filter(Boolean).join(', '),
          imageUri: art || undefined,
          onPress: () => playQueue?.play(episode),
        };
      });
    }
    if (activeTab === 'cast') {
      const openPerson = cast?.openPerson;
      return (cast?.people ?? []).map((person, index) => ({
        key: `${person.id || person.name}-${index}`,
        title: person.name,
        subtitle: person.role,
        accessibilityLabel: [person.name, person.role].filter(Boolean).join(', '),
        avatar: { portrait: person.portrait, name: person.name },
        onPress: person.canOpen && openPerson ? () => openPerson(person) : undefined,
      }));
    }
    return [];
  }, [activeTab, cast, currentChapter, onSeek, playQueue, seekDisabled, trickplayFrames, view.chapters, view.duration, view.position]);

  const attachTabToggle = useCallback((node: ComponentRef<typeof FocusPressable> | null) => {
    // Native view tags exist only where the TV focus engine reads them (findNodeHandle throws on web).
    const tag = node && look.tv ? (findNodeHandle(node as never) ?? undefined) : undefined;
    setTabToggleNode(previous => (previous === tag ? previous : tag));
  }, [look.tv]);

  useEffect(() => {
    if (!hasTabStrip) setTabToggleNode(undefined);
  }, [hasTabStrip]);

  useEffect(() => {
    if (activeTab === 'info') setCardEntryNode(undefined);
  }, [activeTab]);

  // Report the native TV entry tag for Up from the scrubber.
  const entryTag = activeTab === 'info'
    ? (hasTabStrip ? tabToggleNode : undefined)
    : (cardEntryNode ?? (hasTabStrip ? tabToggleNode : undefined));

  useEffect(() => {
    if (lastReportedEntry.current === entryTag) return;
    lastReportedEntry.current = entryTag;
    onEntryNode?.(entryTag);
  }, [entryTag, onEntryNode]);

  useEffect(() => () => {
    if (lastReportedEntry.current !== undefined) {
      lastReportedEntry.current = undefined;
      onEntryNode?.(undefined);
    }
  }, [onEntryNode]);

  const handleRememberCard = useCallback((index: number) => {
    if (activeTab !== 'info') onRememberCard?.(activeTab, index);
  }, [activeTab, onRememberCard]);

  if (availableWidth <= 0) return null;

  const sizeKey = look.small ? 'small' : 'regular';
  const cardGap = look.size(activeTab === 'cast' ? 6 : 8);
  const baseCardWidth = activeTab === 'cast'
    ? look.size(PAUSED_CAST_CREDIT_WIDTH[sizeKey])
    : look.size(PAUSED_RAIL_CARD_WIDTH[sizeKey]);
  const minCardWidth = activeTab === 'cast'
    ? look.size(PAUSED_CAST_CREDIT_MIN_WIDTH[sizeKey])
    : look.size(PAUSED_RAIL_CARD_MIN_WIDTH[sizeKey]);
  const maxCardWidth = activeTab === 'cast'
    ? look.size(PAUSED_CAST_CREDIT_MAX_WIDTH[sizeKey])
    : look.size(PAUSED_RAIL_CARD_MAX_WIDTH[sizeKey]);

  // Size the cards from the space left after the tabs, then use that same layout for the shell and scroller.
  const showDivider = hasTabStrip && (activeTab === 'info' ? episodeFits === true : cardItems.length > 0);
  const cardStart = tabsWidth + (showDivider ? dividerWidth : 0);
  const leadingPadding = hasTabStrip ? look.size(2) : geom.rowPadding;
  const cardLayout = pausedRailStripLayout(
    cardItems.length, innerWidth - cardStart, baseCardWidth, minCardWidth, maxCardWidth,
    cardGap, leadingPadding, geom.rowPadding,
  );
  const contentWidth = infoLayout?.width ?? Math.min(innerWidth, cardStart + cardLayout.stripWidth);
  const waitingForTabs = hasTabStrip && tabStripWidth === undefined;
  const rowWidth = waitingForTabs ? availableWidth : Math.min(availableWidth, contentWidth + borderWidth * 2);

  const content = (
    <>
      {hasTabStrip ? (
        <View
          pointerEvents="box-none"
          onLayout={event => setTabStripWidth(event.nativeEvent.layout.width)}
          style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0 }}
        >
          <PausedTabStrip
            look={look}
            tabs={tabs}
            activeTab={activeTab}
            cardRadius={geom.cardRadius}
            thumbRadius={geom.thumbRadius}
            attachToggle={attachTabToggle}
            toggleNode={tabToggleNode}
            nextFocusRight={activeTab !== 'info' ? cardEntryNode : undefined}
            nextFocusDown={timelineNode}
            onSelectTab={onSelectTab}
            onCycleTab={onCycleTab}
            onFocusActivity={onFocusActivity}
          />
        </View>
      ) : null}
      {showDivider ? (
        <View
          pointerEvents="none"
          style={{
            width: 1,
            height: Math.round(height * 0.52),
            backgroundColor: look.glassEdge,
            marginRight: look.size(4),
            flexShrink: 0,
          }}
        />
      ) : null}
      {activeTab === 'info' ? (
        episodeLine ? <PausedInfoContent
          look={look}
          episodeLine={episodeLine}
          inset={infoInset}
          showEpisode={episodeFits === true}
          onEpisodeWidth={width => setEpisodeMeasure({ line: episodeLine, width })}
        /> : null
      ) : (
        <PausedRowCards
          key={activeTab}
          kind={activeTab}
          testID={activeTab === 'chapters' ? PAUSED_CHAPTERS_TEST_ID : activeTab === 'playQueue' ? PAUSED_PLAY_QUEUE_TEST_ID : PAUSED_CAST_TEST_ID}
          accessibilityLabel={tabLabel(activeTab)}
          look={look}
          items={cardItems}
          cardHeight={cardHeight}
          layout={cardLayout}
          gap={cardGap}
          rowPadding={geom.rowPadding}
          leadingPadding={leadingPadding}
          cardRadius={geom.cardRadius}
          thumbRadius={geom.thumbRadius}
          cardInset={geom.cardInset}
          defaultIndex={activeTab === 'chapters' ? currentChapter : 0}
          rememberedIndex={remembered?.[activeTab]}
          leftEscapeNode={hasTabStrip ? tabToggleNode : undefined}
          nextFocusDown={timelineNode}
          onEntryNode={setCardEntryNode}
          onRememberIndex={handleRememberCard}
          onFocusActivity={onFocusActivity}
        />
      )}
    </>
  );

  const shellStyle = {
    position: 'absolute' as const,
    left: look.gutter,
    bottom,
    height,
    zIndex,
    width: rowWidth,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderRadius: geom.rowRadius,
    // Keep the same dark contrast floor as the controls on a white frame, even without blur.
    backgroundColor: contentWidth || waitingForTabs ? alpha(look.page, 0.82) : 'transparent',
    borderWidth,
    borderColor: contentWidth || waitingForTabs ? look.glassEdge : 'transparent',
    backdropFilter: contentWidth || waitingForTabs ? 'blur(16px)' : undefined,
    overflow: 'hidden' as const,
  } satisfies ViewStyle & { backdropFilter?: string };

  const panel = (
    <View
      testID={activeTab === 'info' ? PAUSED_INFO_TEST_ID : undefined}
      pointerEvents="box-none"
      style={{ flex: 1, height: '100%', flexDirection: 'row', alignItems: 'center' }}
    >
      {content}
    </View>
  );

  if (look.tv && TVFocusGuideView) {
    return (
      <TVFocusGuideView
        testID={PAUSED_ROW_TEST_ID}
        autoFocus
        trapFocusLeft
        trapFocusRight
        style={shellStyle}
      >
        {panel}
      </TVFocusGuideView>
    );
  }

  return (
    <View testID={PAUSED_ROW_TEST_ID} pointerEvents="box-none" style={shellStyle}>
      {panel}
    </View>
  );
}

const EMPTY_CHAPTERS: readonly ChapterMark[] = [];

interface PausedTabStripProps {
  look: PlayerLook;
  tabs: readonly PausedTabKind[];
  activeTab: PausedTabKind;
  cardRadius: number;
  thumbRadius: number;
  attachToggle(node: ComponentRef<typeof FocusPressable> | null): void;
  toggleNode?: number;
  nextFocusRight?: number;
  nextFocusDown?: number;
  onSelectTab(tab: PausedTabKind): void;
  onCycleTab(): void;
  onFocusActivity?(): void;
}

/**
 * Compact left-aligned tab strip inside the single paused row ("Info · Chapters · Up next · Cast").
 * - Ten-foot / TV: one stable focusable toggle at row start that cycles tabs on Select.
 * - Touch / mouse: directly tappable labels for each available tab.
 */
function PausedTabStrip({
  look,
  tabs,
  activeTab,
  cardRadius,
  thumbRadius,
  attachToggle,
  toggleNode,
  nextFocusRight,
  nextFocusDown,
  onSelectTab,
  onCycleTab,
  onFocusActivity,
}: PausedTabStripProps) {
  const [toggleFocused, setToggleFocused] = useState(false);
  const labelSize = look.small ? 10 : 12;
  const labelPadX = look.size(look.small ? 5 : 8);
  const labelPadY = look.size(look.small ? 3 : 5);
  const activeIndex = tabs.indexOf(activeTab);
  const separator = (index: number) => index > 0 ? (
    <Text
      accessible={false}
      style={[
        look.text(labelSize, 500, look.inkQuiet),
        { opacity: activeIndex === index || activeIndex === index - 1 ? 0 : 0.6 },
      ]}
    >
      ·
    </Text>
  ) : null;

  if (look.tenFoot) {
    return (
      <FocusPressable
        ref={attachToggle}
        testID={PAUSED_TAB_TOGGLE_TEST_ID}
        accessibilityRole="button"
        accessibilityLabel={tabs.map(tabLabel).join(', ')}
        nextFocusLeft={look.tv ? toggleNode : undefined}
        nextFocusRight={look.tv ? (nextFocusRight ?? toggleNode) : undefined}
        nextFocusUp={look.tv ? toggleNode : undefined}
        nextFocusDown={look.tv ? nextFocusDown : undefined}
        onPress={onCycleTab}
        onFocus={event => {
          setToggleFocused(look.tv || isFocusVisible(event.currentTarget));
          onFocusActivity?.();
        }}
        onPointerDown={() => setToggleFocused(false)}
        onBlur={() => setToggleFocused(false)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          flexShrink: 0,
          gap: look.size(2),
          marginLeft: look.size(6),
          marginRight: look.size(4),
          paddingHorizontal: look.size(4),
          paddingVertical: look.size(4),
          borderRadius: cardRadius,
          borderWidth: 1.5,
          borderColor: toggleFocused ? look.ink : 'transparent',
          backgroundColor: toggleFocused ? look.control : 'transparent',
        }}
      >
        {tabs.map((tab, index) => {
          const active = tab === activeTab;
          return (
            <Fragment key={tab}>
              {separator(index)}
              <View
                style={{
                  paddingHorizontal: labelPadX,
                  paddingVertical: labelPadY,
                  ...roundedFill(thumbRadius, active ? (toggleFocused ? look.ink : look.controlHover) : undefined),
                }}
              >
                <Text
                  numberOfLines={1}
                  style={look.text(
                    labelSize,
                    600,
                    active ? (toggleFocused ? look.inkInverse : look.ink) : (toggleFocused ? look.inkSecondary : look.inkQuiet),
                  )}
                >
                  {tabLabel(tab)}
                </Text>
              </View>
            </Fragment>
          );
        })}
      </FocusPressable>
    );
  }

  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        gap: look.size(2),
        paddingLeft: look.size(look.small ? 6 : 10),
        paddingRight: look.size(look.small ? 4 : 6),
      }}
    >
      {tabs.map((tab, index) => (
        <Fragment key={tab}>
          {separator(index)}
          <TabLabelButton
            testID={PAUSED_TAB_TEST_ID[tab]}
            look={look}
            label={tabLabel(tab)}
            active={tab === activeTab}
            fontSize={labelSize}
            padX={labelPadX}
            padY={labelPadY}
            radius={thumbRadius}
            onPress={() => onSelectTab(tab)}
          />
        </Fragment>
      ))}
    </View>
  );
}

function TabLabelButton({
  testID,
  look,
  label,
  active,
  fontSize,
  padX,
  padY,
  radius,
  onPress,
}: {
  testID: string;
  look: PlayerLook;
  label: string;
  active: boolean;
  fontSize: number;
  padX: number;
  padY: number;
  radius: number;
  onPress(): void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <FocusPressable
      testID={testID}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onFocus={event => setFocused(isFocusVisible(event.currentTarget))}
      onPointerDown={() => setFocused(false)}
      onBlur={() => setFocused(false)}
      style={{
        paddingHorizontal: padX,
        paddingVertical: padY,
        borderRadius: radius,
        backgroundColor: focused ? look.ink : active || hovered ? look.controlHover : 'transparent',
      }}
    >
      <Text
        numberOfLines={1}
        style={look.text(fontSize, 600, focused ? look.inkInverse : active || hovered ? look.ink : look.inkQuiet)}
      >
        {label}
      </Text>
    </FocusPressable>
  );
}

interface PausedRowCardsProps {
  kind: PausedCardTabKind;
  testID: string;
  accessibilityLabel: string;
  look: PlayerLook;
  items: readonly PausedRowCardItem[];
  cardHeight: number;
  layout: PausedRailLayout;
  gap: number;
  rowPadding: number;
  leadingPadding: number;
  cardRadius: number;
  thumbRadius: number;
  cardInset: number;
  defaultIndex: number;
  rememberedIndex?: number;
  leftEscapeNode?: number;
  nextFocusDown?: number;
  onEntryNode(tag: number | undefined): void;
  onRememberIndex(index: number): void;
  onFocusActivity?(): void;
}

/** Horizontally scrolling single-row cards shared by Chapters, Up next and Cast. */
function PausedRowCards({
  kind,
  testID,
  accessibilityLabel,
  look,
  items,
  cardHeight,
  layout,
  gap,
  rowPadding,
  leadingPadding,
  cardRadius,
  thumbRadius,
  cardInset,
  defaultIndex,
  rememberedIndex,
  leftEscapeNode,
  nextFocusDown,
  onEntryNode,
  onRememberIndex,
  onFocusActivity,
}: PausedRowCardsProps) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const nodesRef = useRef<Map<number, number>>(new Map());
  const lastReported = useRef<number | undefined>(undefined);
  const [nodeVersion, setNodeVersion] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);

  const entryIndex = pausedRailEntryIndex(kind, items.length, rememberedIndex, defaultIndex);

  useEffect(() => {
    const tag = entryIndex >= 0 ? nodesRef.current.get(entryIndex) : undefined;
    if (lastReported.current === tag) return;
    lastReported.current = tag;
    onEntryNode(tag);
  }, [entryIndex, nodeVersion, onEntryNode]);

  useEffect(() => () => {
    if (lastReported.current !== undefined) {
      lastReported.current = undefined;
      onEntryNode(undefined);
    }
  }, [onEntryNode]);

  const initialScroll = useRef(false);
  useEffect(() => {
    if (initialScroll.current || viewportWidth <= 0 || !layout.scrollable || entryIndex <= 0) return;
    initialScroll.current = true;
    const x = railScrollOffset(entryIndex, items.length, layout.cardWidth, gap, leadingPadding, viewportWidth, rowPadding);
    if (x > 0) scroller.current?.scrollTo({ x, animated: false });
  }, [entryIndex, gap, items.length, layout.cardWidth, layout.scrollable, leadingPadding, rowPadding, viewportWidth]);

  const registerCard = useCallback((index: number, ref: ComponentRef<typeof FocusPressable> | null) => {
    // Native view tags exist only where the TV focus engine reads them (findNodeHandle throws on web).
    const tag = ref && look.tv ? (findNodeHandle(ref as never) ?? undefined) : undefined;
    const prev = nodesRef.current.get(index);
    if (tag === undefined) {
      if (prev !== undefined) {
        nodesRef.current.delete(index);
        setNodeVersion(v => v + 1);
      }
      return;
    }
    if (prev !== tag) {
      nodesRef.current.set(index, tag);
      setNodeVersion(v => v + 1);
    }
  }, [look.tv]);

  const handleCardFocus = useCallback((index: number, visible: boolean) => {
    onRememberIndex(index);
    onFocusActivity?.();
    // A pointer press focuses too; moving the row then would pull the card away before the release.
    if (visible && viewportWidth > 0 && layout.scrollable) {
      const x = railScrollOffset(index, items.length, layout.cardWidth, gap, leadingPadding, viewportWidth, rowPadding);
      scroller.current?.scrollTo({ x, animated: !look.still });
    }
  }, [gap, items.length, layout.cardWidth, layout.scrollable, leadingPadding, look.still, onFocusActivity, onRememberIndex, rowPadding, viewportWidth]);

  return (
    <View
      testID={testID}
      pointerEvents="box-none"
      onLayout={event => {
        const w = event.nativeEvent.layout.width;
        setViewportWidth(prev => (prev === w ? prev : w));
      }}
      style={{ flex: 1, minWidth: 0, height: '100%' }}
    >
      <ScrollView
        ref={scroller}
        horizontal
        scrollEnabled={viewportWidth <= 0 || layout.scrollable}
        showsHorizontalScrollIndicator={false}
        removeClippedSubviews={false}
        accessibilityLabel={accessibilityLabel}
        style={{ flex: 1, height: '100%' }}
        contentContainerStyle={{
          gap,
          paddingLeft: leadingPadding,
          paddingRight: rowPadding,
          paddingVertical: rowPadding,
          alignItems: 'center',
          flexGrow: 0,
        }}
      >
        {items.map((item, index) => {
          const ownTag = nodesRef.current.get(index);
          const leftTag = index > 0 ? nodesRef.current.get(index - 1) : (leftEscapeNode ?? ownTag);
          const rightTag = index + 1 < items.length ? nodesRef.current.get(index + 1) : ownTag;
          return (
            <PausedRowCard
              key={item.key}
              index={index}
              testID={pausedRowCardId(kind, index)}
              look={look}
              item={item}
              width={layout.cardWidth}
              minWidth={layout.minCardWidth}
              maxWidth={layout.maxCardWidth}
              height={cardHeight}
              cardRadius={cardRadius}
              thumbRadius={thumbRadius}
              cardInset={cardInset}
              nextFocusUp={look.tv ? ownTag : undefined}
              nextFocusDown={look.tv ? nextFocusDown : undefined}
              nextFocusLeft={look.tv ? leftTag : undefined}
              nextFocusRight={look.tv ? rightTag : undefined}
              onRegister={registerCard}
              onFocusCard={handleCardFocus}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

interface CardProps {
  index: number;
  testID: string;
  look: PlayerLook;
  item: PausedRowCardItem;
  width: number;
  minWidth: number;
  maxWidth: number;
  height: number;
  cardRadius: number;
  thumbRadius: number;
  cardInset: number;
  nextFocusUp?: number;
  nextFocusDown?: number;
  nextFocusLeft?: number;
  nextFocusRight?: number;
  onRegister(index: number, ref: ComponentRef<typeof FocusPressable> | null): void;
  onFocusCard(index: number, visible: boolean): void;
}

function PausedRowCard({
  index,
  testID,
  look,
  item,
  width,
  minWidth,
  maxWidth,
  height,
  cardRadius,
  thumbRadius,
  cardInset,
  nextFocusUp,
  nextFocusDown,
  nextFocusLeft,
  nextFocusRight,
  onRegister,
  onFocusCard,
}: CardProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [failedUri, setFailedUri] = useState('');

  const attachRef = useCallback((node: ComponentRef<typeof FocusPressable> | null) => {
    onRegister(index, node);
  }, [index, onRegister]);

  const thumbPad = look.size(look.small ? 3 : 4);
  const thumbHeight = Math.max(look.size(28), height - thumbPad * 2 - 2);
  const thumbWidth = Math.round(thumbHeight * (16 / 9));
  const hasImage = !!item.imageUri && item.imageUri !== failedUri;
  const interactive = !!item.onPress && !item.disabled;

  let media: ReactNode = null;
  if (item.avatar) {
    const photo = Math.max(look.size(28), height - look.size(14));
    const hasPortrait = !!item.avatar.portrait && item.avatar.portrait !== failedUri;
    media = (
      <View
        style={{
          width: photo,
          height: photo,
          borderRadius: photo / 2,
          overflow: 'hidden',
          flexShrink: 0,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: look.raised,
        }}
      >
        {hasPortrait ? (
          <Image
            testID="player-cast-photo"
            source={{ uri: item.avatar.portrait }}
            style={{ width: photo, height: photo }}
            onError={() => setFailedUri(item.avatar!.portrait)}
          />
        ) : (
          <Text
            testID="player-cast-initials"
            style={look.text(12, 650, look.ink)}
          >
            {initials(item.avatar.name)}
          </Text>
        )}
      </View>
    );
  } else if (hasImage) {
    media = (
      <View
        style={{
          width: thumbWidth,
          height: thumbHeight,
          borderRadius: thumbRadius,
          overflow: 'hidden',
          backgroundColor: look.raised,
          flexShrink: 0,
        }}
      >
        <ExpoImage
          source={{ uri: item.imageUri }}
          contentFit="cover"
          transition={0}
          style={{ width: thumbWidth, height: thumbHeight }}
          onError={() => setFailedUri(item.imageUri ?? '')}
        />
      </View>
    );
  } else if (item.trickplayFrame) {
    media = (
      <TrickplayThumb
        frame={item.trickplayFrame}
        width={thumbWidth}
        height={thumbHeight}
        radius={thumbRadius}
        background={look.raised}
      />
    );
  }

  return (
    <FocusPressable
      ref={attachRef}
      testID={testID}
      accessibilityRole={item.onPress ? 'button' : 'text'}
      accessibilityLabel={item.accessibilityLabel}
      accessibilityState={{ selected: !!item.active, disabled: !!item.disabled }}
      focusable={look.tenFoot || interactive}
      disabled={item.disabled}
      nextFocusUp={nextFocusUp}
      nextFocusDown={nextFocusDown}
      nextFocusLeft={nextFocusLeft}
      nextFocusRight={nextFocusRight}
      onPress={item.onPress}
      onHoverIn={interactive ? () => setHovered(true) : undefined}
      onHoverOut={interactive ? () => setHovered(false) : undefined}
      onFocus={event => {
        const visible = look.tv || isFocusVisible(event.currentTarget);
        setFocused(visible);
        onFocusCard(index, visible);
      }}
      onPointerDown={() => setFocused(false)}
      onBlur={() => setFocused(false)}
      style={{
        width,
        minWidth,
        maxWidth,
        height,
        flexGrow: 0,
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: look.size(8),
        paddingVertical: thumbPad,
        paddingLeft: item.avatar ? look.size(6) : media ? thumbPad : cardInset,
        paddingRight: cardInset,
        borderRadius: cardRadius,
        overflow: 'hidden',
        borderWidth: 1,
        borderColor: focused ? look.ink : item.active ? look.glassEdgeStrong : look.glassEdge,
        backgroundColor: focused ? look.ink : hovered || item.active ? look.controlHover : look.glass,
      }}
    >
      {media}
      <View style={{ flex: 1, minWidth: 0, gap: look.size(1) }}>
        {item.eyebrow ? (
          <Text
            numberOfLines={1}
            style={[
              look.text(look.small ? 10 : 11, 650, focused ? look.inkInverse : item.active ? look.accent : look.inkQuiet),
              { fontVariant: ['tabular-nums'] },
            ]}
          >
            {item.eyebrow}
          </Text>
        ) : null}
        <Text
          numberOfLines={1}
          style={look.text(look.small ? 12 : 13, 600, focused ? look.inkInverse : look.ink)}
        >
          {item.title}
        </Text>
        {item.subtitle ? (
          <Text
            numberOfLines={1}
            style={look.text(look.small ? 10 : 11, 450, focused ? look.inkInverse : look.inkSecondary)}
          >
            {item.subtitle}
          </Text>
        ) : null}
      </View>
      {item.active && item.progress !== undefined ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            height: look.size(3),
            width: `${Math.max(0, Math.min(1, item.progress)) * 100}%`,
            backgroundColor: look.accent,
          }}
        />
      ) : null}
    </FocusPressable>
  );
}

function TrickplayThumb({
  frame,
  width,
  height,
  radius,
  background,
}: {
  frame: TrickplayFrame;
  width: number;
  height: number;
  radius: number;
  background: string;
}) {
  const source = useMemo(() => ({ uri: frame.uri }), [frame.uri]);
  return (
    <View
      style={{
        width,
        height,
        borderRadius: radius,
        overflow: 'hidden',
        backgroundColor: background,
        flexShrink: 0,
      }}
    >
      <ExpoImage
        source={source}
        contentFit="fill"
        cachePolicy="memory"
        transition={0}
        style={{
          position: 'absolute',
          width: width * frame.columns,
          height: height * frame.rows,
          left: -frame.column * width,
          top: -frame.row * height,
        }}
      />
    </View>
  );
}
