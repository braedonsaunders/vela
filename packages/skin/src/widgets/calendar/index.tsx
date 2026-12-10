import { episodeSpoilersFor, numberedEpisode } from '../../episode-spoilers';
import { controlHeight } from '../../control-height';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Image } from 'expo-image';
import { Pressable, ScrollView, StyleSheet, Text, TVFocusGuideView, View, type ViewStyle } from 'react-native';
import { CALENDAR_FILTERS, dateText, msg, number, parseDay, stepCalendar, type CalendarItem, type CalendarView, type calendarWindow, type Loadable } from '@vela/core';
import type { CalendarFilter } from '@vela/protocol/types';
import { textWidth } from '../../blocks/table-fit';
import { points } from '../../css';
import { usePageTop } from '../../page-header';
import { gutter, gutterSmall } from '../../resolve/vela-base/look';
import { navBase } from '../../resolve/vela-base/shell';
import { titleLines } from './title-lines';
import { monthEventSplit } from './month-capacity';
import { focusPressed, notePress, trackButton } from '../../escape';
import type { SkinHost } from '../../host';
import { resolveUi } from '../../resolve/ui';
import { supportsImperativeNativeProps, lastInput } from '../../tv-focus';
import { SheetModal } from '../common/sheet-modal';
import { guideLook, type GuideLook } from '../guide/look';

interface Props {
  host: SkinHost;
  pixelRatio: number;
  artWidth: number;
  remote: boolean;
  active: boolean;
  mode: CalendarView;
  window: ReturnType<typeof calendarWindow>;
  anchor: string;
  today: string;
  filter: CalendarFilter;
  locale: string;
  timezone: string;
  answer: Loadable<CalendarItem[]>;
  changeView(value: CalendarView): void;
  changePeriod(date: string): void;
  changeFilter(value: CalendarFilter): void;
  open(target: string): void;
  retry(): void;
}

type DisplayEvent = CalendarItem & { hideArtwork?: boolean };

const noEvents: CalendarItem[] = [];
const modes = ['month', 'week'] as const;
const filters = Object.keys(CALENDAR_FILTERS) as CalendarFilter[];
type Look = GuideLook;

export function CalendarWidget(props: Props) {
  const { host, remote, active, mode, window, anchor, today, filter, locale, timezone, answer, open } = props;
  const { width, insets } = host.viewport;
  const look = useMemo(() => guideLook(resolveUi(host.doc.document.ui)), [host.doc.document.ui]);
  const scale = Math.max(0.63, Math.min(1.18, width / 980));
  const length = (value: string) => points(value, { viewport: host.viewport, axis: 'x', fontSize: 14 }) ?? 0;
  const margin = length((host.env.small ? gutterSmall : gutter)['padding-left']!);
  const pageWidth = width - 2 * margin;
  const compactToolbar = pageWidth < length('570px');
  const gap = pageWidth < 410 ? 2 : Math.max(2, Math.round(5 * scale));
  const dayWidth = (pageWidth - 6 * gap) / 7;
  // Leave room below the shell's navigation underline and the toolbar's focus outlines.
  const top = usePageTop(host) + length('12px');
  const controlHeight = compactToolbar ? 32 : length(navBase.height!);
  const toolbarGap = compactToolbar ? 4 : length('10px');
  const episodeSpoilers = host.env.episodeSpoilers;
  const byDay = useMemo(() => {
    const days = new Map<string, DisplayEvent[]>();
    for (const item of answer.value ?? noEvents) {
      const hide = episodeSpoilersFor({
        kind: item.kind, played: item.watched || item.title.watch?.played === true,
        progressSeconds: item.title.watch?.positionSeconds ?? 0,
      }, episodeSpoilers);
      const name = hide?.hideEpisodeNames ? numberedEpisode(item.episode ?? item.title.episodeNumber ?? 0) : undefined;
      const event = {
        ...item,
        hideArtwork: hide?.hideEpisodeStills,
        episodeName: name ?? item.episodeName,
        title: name && !item.show ? { ...item.title, name } : item.title,
      };
      const events = days.get(event.date);
      if (events) events.push(event);
      else days.set(event.date, [event]);
    }
    return days;
  }, [answer.value, episodeSpoilers]);
  const weeks = useMemo(() => Array.from({ length: window.days.length / 7 },
    (_, index) => window.days.slice(index * 7, index * 7 + 7)), [window.days]);
  const [gridHeight, setGridHeight] = useState(0);
  const [sheetDay, setSheetDay] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toolbarControlsWidth, setToolbarControlsWidth] = useState(0);
  const targetAfterSheet = useRef<string | null>(null);
  const showDay = useCallback((day: string) => setSheetDay(day), []);
  const closeDay = useCallback(() => setSheetDay(null), []);
  const openFromSheet = useCallback((target: string) => {
    targetAfterSheet.current = target;
    closeDay();
  }, [closeDay]);
  const afterSheet = useCallback(() => {
    const target = targetAfterSheet.current;
    targetAfterSheet.current = null;
    if (target) open(target);
  }, [open]);
  const crossYear = window.start.slice(0, 4) !== window.end.slice(0, 4);
  const weekDate: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: crossYear ? 'numeric' : undefined };
  const period = mode === 'month' ? dayText(locale, anchor, { month: 'long', year: 'numeric' }) : msg('calendar.range', {
    start: dayText(locale, window.start, weekDate),
    end: dayText(locale, window.end, weekDate),
  });
  const cellHeader = Math.ceil(25 * scale);
  const monthItemHeight = Math.ceil(27 * scale);
  // Each row gets an equal share of the measured grid below its date header.
  const monthSlots = Math.max(0, Math.floor(((gridHeight - gap * (weeks.length - 1)) / weeks.length - cellHeader - 2 * gap - 2) / monthItemHeight));
  const controls = { look, remote, active: active && sheetDay === null && !filtersOpen, scale, pixelRatio: props.pixelRatio, artWidth: props.artWidth };
  const toolbarControls = { ...controls, height: controlHeight, compact: compactToolbar,
    fontSize: compactToolbar ? 11 : length('14px') };
  const periodRoom = pageWidth - toolbarControlsWidth - toolbarGap;
  const periodSize = compactToolbar ? Math.max(8, Math.min(17, periodRoom / (textWidth(period, 1) * 1.12))) : 25 * scale;
  const filterLabel = msg(CALENDAR_FILTERS[filter]);
  const error = answer.load === 'failed';
  const message = error ? msg('calendar.error')
    : !answer.value ? msg('calendar.loading')
    : !byDay.size ? msg(filter === 'picks' ? 'calendar.emptyPicks' : 'calendar.empty') : undefined;
  const Region = remote ? TVFocusGuideView : View;
  const sheetLabel = sheetDay ? dayText(locale, sheetDay, { weekday: 'long', month: 'long', day: 'numeric' }) : '';

  return <View role="main" testID="calendar" style={{
    flex: 1, minHeight: 0, paddingTop: top, paddingBottom: insets.bottom + gap,
    paddingHorizontal: margin, backgroundColor: look.page,
  }}>
    <View testID="calendar-toolbar" style={{ flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: look.edge, flexDirection: 'row', columnGap: toolbarGap, alignItems: 'center',
      paddingTop: length('8px'), paddingBottom: length('6px') }}>
      <Text accessibilityRole="header" testID="calendar-period" numberOfLines={1} adjustsFontSizeToFit
        style={{ ...look.display(), color: look.ink, fontSize: periodSize, minWidth: 0, flexShrink: 1 }}>{period}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: toolbarGap, flexShrink: 0 }}
        onLayout={compactToolbar ? event => setToolbarControlsWidth(event.nativeEvent.layout.width) : undefined}>
        <View style={[styles.toolbarGroup, { backgroundColor: look.panel }]}>
          {modes.map(value => <Chip key={value} {...toolbarControls} selected={mode === value}
            label={msg(`calendar.${value}`)} onPress={() => props.changeView(value)} />)}
        </View>
        <View style={styles.toolbarGroup}>
          <Chip {...toolbarControls} label={msg('calendar.previous')} text="‹"
            onPress={() => props.changePeriod(stepCalendar(anchor, mode, -1))} />
          <Chip {...toolbarControls} label={msg('calendar.today')} onPress={() => props.changePeriod(today)} />
          <Chip {...toolbarControls} label={msg('calendar.next')} text="›"
            onPress={() => props.changePeriod(stepCalendar(anchor, mode, 1))} />
        </View>
        {compactToolbar ? <Chip {...toolbarControls} testID="calendar-filter-menu"
          label={msg('calendar.filterSelection', { filter: filterLabel })} text={msg('calendar.filters')}
          selected={filter !== 'all'} expanded={filtersOpen} onPress={() => setFiltersOpen(true)} />
          : <View style={styles.toolbarGroup}>
            {filters.map(value => <Chip key={value} {...toolbarControls}
              label={msg(CALENDAR_FILTERS[value])} selected={filter === value} onPress={() => props.changeFilter(value)} />)}
          </View>}
      </View>
    </View>
    {message ? <View style={{ paddingVertical: gap, gap, alignItems: 'flex-start' }}>
      <Text accessibilityLiveRegion="polite" style={{ ...look.font(550), fontSize: 14 * scale, color: look.inkSecondary }}>{message}</Text>
      {error ? <Chip {...controls} label={msg('calendar.retry')} onPress={props.retry} /> : null}
    </View> : null}
    <Region {...(remote && { autoFocus: true })} style={{ flex: 1, minHeight: 0, paddingTop: gap }}>
      {mode === 'week' ? <View testID="calendar-week" style={{ flex: 1, minHeight: 0, flexDirection: 'row', gap }}>
        {window.days.map(day => <WeekColumn key={day} {...controls} locale={locale} timezone={timezone}
          day={day} today={day === today} events={byDay.get(day) ?? noEvents} gap={gap} width={dayWidth} open={open} />)}
      </View> : <>
        <View style={{ flexDirection: 'row', gap, paddingBottom: gap }}>
          {window.days.slice(0, 7).map(day => <Text key={day} numberOfLines={1} style={{
            flex: 1, textAlign: 'center', ...look.font(650), fontSize: 14 * scale, color: look.inkSecondary,
          }}>{dayText(locale, day, { weekday: 'short' })}</Text>)}
        </View>
        <View testID="calendar-month" style={{ flex: 1, minHeight: 0, gap }}
          onLayout={event => setGridHeight(event.nativeEvent.layout.height)}>
          {weeks.map(week => <View key={week[0]} style={{ flex: 1, minHeight: 0, flexDirection: 'row', gap }}>
            {week.map(day => <MonthCell key={day} {...controls} day={day} today={day === today}
              outside={day.slice(0, 7) !== anchor.slice(0, 7)} events={byDay.get(day) ?? noEvents}
              gap={gap} width={dayWidth} locale={locale} cellHeader={cellHeader} itemHeight={monthItemHeight} slots={monthSlots}
              showDay={showDay} open={open} />)}
          </View>)}
        </View>
      </>}
    </Region>
    <SheetModal openedBy={lastInput()} open={filtersOpen} onRequestClose={() => setFiltersOpen(false)}
      dismissOnBackdrop still={host.env.still} scrim={look.shadow}>
      {filtersOpen ? <View pointerEvents="box-none" style={styles.sheetFrame}>
        <View role="dialog" accessibilityViewIsModal accessibilityLabel={msg('calendar.filters')}
          testID="calendar-filter-sheet" style={{ width: '100%', maxWidth: 340, gap: 8, padding: 16,
            borderRadius: look.radiusPanel, borderWidth: 1, borderColor: look.edgeStrong, backgroundColor: look.panel }}>
          <Text accessibilityRole="header" style={{ ...look.display(), color: look.ink, fontSize: 22 }}>{msg('calendar.filters')}</Text>
          {filters.map(value => <Chip key={value} {...controls} active={active} height={controlHeight}
            label={msg(CALENDAR_FILTERS[value])} selected={filter === value} onPress={() => {
              props.changeFilter(value);
              setFiltersOpen(false);
            }} />)}
        </View>
      </View> : null}
    </SheetModal>
    <SheetModal openedBy={lastInput()} open={sheetDay !== null} onRequestClose={closeDay} onClosed={afterSheet}
      dismissOnBackdrop still={host.env.still} scrim={look.shadow}>
      {sheetDay !== null ? <View role="dialog" accessibilityViewIsModal accessibilityLabel={sheetLabel}
        testID="calendar-day-sheet" pointerEvents="box-none" style={styles.sheetFrame}>
        <View style={{ width: '100%', maxWidth: 580 * scale, maxHeight: '85%', flexShrink: 1, padding: 14 * scale,
          gap: 10 * scale, borderRadius: look.radiusPanel, borderWidth: 1, borderColor: look.edgeStrong, backgroundColor: look.panel }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap, justifyContent: 'space-between' }}>
            <Text accessibilityRole="header" style={{ ...look.display(), flexShrink: 1, fontSize: 26 * scale, color: look.ink }}>{sheetLabel}</Text>
            <Chip {...controls} active={active} label={msg('calendar.closeDay')} text="×" onPress={closeDay} />
          </View>
          <ScrollView focusable={false} style={{ flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={{ gap, paddingBottom: gap }}>
            {(byDay.get(sheetDay) ?? noEvents).map(event => <EventCard key={event.id} {...controls} active={active}
              event={event} locale={locale} timezone={timezone} open={openFromSheet} width={Math.min(width - 24, 580 * scale)} sheet />)}
          </ScrollView>
        </View>
      </View> : null}
    </SheetModal>
  </View>;
}

type Controls = { look: Look; remote: boolean; active: boolean; scale: number; pixelRatio: number; artWidth: number };

function dayText(locale: string, date: string, options: Intl.DateTimeFormatOptions) {
  return dateText(locale, { ...options, timeZone: 'UTC' }, parseDay(date));
}

function dayLabel(locale: string, day: string, today: boolean) {
  const date = dayText(locale, day, { weekday: 'long', month: 'long', day: 'numeric' });
  return today ? msg('calendar.todayDate', { date }) : date;
}

function Control({ look, active, remote, label, selected, expanded, onPress, style, testID, children }: Controls & {
  label: string; selected?: boolean; expanded?: boolean; onPress(): void; style: ViewStyle; testID?: string; children: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  const imperativeOutline = remote && supportsImperativeNativeProps();
  const outline = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    if (active) return;
    if (imperativeOutline) outline.current?.setNativeProps({ style: { opacity: 0 } });
    else setFocused(false);
  }, [active, imperativeOutline]);
  const focus = (on: boolean) => {
    if (imperativeOutline) outline.current?.setNativeProps({ style: { opacity: on && active ? 1 : 0 } });
    else setFocused(on);
  };
  const button = useRef<ComponentRef<typeof Pressable> | null>(null);
  const register = useCallback((target: ComponentRef<typeof Pressable> | null) => {
    button.current = target;
    return testID ? trackButton(target, testID) : undefined;
  }, [testID]);
  const press = () => {
    if (testID) notePress(button.current, testID);
    focusPressed(button.current);
    onPress();
  };
  return <Pressable ref={register} testID={testID} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={selected === undefined && expanded === undefined ? undefined : { selected, expanded }}
    focusable={active} tabIndex={active ? 0 : -1} onPress={press}
    onFocus={() => focus(true)} onBlur={() => focus(false)}
    // A static remote style keeps the focus outline separate from the control's own paint.
    style={remote ? style : ({ pressed }) => [style, focused && active && {
      borderColor: selected ? look.onAccent : look.accent,
    }, pressed && styles.pressed]}>
    {children}
    {remote ? <View ref={imperativeOutline ? outline : undefined} collapsable={false} pointerEvents="none" style={[StyleSheet.absoluteFill, {
      opacity: !imperativeOutline && focused && active ? 1 : 0,
      borderWidth: 2, borderColor: selected ? look.ink : look.accent, borderRadius: style.borderRadius,
    }]} /> : null}
  </Pressable>;
}

function Chip({ label, text, selected, expanded, onPress, testID, height, compact, fontSize, ...controls }: Controls & {
  label: string; text?: string; selected?: boolean; expanded?: boolean; onPress(): void;
  testID?: string; height?: number; compact?: boolean; fontSize?: number;
}) {
  const { look, scale } = controls;
  return <Control {...controls} label={label} selected={selected} expanded={expanded} testID={testID} onPress={onPress} style={{
    flexShrink: 0, minWidth: compact ? 21 : 30 * scale, ...controlHeight(height ?? Math.max(32, 34 * scale), 4 * scale), paddingHorizontal: compact ? 5 : 9 * scale,
    alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: look.radiusControl,
    borderColor: selected ? look.accent : look.edge, backgroundColor: selected ? look.accent : look.control,
  }}><Text numberOfLines={1} style={{
    ...look.font(700), color: selected ? look.onAccent : look.ink,
    fontSize: text === '‹' || text === '›' || text === '×' ? (fontSize ? fontSize * 1.45 : 21 * scale) : fontSize ?? Math.max(11, 13 * scale),
  }}>{text ?? label}</Text></Control>;
}

const WeekColumn = memo(function WeekColumn({ day, today, events, locale, timezone, gap, width, open, ...controls }: Controls & {
  day: string; today: boolean; events: DisplayEvent[]; locale: string; timezone: string; gap: number; width: number; open(target: string): void;
}) {
  const { look, scale } = controls;
  return <View testID={`calendar-day-${day}`} style={{
    flex: 1, minWidth: 0, minHeight: 0, borderWidth: 1, borderRadius: look.radiusCell,
    borderColor: today ? look.accent : look.edge, backgroundColor: today ? look.ruler : look.panel,
  }}>
    <View accessibilityRole="header" accessibilityLabel={dayLabel(locale, day, today)} style={{
      paddingVertical: 5 * scale, alignItems: 'center', gap: 2 * scale,
      borderBottomWidth: StyleSheet.hairlineWidth, borderColor: look.edge,
    }}>
      <Text numberOfLines={1} style={{ ...look.font(650), fontSize: Math.max(10, 14 * scale), color: look.inkSecondary }}>
        {dayText(locale, day, { weekday: 'short' })}
      </Text>
      <Text style={{
        ...look.font(800), color: today ? look.onAccent : look.ink, fontSize: 16 * scale,
        borderRadius: 10 * scale, overflow: 'hidden', backgroundColor: today ? look.accent : 'transparent', paddingHorizontal: 6 * scale,
      }}>{dayText(locale, day, { day: 'numeric' })}</Text>
    </View>
    {events.length > 0 ? <ScrollView testID="calendar-events" focusable={false} style={styles.dayScroll} contentContainerStyle={{ gap, padding: gap }}>
      {events.map(event => <EventCard key={event.id} {...controls} event={event} locale={locale} timezone={timezone} open={open} width={width - 2 * gap - 2} />)}
    </ScrollView> : null}
  </View>;
});

const MonthCell = memo(function MonthCell({ day, today, outside, events, locale, gap, width, cellHeader, itemHeight, slots, showDay, open, ...controls }: Controls & {
  day: string; today: boolean; outside: boolean; events: DisplayEvent[]; locale: string; gap: number; width: number;
  cellHeader: number; itemHeight: number; slots: number; showDay(day: string): void; open(target: string): void;
}) {
  const { look, scale } = controls;
  const { shown, more } = monthEventSplit(events.length, slots);
  const date = dayText(locale, day, { day: 'numeric' });
  const style = { height: cellHeader, borderWidth: 1, borderColor: 'transparent', borderRadius: look.radiusCell,
    justifyContent: 'center', paddingHorizontal: gap } as const;
  const dateTextNode = <Text numberOfLines={1} style={{ ...look.font(770), fontSize: 15 * scale,
    color: today ? look.accent : outside ? look.inkQuiet : look.ink }}>{date}</Text>;
  const inspect = () => showDay(day);
  return <View style={{
    flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', padding: gap,
    borderWidth: 1, borderRadius: look.radiusCell, borderColor: today ? look.accent : look.edge,
    backgroundColor: today ? look.ruler : outside ? look.page : look.panel,
  }}>
    <View style={{ flexDirection: 'row', flexShrink: 0 }}>
      {events.length ? <Control {...controls} testID={`calendar-day-${day}`}
        label={dayLabel(locale, day, today)} style={{ ...style, flex: 1 }} onPress={inspect}>{dateTextNode}</Control>
        : <View style={style}>{dateTextNode}</View>}
      {more > 0 ? <Control {...controls} testID={`calendar-more-${day}`}
        label={msg('calendar.more', { count: number(more) })} onPress={inspect}
        style={{ ...style, flexShrink: 0 }}>
        <Text numberOfLines={1} style={{ ...look.font(750), fontSize: Math.max(9, 12 * scale), color: look.accent }}>
          {msg('calendar.moreCount', { count: number(more) })}
        </Text>
      </Control> : null}
    </View>
    {events.slice(0, shown).map(event => <MonthEvent key={event.id} {...controls} event={event} height={itemHeight} width={width - 2 * gap - 2} open={open} />)}
  </View>;
});

function eventName(event: CalendarItem) {
  return event.show?.name ?? event.title.name;
}

const MonthEvent = memo(function MonthEvent({ event, height, width, open, ...controls }: Controls & {
  event: DisplayEvent; height: number; width: number; open(target: string): void;
}) {
  const { look, scale } = controls;
  const title = eventName(event);
  const narrow = width < 55;
  const art = event.artwork ? Math.min(width * (narrow ? 0.15 : 0.2), 23 * scale) : 0;
  const gap = narrow ? 1 : 3 * scale;
  const padding = narrow ? 1 : 2 * scale;
  return <Control {...controls} testID={`calendar-chip-${event.id}`} label={title} onPress={() => open(event.target)} style={{
    height, flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap, paddingHorizontal: padding,
    borderWidth: 1, borderColor: look.edge, borderRadius: 5 * scale, backgroundColor: look.control,
  }}>
    <EventArtwork event={event} artWidth={controls.artWidth} pixelRatio={controls.pixelRatio}
      drawnWidth={art} placeholder={look.logoTile} style={{ width: art, aspectRatio: 1.1, borderRadius: 3 }} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <TitleLines title={title} width={width - (art ? art + gap : 0) - 2 * padding - 2}
        size={Math.max(8, 12 * scale)} limit={2} minimum={narrow ? 6 : undefined} look={look} />
    </View>
  </Control>;
});

const EventCard = memo(function EventCard({ event, locale, timezone, open, sheet, width, ...controls }: Controls & {
  event: DisplayEvent; locale: string; timezone: string; open(target: string): void; sheet?: boolean; width: number;
}) {
  const { look, scale } = controls;
  const title = eventName(event);
  const titleWidth = width - 2 - (sheet ? 130 * scale : 6 * scale);
  const narrow = !sheet && titleWidth < 60;
  const episode = event.season == null ? '' : event.episode == null
    ? msg('calendar.season', { season: number(event.season) })
    : msg('calendar.episode', { season: number(event.season), episode: number(event.episode) });
  const episodeText = narrow && event.season != null && event.episode == null
    ? msg('calendar.seasonShort', { season: number(event.season) })
    : episode;
  const air = event.airAt ? Date.parse(event.airAt) : NaN;
  const time = Number.isFinite(air) ? dateText(locale, { timeZone: timezone, hour: 'numeric', minute: '2-digit' }, air, 'minute') : '';
  const availability = msg(event.available ? 'calendar.available' : 'calendar.upcoming');
  const watched = event.watched ? msg('calendar.watched') : '';
  const badges = (event.badges ?? []).map(badge => ['new', 'premiere', 'finale'].includes(badge) ? msg(`calendar.badge.${badge}`) : badge);
  const label = [title, episode, event.episodeName, time, availability, watched, ...badges].filter(Boolean).join(', ');
  const details = sheet ? [time, availability, watched, ...badges].filter(Boolean).join(' · ') : time;
  const availabilityBadge = narrow ? msg(event.available ? 'calendar.ready' : 'calendar.soon') : availability;
  return <Control {...controls} testID={`calendar-event-${event.id}`} label={label} onPress={() => open(event.target)}
    style={{ borderWidth: 1, borderColor: look.edge, borderRadius: look.radiusTile, flexShrink: 0,
      overflow: 'hidden', backgroundColor: look.control, flexDirection: sheet ? 'row' : 'column',
      ...(sheet && { alignItems: 'center', padding: 6 * scale, gap: 10 * scale }) }}>
    <EventArtwork event={event} artWidth={controls.artWidth} pixelRatio={controls.pixelRatio}
      drawnWidth={sheet ? 96 * scale : width - 2} placeholder={look.logoTile} style={{
      width: sheet ? 96 * scale : '100%', aspectRatio: !sheet && narrow ? 2 : 1.7, backgroundColor: look.logoTile,
      ...(sheet && { borderRadius: look.radiusCell }),
    }} />
    <View style={{ ...(sheet && { flex: 1 }), padding: 3 * scale, gap: 3 * scale }}>
      <TitleLines title={title} width={titleWidth} size={Math.max(8, (narrow ? 14 : 15) * scale)} limit={3} look={look} />
      {episodeText ? <Text numberOfLines={1} style={{ ...look.font(650), color: look.inkSecondary, fontSize: Math.max(9, 12 * scale) }}>
        {sheet && event.episodeName ? `${episodeText} · ${event.episodeName}` : episodeText}
      </Text> : null}
      {details ? <Text numberOfLines={sheet ? 2 : 1} style={{
        ...look.font(600), color: event.available ? look.accent : look.inkSecondary, fontSize: Math.max(narrow ? 7 : 9, 11 * scale),
      }}>{details}</Text> : null}
      {!sheet ? <View accessibilityElementsHidden style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 3 * scale }}>
        <StatusBadge text={availabilityBadge} look={look} scale={scale} accent={event.available} />
        {watched ? <StatusBadge text={watched} look={look} scale={scale} /> : null}
      </View> : null}
    </View>
  </Control>;
});

function EventArtwork({ event, style, placeholder, drawnWidth, artWidth, pixelRatio }: {
  event: DisplayEvent;
  style: Pick<ViewStyle, 'width' | 'aspectRatio' | 'borderRadius' | 'backgroundColor'>;
  placeholder: string;
  drawnWidth: number;
  artWidth: number;
  pixelRatio: number;
}) {
  if (!event.artwork) return null;
  if (event.hideArtwork) return <View testID="calendar-hidden-art" style={[style, { backgroundColor: placeholder }]} />;
  const source = event.artwork({ width: drawnWidth, height: drawnWidth / Number(style.aspectRatio), pixelRatio, artWidth });
  return source ? <Image source={source} recyclingKey={event.id} contentFit="cover" style={style} /> : null;
}

function TitleLines({ title, width, size, limit, minimum, look }: {
  title: string; width: number; size: number; limit: number; minimum?: number; look: Look;
}) {
  const { lines, fontSize } = titleLines(title, width, size, limit, minimum);
  return <View testID="calendar-title-lines">{lines.map((line, index) =>
    <Text key={index} numberOfLines={1} adjustsFontSizeToFit allowFontScaling={false}
      style={{ ...look.font(750), color: look.ink, fontSize, lineHeight: fontSize * 1.12 }}>{line}</Text>
  )}</View>;
}

function StatusBadge({ text, look, scale, accent }: { text: string; look: Look; scale: number; accent?: boolean }) {
  const size = Math.max(7, 10 * scale);
  return <View style={{ maxWidth: '100%', paddingHorizontal: 3 * scale, paddingVertical: scale, borderRadius: 4 * scale,
    backgroundColor: accent ? look.ruler : look.panel }}>
    <Text numberOfLines={1} adjustsFontSizeToFit style={{ ...look.font(650), color: accent ? look.accent : look.inkSecondary, fontSize: size }}>
      {text}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  dayScroll: { flex: 1, minHeight: 0 },
  toolbarGroup: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0, borderRadius: 20 },
  pressed: { opacity: 0.82 },
  sheetFrame: { flex: 1, padding: 12, alignItems: 'center', justifyContent: 'center' },
});
