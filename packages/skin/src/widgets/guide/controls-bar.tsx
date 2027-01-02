import { listItemForEvent } from '../../native-list-model';
import { useNativeList } from '../../native-list';
import { controlHeight } from '../../control-height';
// The guide's controls: chips, pills and the pieces of its toolbar (days, the time stepper,
// "Now", zoom, full guide, favourites, the channel filter and the owner's named Guides).
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, TVFocusGuideView, useWindowDimensions, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { msg, type GuideModel } from '@vela/core';
import { dayChipOffset, type ChannelFilter } from './geometry';
import type { GuideLook } from './look';
import { Glyph, Line, Press, type Interaction } from './parts';
import { holdBack } from '../../menu-key';
import { GuideRegion, useGuideNavigation } from './focus';
import { useHost } from '../../host';
import { blurSurfaceBackground } from '../../backdrop-blur';
import { guideDaysFit, guideMenuFrame, TOUCH_GUIDE_TOOLBAR, TOUCH_GUIDE_TOOLBAR_GAP } from './phone-layout';
import { menuRoom } from './geometry';

/** The compact scale on a phone (vela-base/look.ts `phone`): 36pt controls whose touch reaches 44pt. */
export const COMPACT = { size: 36, slop: { top: 4, bottom: 4, left: 4, right: 4 } } as const;

export const PHONE_CONTROL = { size: 28, target: 44, slop: { top: 8, bottom: 8 } } as const;

const ring = (look: GuideLook, focused: boolean) =>
  focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined;

/** A pill chip: a day, "Now", a filter. */
export function Chip({
  look,
  label,
  on,
  onPress,
  onLayout,
  children,
  height = 44,
  nativeID,
  sectionEntry,
  compact = false,
  phone = false,
}: {
  look: GuideLook;
  label: string;
  on?: boolean;
  onPress(): void;
  onLayout?(event: LayoutChangeEvent): void;
  children: React.ReactNode;
  height?: number;
  nativeID?: string;
  sectionEntry?: boolean;
  /** A phone's chip: drawn 36pt tall, reaching the 44pt touch target (COMPACT). */
  compact?: boolean;
  phone?: boolean;
}) {
  if (compact) height = COMPACT.size;
  if (phone) height = PHONE_CONTROL.size;
  return (
    <Press
      lift
      nativeID={nativeID}
      sectionEntry={sectionEntry}
      label={label}
      selected={on}
      onPress={onPress}
      onLayout={onLayout}
      hitSlop={phone ? PHONE_CONTROL.slop : compact ? COMPACT.slop : undefined}
      style={({ hovered, focused, pressed }: Interaction) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        ...controlHeight(height),
        paddingHorizontal: 14,
        flexShrink: 0,
        borderRadius: look.radiusControl,
        borderWidth: 1,
        borderColor: on ? look.ink : hovered ? look.edgeStrong : look.edge,
        backgroundColor: on ? look.ink : look.control,
        transform: [{ scale: pressed ? 0.97 : 1 }],
        boxShadow: ring(look, focused),
      })}
    >
      {children}
    </Press>
  );
}

export function IconButton({
  look,
  label,
  glyph,
  onPress,
  on,
  color,
  compact = false,
  phone = false,
  testID,
  nativeID,
  dimmed,
  round = false,
}: {
  look: GuideLook;
  label: string;
  glyph: string;
  onPress(): void;
  on?: boolean;
  color?: string;
  compact?: boolean;
  phone?: boolean;
  testID?: string;
  nativeID?: string;
  dimmed?: boolean;
  round?: boolean;
}) {
  const size = phone ? PHONE_CONTROL.size : round ? 44 : compact ? COMPACT.size : 44;
  return (
    <Press
      lift
      label={label}
      toggled={on}
      testID={testID}
      nativeID={nativeID}
      role="button"
      onPress={onPress}
      hitSlop={phone ? PHONE_CONTROL.slop : round ? undefined : compact ? COMPACT.slop : undefined}
      style={({ hovered, focused, pressed }) => ({
        width: phone ? PHONE_CONTROL.target : size,
        opacity: dimmed ? 0.6 : 1,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        borderRadius: round ? size / 2 : look.radiusControl,
        borderWidth: 1,
        borderColor: look.edge,
        backgroundColor: hovered ? look.controlHover : look.control,
        transform: [{ scale: pressed ? 0.94 : 1 }],
        boxShadow: focused ? `0px 0px 0px 2px ${look.accent}` : undefined,
      })}
    >
      <Glyph name={glyph} size={compact || phone ? 15 : 16} color={color ?? look.ink} />
    </Press>
  );
}

export function DayChips({
  look,
  model,
  viewportDay,
  onPick,
  side,
  reveal,
  compact = false,
  fadeEdges = false,
}: {
  look: GuideLook;
  model: GuideModel;
  viewportDay?: number;
  onPick(day: number): void;
  side: number;
  reveal: number;
  compact?: boolean;
  fadeEdges?: boolean;
}) {
  const shownDay = viewportDay ?? model.day;
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const metrics = useRef({ offset: 0, width: 0, content: 0 });
  const layouts = useRef(new Map<number, { x: number; width: number }>());
  const pendingReveal = useRef(true);
  const [edges, setEdges] = useState({ left: false, right: false });
  const revealSelected = () => {
    const chip = layouts.current.get(shownDay);
    const view = strip.current;
    const metricsNow = metrics.current;
    if (!pendingReveal.current || !chip || !view || !metricsNow.width || !metricsNow.content) return;
    pendingReveal.current = false;
    // A browser reports a scroll late: Now pressed right after one still has to bring the day back.
    const node = Platform.OS === 'web' ? view.getScrollableNode() as { scrollLeft?: number } | null : null;
    if (node?.scrollLeft !== undefined) metricsNow.offset = node.scrollLeft;
    const x = dayChipOffset(chip.x, chip.width, metricsNow.offset, metricsNow.width, metricsNow.content);
    if (Math.abs(x - metricsNow.offset) < 0.5) return;
    metricsNow.offset = x;
    view.scrollTo({ x, animated: false });
  };
  const updateMetrics = (change: Partial<typeof metrics.current>) => {
    const prior = metrics.current;
    if (change.width !== undefined && change.width !== prior.width ||
        change.content !== undefined && change.content !== prior.content) pendingReveal.current = true;
    Object.assign(prior, change);
    if (change.offset === undefined) revealSelected();
    if (!fadeEdges) return;
    const { offset, width, content } = prior;
    const left = offset > 1;
    const right = content - width - offset > 1;
    setEdges(old => old.left === left && old.right === right ? old : { left, right });
  };
  useLayoutEffect(() => {
    pendingReveal.current = true;
    revealSelected();
  }, [shownDay, reveal]);
  const chips = (
    <ScrollView
      ref={strip}
      horizontal
      scrollsToTop={false}
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 1 }}
      // A compact chip's touch reaches past its edge: the strip holds that reach, so it is not clipped.
      contentContainerStyle={{ gap: 6, alignItems: 'center', paddingHorizontal: side, paddingVertical: compact ? COMPACT.slop.top : 0 }}
      onLayout={e => updateMetrics({ width: e.nativeEvent.layout.width })}
      onContentSizeChange={content => updateMetrics({ content })}
      onScroll={e => updateMetrics({ offset: e.nativeEvent.contentOffset.x })}
      scrollEventThrottle={16}
      accessibilityLabel={msg('live.day')}
    >
      {model.days.map(d => {
        const on = d.offset === shownDay;
        return (
          <Chip key={d.offset} look={look} label={`${d.label} ${d.date}`} on={on} onPress={() => onPick(d.offset)} compact={compact}
            onLayout={event => {
              const { x, width } = event.nativeEvent.layout;
              const previous = layouts.current.get(d.offset);
              layouts.current.set(d.offset, { x, width });
              if (on && (previous?.x !== x || previous.width !== width)) {
                pendingReveal.current = true;
                revealSelected();
              }
            }}>
            <Line look={look} size={13} weight={650} color={on ? look.inkInverse : look.ink}>
              {d.label}
            </Line>
            {d.offset < 0 || d.offset > 1 ? (
              <Line look={look} size={12} color={on ? look.inkInverse : look.inkSecondary}>
                {d.date}
              </Line>
            ) : null}
          </Chip>
        );
      })}
    </ScrollView>
  );
  if (!fadeEdges) return chips;
  return (
    <View style={{ flexShrink: 1, minWidth: 0 }}>
      {chips}
      {(['left', 'right'] as const).map(edge => edges[edge] ? (
        <LinearGradient key={edge} pointerEvents="none"
          colors={['transparent', look.page]}
          start={{ x: edge === 'left' ? 1 : 0, y: 0.5 }}
          end={{ x: edge === 'left' ? 0 : 1, y: 0.5 }}
          style={{ position: 'absolute', [edge]: 0, top: 0, bottom: 0, width: 36 }} />
      ) : null)}
    </View>
  );
}

/** "Now", with a pulsing dot unless motion is reduced. */
export function NowChip({ look, still, onPress, compact = false, sectionEntry }: { look: GuideLook; still: boolean; onPress(): void; compact?: boolean; sectionEntry?: boolean }) {
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    pulse.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.out(Easing.quad) }), -1, false);
    return () => cancelAnimation(pulse);
  }, [still, pulse]);
  const ripple = useAnimatedStyle(() => ({
    opacity: pulse.value < 0.7 ? 1 - pulse.value / 0.7 : 0,
    transform: [{ scale: 1 + Math.min(1, pulse.value / 0.7) * 1.6 }],
  }));
  return (
    <Chip sectionEntry={sectionEntry} nativeID="guide-toolbar-now" look={look} label={msg('live.jumpToNow')} onPress={onPress} height={44} compact={compact}>
      <View style={{ width: 8, height: 8 }}>
        {!still ? (
          <Animated.View
            style={[{ position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: look.now }, ripple]}
          />
        ) : null}
        <View style={{ position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: look.now }} />
      </View>
      <Line look={look} size={13} weight={650}>
        {msg('live.now')}
      </Line>
    </Chip>
  );
}

/** A segmented group: zoom levels, or the phone's On now / Guide switch. */
export function Segments<T extends string | number>({
  look,
  options,
  value,
  onPick,
  label,
  compact = false,
  phone = false,
  whole = false,
}: {
  look: GuideLook;
  options: { value: T; label: string; name: string }[];
  value: T;
  onPick(value: T): void;
  label: string;
  /** A phone's switch: 44pt overall, each segment 36pt reaching the switch's full height. */
  compact?: boolean;
  phone?: boolean;
  whole?: boolean;
}) {
  return (
    <View
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        gap: 2,
        ...(phone ? { paddingVertical: PHONE_CONTROL.slop.top } : { padding: 3 }),
        borderRadius: look.radiusControl,
        backgroundColor: phone ? undefined : look.control,
        borderWidth: phone ? 0 : 1,
        borderColor: look.edge,
        flexShrink: phone && !whole ? 1 : 0,
        minWidth: phone ? options.length * PHONE_CONTROL.target + (options.length - 1) * 2 : undefined,
      }}
    >
      {phone ? <View pointerEvents="none" style={{
        position: 'absolute', left: 0, right: 0, top: PHONE_CONTROL.slop.top, bottom: PHONE_CONTROL.slop.bottom,
        backgroundColor: look.control, borderRadius: look.radiusControl, borderWidth: 1, borderColor: look.edge,
      }} /> : null}
      {options.map(o => {
        const on = o.value === value;
        return (
          <Press
            lift
            key={String(o.value)}
            label={o.name}
            selected={on}
            role="tab"
            onPress={() => onPick(o.value)}
            hitSlop={phone ? PHONE_CONTROL.slop : compact ? { top: 4, bottom: 4 } : undefined}
            style={({ focused }) => ({
              ...(phone ? { minHeight: PHONE_CONTROL.size, flexShrink: whole ? 0 : 1, minWidth: PHONE_CONTROL.target } : controlHeight(compact ? COMPACT.size : 44)),
              paddingHorizontal: phone ? 7 : 12,
              justifyContent: 'center',
              borderRadius: look.radiusControl,
              backgroundColor: on ? look.ink : 'transparent',
              boxShadow: focused ? `0px 0px 0px 2px ${look.accent}` : undefined,
            })}
          >
            <Line look={look} size={12} weight={650} color={on ? look.inkInverse : look.inkSecondary} tabular>
              {o.label}
            </Line>
          </Press>
        );
      })}
    </View>
  );
}

export function filterLabel(filter: ChannelFilter): string {
  if (filter === 'favourites') return msg('live.favourites');
  if (filter === 'listed') return msg('live.withListings');
  if (filter.startsWith('group:')) return filter.slice(6);
  return msg('live.allChannels');
}

export function channelFilterOptions(groups: string[]) {
  const values: ChannelFilter[] = ['all', 'favourites', 'listed', ...groups.map(group => `group:${group}` as const)];
  return values.map(value => ({ value, label: filterLabel(value) }));
}

const MENU_HEIGHT = 320;
const MENU_ROW = 40;
/** Touch apps give an open menu its own window: a native list hanging outside the toolbar gets no touches on Android. */
const FLOATS = Platform.OS !== 'web' && !Platform.isTV;
type MenuAnchor = { left: number; right: number; top: number; bottom: number };

function useGuideMenu(gap: number, covered = false, floating = FLOATS) {
  const [open, showOpen] = useState(false);
  const navigation = useGuideNavigation();
  const setOpen = (next: boolean) => { navigation?.menu(next); showOpen(next); };
  useEffect(() => () => navigation?.menu(false), [navigation]);
  const box = useRef<ComponentRef<typeof View>>(null);
  const { viewport } = useHost();
  const [room, setRoom] = useState(MENU_HEIGHT);
  const [anchor, setAnchor] = useState<MenuAnchor>();
  const toggle = () => {
    // The guide's canvas on a TV is not the window's, and always has the room.
    if (!open && !Platform.isTV) {
      setAnchor(undefined);
      box.current?.measureInWindow((x, y, width, height) => {
        const bounds = { left: x, top: y - gap, right: x + width, bottom: y + height + gap };
        setRoom(floating ? guideMenuFrame(viewport.width, viewport.height, bounds, 200, MENU_HEIGHT, viewport.insets).maxHeight
          : menuRoom(MENU_HEIGHT, viewport.height - viewport.insets.bottom, bounds.bottom));
        setAnchor(bounds);
      });
    }
    setOpen(!open);
  };
  // A turned device moves the chip away from its open menu.
  useEffect(() => { if (floating && open) setOpen(false); }, [viewport.width]);
  useEffect(() => { if (covered) setOpen(false); }, [covered]);
  // An open menu closes on Escape (Back natively), returning focus to its chip, and on the web on
  // a press anywhere outside it.
  useEffect(() => {
    if (!open) return;
    const release = holdBack(() => {
      setOpen(false);
      return true;
    });
    if (Platform.OS !== 'web' || typeof document === 'undefined') return release;
    const node = box.current as unknown as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      restoreFocus(node);
    };
    const onDown = (event: PointerEvent) => {
      if (node && !node.contains(event.target as globalThis.Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    if (!floating) document.addEventListener('pointerdown', onDown, true);
    return () => {
      release();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, floating]);
  return { open, close: () => setOpen(false), box, room, anchor, toggle };
}

function restoreFocus(node: HTMLElement | null) {
  node?.querySelector?.<HTMLElement>('[role="button"]')?.focus();
}

export function GuideMenuItems<T extends string | number>({ look, options, selected, onPick, lines, room, maxWidth, active = true, onClose }: {
  look: GuideLook; options: { value: T; label: string }[]; selected: T; onPick(value: T): void; lines?: number; room?: number; maxWidth?: number; active?: boolean; onClose?(): void;
}) {
  const NativeList = useNativeList();
  const { fontScale } = useWindowDimensions();
  const rows = useMemo(() => options.map(option => ({ id: String(option.value), title: option.label, value: option.value, kind: 'choice' as const })), [options]);
  if (NativeList) {
    const rowHeight = lines === undefined ? MENU_ROW : 18 + lines * 16;
    return <NativeList rows={rows} selected={String(selected)} active={active} autoFocus onClose={onClose}
      onPick={event => { const row = listItemForEvent(rows, event); if (row) onPick(row.value); }}
      look={{ height: rowHeight, ink: look.ink, secondary: look.inkSecondary, accent: look.accent,
        focus: look.controlHover, font: look.font(400).fontFamily, titleSize: 14, titleLines: lines, check: 'leading' }}
      style={{ minHeight: 0, flexShrink: 1, width: maxWidth ?? 200,
        height: Math.min(room ?? MENU_HEIGHT, rows.length * rowHeight * Math.max(1, fontScale)) }} />;
  }
  const item = ({ value, label }: { value: T; label: string }) => (
        <Press
          lift
          key={String(value)}
          label={label}
          selected={value === selected}
          onPress={() => onPick(value)}
          hasTVPreferredFocus={Platform.isTV && value === selected}
          style={({ hovered, focused }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            height: lines === undefined ? MENU_ROW : undefined,
            paddingVertical: 9,
            paddingHorizontal: 14,
            backgroundColor: hovered || focused ? look.controlHover : 'transparent',
          })}
        >
          <View style={{ width: 14 }}>
            {value === selected ? <Glyph name="checkmark" size={14} color={look.accent} /> : null}
          </View>
          <Line look={look} size={14} lines={lines} style={{ flexShrink: 1 }}>
            {label}
          </Line>
        </Press>
  );
  if (lines !== undefined) return <ScrollView>{options.map(item)}</ScrollView>;
  // A provider can bring hundreds of groups: only those near the visible part are mounted, and the menu
  // opens on the choice in force.
  const at = Math.max(0, options.findIndex(({ value }) => value === selected));
  const list = <FlatList data={options} renderItem={({ item: option }) => item(option)} keyExtractor={option => String(option.value)}
    getItemLayout={(_, index) => ({ length: MENU_ROW, offset: MENU_ROW * index, index })}
    initialScrollIndex={at > 3 ? at - 3 : undefined} initialNumToRender={Math.min(12, options.length)} windowSize={5}
    extraData={selected} style={{ flexGrow: 0 }} />;
  return Platform.isTV ? <TVFocusGuideView autoFocus trapFocusUp trapFocusDown trapFocusLeft trapFocusRight style={{ flexShrink: 1 }}>{list}</TVFocusGuideView> : list;
}

function GuideMenuPopover({ look, top, room, maxWidth, anchor, onClose, children, floating = FLOATS }: {
  look: GuideLook; top: number | '100%'; room: number; maxWidth?: number; floating?: boolean; anchor?: MenuAnchor; onClose(): void; children: React.ReactNode;
}) {
  const { viewport } = useHost();
  if (floating && !anchor) return null;
  const panel = (
    <View
      style={{
        position: 'absolute',
        ...(floating ? guideMenuFrame(viewport.width, viewport.height, anchor!, maxWidth ?? 240, room, viewport.insets)
          : { top, right: 0, minWidth: 200, maxWidth, maxHeight: room }),
        paddingVertical: 6,
        borderRadius: 14,
        // Over a grid of text: nothing of it may show through.
        backgroundColor: blurSurfaceBackground(look.ui.popover, false),
        borderWidth: 1,
        borderColor: look.edge,
        boxShadow: `0px 24px 60px ${look.shadow}`,
      }}
    >
      {children}
    </View>
  );
  return floating ? <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent
    onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
    <View style={StyleSheet.absoluteFill}>
      <Pressable accessible={false} onPress={onClose} style={StyleSheet.absoluteFill} />
      {panel}
    </View>
  </Modal> : panel;
}

/** The channel filter: every channel, favourites, those with listings, or one group. */
export function FilterMenu({
  look,
  filter,
  groups,
  onPick,
  compact = false,
  maxWidth,
  phone = false,
}: {
  look: GuideLook;
  filter: ChannelFilter;
  groups: string[];
  onPick(f: ChannelFilter): void;
  /** A phone's row has no room for the name in force: an icon, tinted while a choice narrows the guide. */
  compact?: boolean;
  phone?: boolean;
  /** The open menu's limit, where a long group name would reach past the screen. */
  maxWidth?: number;
}) {
  const gap = compact ? 6 : 0;
  const floating = phone || FLOATS;
  const { open, close, box, room, anchor, toggle } = useGuideMenu(gap, false, floating);
  return (
    <GuideRegion.Provider value={open ? 'header' : 'toolbar'}>
    <View ref={box} style={{ position: 'relative', zIndex: 20 }}>
      {compact || phone ? (
        <IconButton
          look={look}
          label={`${msg('live.filter')}: ${filterLabel(filter)}`}
          glyph="sliders"
          color={filter === 'listed' || filter.startsWith('group:') ? look.accent : look.inkSecondary}
          onPress={toggle}
          compact={compact}
          phone={phone}
        />
      ) : <Chip
        look={look}
        label={`${msg('live.filter')}: ${filterLabel(filter)}`}
        onPress={toggle}
        height={44}
      >
        <Line look={look} size={13} weight={600}>
          {filterLabel(filter)}
        </Line>
        <View style={{ transform: [{ rotate: '90deg' }] }}>
          <Glyph name="forward-chevron" size={12} color={look.inkSecondary} />
        </View>
      </Chip>}
      {open ? <GuideMenuPopover floating={floating} look={look} top={(compact ? COMPACT.size : 44) + gap} room={room} maxWidth={maxWidth} anchor={anchor} onClose={close}>
        <GuideMenuItems look={look} options={channelFilterOptions(groups)} selected={filter} room={room - 14} maxWidth={maxWidth} onClose={close} onPick={value => {
          onPick(value);
          close();
        }} />
      </GuideMenuPopover> : null}
    </View>
    </GuideRegion.Provider>
  );
}

export function DayMenu({ look, model, viewportDay, onPick, covered }: {
  look: GuideLook; model: GuideModel; viewportDay?: number; onPick(day: number): void; covered: boolean;
}) {
  const gap = PHONE_CONTROL.slop.bottom;
  const { open, close, box, room, anchor, toggle } = useGuideMenu(0, covered);
  const shownDay = viewportDay ?? model.day;
  const day = model.days.find(day => day.offset === shownDay);
  return (
    <GuideRegion.Provider value={open ? 'header' : 'toolbar'}>
      {/* A long day name gives way before the view switch does. */}
      <View ref={box} style={{ position: 'relative', zIndex: 20, flexShrink: 1000, minWidth: 56, paddingVertical: gap }}>
        <Press lift label={day ? `${msg('live.day')}: ${day.label} ${day.date}` : msg('live.day')}
          testID="guide-day-menu" expanded={open} onPress={toggle} hitSlop={PHONE_CONTROL.slop}
          style={({ hovered, focused }) => ({
            flexDirection: 'row', alignItems: 'center', minHeight: PHONE_CONTROL.size, gap: 4,
            paddingHorizontal: 7, borderWidth: 1, borderRadius: look.radiusControl, borderColor: look.edge,
            backgroundColor: hovered ? look.controlHover : look.control, boxShadow: ring(look, focused),
          })}>
          <Line look={look} size={12} weight={650} style={{ flexShrink: 1, minWidth: 0 }}>{day?.label ?? msg('live.day')}</Line>
        </Press>
        {open ? <GuideMenuPopover look={look} top="100%" room={room} maxWidth={200} anchor={anchor} onClose={close}>
          <GuideMenuItems look={look} options={model.days.map(day => ({ value: day.offset, label: `${day.label} ${day.date}` }))}
            selected={shownDay} room={room - 14} maxWidth={200} onClose={close} onPick={value => {
              onPick(value);
              close();
              restoreFocus(box.current as unknown as HTMLElement | null);
            }} />
        </GuideMenuPopover> : null}
      </View>
    </GuideRegion.Provider>
  );
}

/** A compact trigger for the same guide popover and menu items used by the day and filter menus. */
export function GuideChoiceButton<T extends string | number>({ look, label, glyph, color, on, options, selected, onPick, covered, testID, padded = true, remote = false, region = 'toolbar' }: {
  look: GuideLook;
  label: string;
  glyph: string;
  color?: string;
  on?: boolean;
  options: { value: T; label: string }[];
  selected: T | '';
  onPick(value: T): void;
  covered?: boolean;
  testID?: string;
  padded?: boolean;
  remote?: boolean;
  region?: 'header' | 'toolbar';
}) {
  const floating = !remote;
  const { open, close, box, room, anchor, toggle } = useGuideMenu(0, covered, floating);
  return <GuideRegion.Provider value={open ? 'header' : region}>
    <View ref={box} collapsable={false} style={{ flexShrink: 0, paddingVertical: padded ? PHONE_CONTROL.slop.top : 0, zIndex: open ? 20 : 0 }}>
      <IconButton look={look} label={label} glyph={glyph} color={color} on={on || open} phone={!remote} compact={remote} testID={testID} onPress={toggle} />
      {open ? <GuideMenuPopover floating={floating} look={look} top="100%" room={room} maxWidth={240} anchor={anchor} onClose={close}>
        <GuideMenuItems<T | ''> look={look} options={options} selected={selected} room={room - 14} maxWidth={240} lines={2}
          onClose={close} onPick={value => {
            if (value !== '') onPick(value);
            close();
            restoreFocus(box.current as unknown as HTMLElement | null);
          }} />
      </GuideMenuPopover> : null}
    </View>
  </GuideRegion.Provider>;
}

/** The touch toolbar measures localized day chips once, outside the grid. */
export function TouchGuideToolbar({ look, model, viewportDay, onDay, side, covered, leading, sideways, children }: {
  look: GuideLook; model: GuideModel; viewportDay?: number; onDay(day: number): void;
  side: number; covered: boolean; leading?: React.ReactNode; sideways?: boolean; children: React.ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const [fixed, setFixed] = useState(0);
  const [daysWidth, setDaysWidth] = useState(0);
  const shownDay = viewportDay ?? model.day;
  const dayChips = model.days.filter(day => day.offset === 0 || day.offset === 1).map(day => (
    <Chip key={day.offset} look={look} label={day.label} on={day.offset === shownDay} onPress={() => onDay(day.offset)} phone>
      <Line look={look} size={13} weight={650} color={day.offset === shownDay ? look.inkInverse : look.ink}>{day.label}</Line>
    </Chip>
  ));
  const gap = 4;
  const showDays = guideDaysFit(width, fixed + 2 * gap + PHONE_CONTROL.target + (leading ? PHONE_CONTROL.target + gap : 0), daysWidth ? daysWidth + dayChips.length * gap : Infinity);
  const currentDay = model.days.find(day => day.offset === shownDay);
  return <View style={{ paddingHorizontal: side, paddingTop: sideways ? 0 : TOUCH_GUIDE_TOOLBAR_GAP, zIndex: 10 }}>
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: 'row', alignItems: 'center', gap, minHeight: TOUCH_GUIDE_TOOLBAR }}>
      {leading}
      {showDays ? dayChips : null}
      <GuideChoiceButton look={look} label={currentDay ? `${msg('live.day')}: ${currentDay.label}` : msg('live.day')}
        glyph="calendar" options={model.days.map(day => ({ value: day.offset, label: `${day.label} ${day.date}` }))}
        selected={shownDay} onPick={onDay} covered={covered} testID="guide-day-menu" />
      <View style={{ flex: 1, minWidth: 0 }} />
      <View onLayout={event => setFixed(event.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', gap, flexShrink: 0 }}>
        {children}
      </View>
    </View>
    <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', opacity: 0, flexDirection: 'row', width: 4096 }}>
      <View onLayout={event => setDaysWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row', gap }}>{dayChips}</View>
    </View>
  </View>;
}

/** The owner's named Guides as tabs over the lineup; a channel may sit in several. */
export function GuideTabs({
  look,
  model,
  tab,
  onPick,
  side,
  small,
}: {
  look: GuideLook;
  model: GuideModel;
  tab: string | undefined;
  onPick(id: string): void;
  side: number;
  small: boolean;
}) {
  const tabs = [{ id: '', name: msg('live.allChannels') }, ...model.guides];
  return (
    <ScrollView
      horizontal
      scrollsToTop={false}
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 0, marginBottom: small ? 8 : 10 }}
      contentContainerStyle={{
        gap: small ? 18 : 24,
        height: 44,
        paddingLeft: small ? side : side + 6,
        paddingRight: side,
      }}
      accessibilityLabel={msg('live.guides')}
    >
      {tabs.map(t => {
        const on = t.id === tab;
        return (
          <Press
      lift
            key={t.id || 'all'}
            label={t.name}
            role="tab"
            selected={on}
            onPress={() => onPick(t.id)}
            style={({ focused }) => ({
              minWidth: 44,
              justifyContent: 'center',
              paddingHorizontal: 2,
              borderBottomWidth: 2,
              borderBottomColor: on || focused ? look.accent : 'transparent',
            })}
          >
            {({ hovered }) => (
              <Line look={look} size={14} weight={on ? 650 : 550} color={on || hovered ? look.ink : look.inkQuiet}>
                {t.name}
              </Line>
            )}
          </Press>
        );
      })}
    </ScrollView>
  );
}

/** Inline channel-only search input styled with the active GuideLook tokens. */
export function ChannelSearchField({
  look,
  value,
  onChange,
  onSubmit,
  onClear,
  compact = false,
  phone = false,
  autoFocus = false,
  testID = 'guide-channel-search',
}: {
  look: GuideLook;
  value: string;
  onChange(next: string): void;
  onSubmit?(): void;
  onClear(): void;
  compact?: boolean;
  phone?: boolean;
  autoFocus?: boolean;
  testID?: string;
}) {
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const height = phone ? PHONE_CONTROL.size : compact ? COMPACT.size : 44;
  const font = look.font(500);
  const webClearOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as TextStyle) : undefined;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        height,
        width: phone || compact ? '100%' : 224,
        minWidth: phone || compact ? 0 : 160,
        flexShrink: phone || compact ? 0 : 1,
        paddingHorizontal: compact || phone ? 10 : 12,
        borderRadius: look.radiusControl,
        borderWidth: 1,
        borderColor: focused ? look.accent : look.edge,
        backgroundColor: look.control,
        boxShadow: focused ? `0px 0px 0px 2px ${look.accent}33` : undefined,
      }}
    >
      <Glyph name="search" size={compact || phone ? 14 : 15} color={focused || value.length > 0 ? look.accent : look.inkSecondary} />
      <TextInput
        ref={inputRef}
        testID={testID}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSubmitEditing={onSubmit}
        placeholder={`${msg('live.channels')}, ${msg('live.guide')}…`}
        placeholderTextColor={look.inkSecondary}
        accessibilityLabel={msg('ui.search')}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        autoFocus={autoFocus}
        onKeyPress={event => {
          if (Platform.OS === 'web' && event.nativeEvent.key === 'Escape') {
            event.stopPropagation?.();
            if (value.length > 0) {
              onClear();
            } else {
              inputRef.current?.blur();
            }
          }
        }}
        style={[
          font,
          {
            flex: 1,
            minWidth: 0,
            paddingVertical: 0,
            fontSize: compact || phone ? 13 : 14,
            color: look.ink,
          },
          webClearOutline,
        ]}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={msg('ui.clearSearch')}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={onClear}
          style={{ alignItems: 'center', justifyContent: 'center', width: 20, height: 20 }}
        >
          <Glyph name="close" size={13} color={look.inkSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}
