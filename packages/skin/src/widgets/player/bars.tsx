// The chrome's two bars over gradients that fade into the picture: the top bar (close, and
// what is playing) and the bottom bar (a refused command, the chapter strip, the timeline,
// the clock, then icon transport and the screening controls with their menus). Both slide
// and fade with the chrome's visibility.
import { LinearGradient } from 'expo-linear-gradient';
import { Component, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { findNodeHandle, Platform, Pressable, Text, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { defaultPlaybackChoices, msg, time } from '@vela/core';
import { easing } from '../../motion';
import { ChromeButton, focusPlayerButton, OutlineInside, RowFocus, type RowFocusEvent } from './button';
import { ChapterStrip } from './chapters';
import { LiveDial, LiveMark, LiveMultiview, LiveStatusLine, LiveZap, type LiveWatch } from './live';
import { nextButtonLabel } from './next-title';
import type { CommandInput, PlayerChromeState } from './context';
import type { OverlaySwitch } from '../../surfaces/player';
import type { PlayerLook } from './look';
import { bottomBarPadding, compactChromeRow, compactPlayWidth, fitChromeRow, PHONE_CONTROL_GAP, PHONE_PLAY_FACE, PHONE_PLAY_WIDTH, phoneBarSlide, phoneRowFit, PLAYER_BUTTON_WIDTH } from './phone-layout';
import { FactChip, MenuAction, MenuPanel } from './menu';
import { AudioMenu, qualityMenuRows, SleepMenu, SpeedMenu, SubtitlesMenu, type MenuName } from './menus';
import { fitBarFacts, type BarFacts } from './bar-facts';
import { scrubberReach, type PlayerView } from './present';
import { sameControls } from './steady-controls';
import { Scrubber } from './scrubber';
import { Volume, volumeSliderWidth } from './volume';
import type { Focusable } from '../../escape';
import { useBackHeld } from '../../menu-key';
import {
  INFO_BUTTON, INFO_ROW_DESTINATION, advanceRowInfoHandoff, rowInfoDeadline,
  type InfoInput, type RowInfoHandoff, type RowInfoHandoffEvent,
} from './info-access';
import { isTvFocus, isTvFormFactor, lastInput, reportsFocusMoves, subscribeFocusMoves } from '../../tv-focus';
import type { PlayerIconName } from './icons';
import { useMultiview } from '../multiview/context';
import { focusZoneProps } from './key-target';
import { PLAYER_CHROME_TRANSITION_MS } from './idle-visibility';

/** TV: focus to a control once the one it replaces has left the tree. */
function focusLater(target: { current: Focusable | null }): void {
  if (!Platform.isTV) return;
  requestAnimationFrame(() => target.current?.requestTVFocus?.());
}

const LIVE_LABEL_WIDTH = 140;
const START_OVER_LABEL_WIDTH = 144;

export type Opened = MenuName | 'chapters' | 'more' | 'volume' | null;
/** Where a TV chrome's focus lands as it comes up. */
export type Reveal = 'toggle' | 'timeline';

/** `#rrggbb[aa]` with no alpha, so a gradient fades in the colour itself rather than through black. */
function clear(colour: string): string {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(colour);
  return hex ? `#${hex[1]}00` : 'transparent';
}

// UIKit must be able to focus the controls in the same commit that removes the hidden
// picture target. An animated bar can still be moving when requestTVFocus is processed.
function shownStyle(look: PlayerLook, visible: boolean, from: number): ViewStyle {
  return {
    opacity: visible ? 1 : 0,
    transform: [{ translateY: visible || look.still || look.tv ? 0 : from }],
    transitionProperty: ['opacity', 'transform'],
    transitionDuration: look.tv || look.still ? 0 : PLAYER_CHROME_TRANSITION_MS,
    // Native Reanimated takes a bezier only as cubicBezier(): easing() converts the CSS text.
    transitionTimingFunction: easing('cubic-bezier(0.16, 1, 0.3, 1)'),
  } as ViewStyle;
}

/** Hidden controls leave the focus tree. Native TV removes its focus guides as well so
 * they cannot retain a destination in the hidden row. */
function FocusZone({ visible, style, backdrop, children }: {
  visible: boolean;
  style: ViewStyle;
  backdrop: ReactNode;
  children: ReactNode;
}) {
  return (
    <Animated.View pointerEvents={visible ? 'box-none' : 'none'} style={style} {...focusZoneProps(Platform.OS, visible)}>
      {backdrop}
      {isTvFocus() && !visible ? null : children}
    </Animated.View>
  );
}

function InfoButton({ look, open, nextFocusForward }: { nextFocusForward?: number; look: PlayerLook; open(input: InfoInput): void }) {
  return <ChromeButton look={look} icon="info" label={msg('player.info')} testID={INFO_BUTTON} nextFocusForward={nextFocusForward}
    onActivate={() => open(lastInput())} />;
}

type FactChipValue = NonNullable<BarFacts['delivery']> | BarFacts['output'][number];
type MeasuredBarFacts = { chips: FactChipValue[]; widths: number[] };

function MeasureBarFacts({ look, chips, onMeasured }: {
  look: PlayerLook; chips: FactChipValue[]; onMeasured(value: MeasuredBarFacts): void;
}) {
  const [widths, setWidths] = useState<Partial<Record<FactChipValue['kind'], number>>>({});
  useLayoutEffect(() => {
    const sizes = chips.map(chip => widths[chip.kind]);
    if (sizes.every(size => size !== undefined)) onMeasured({ chips, widths: sizes });
  }, [chips, onMeasured, widths]);
  return (
    <View aria-hidden pointerEvents="none" style={{ position: 'absolute', top: 0, start: 0, width: 0, height: 0, overflow: 'hidden' }}>
      {/* Measure intrinsic chip widths even before the lane has been laid out. */}
      <View style={{ width: 4096, flexDirection: 'row', alignItems: 'flex-start' }}>
        {chips.map(chip => (
          <FactChip key={chip.kind} look={look} label={chip.label} compact
            onLayout={event => {
              const width = event.nativeEvent.layout.width;
              if (width <= 0) return;
              setWidths(previous => previous[chip.kind] === width ? previous : { ...previous, [chip.kind]: width });
            }} />
        ))}
      </View>
    </View>
  );
}

/** Keep measured chips that the current snapshot still confirms. */
function BarFactRow({ look, facts, openInfo, start, available, fade }: {
  look: PlayerLook; facts: BarFacts; openInfo?: TopProps['openInfo']; start: number;
  available: number | null; fade: number;
}) {
  const chips = useMemo(() => facts.delivery ? [facts.delivery, ...facts.output] : facts.output, [facts]);
  const [measured, setMeasured] = useState<MeasuredBarFacts | null>(null);
  const gap = look.size(5);
  const font = look.factText();
  const measurementKey = JSON.stringify([font.fontFamily, font.fontSize, look.size(6), chips]);
  const confirmed = measured?.chips.flatMap((chip, index) =>
    chips.some(current => current.kind === chip.kind && current.label === chip.label)
      ? [{ chip, width: measured.widths[index]! }] : []) ?? [];
  const hasDelivery = !!facts.delivery && confirmed[0]?.chip.kind === facts.delivery.kind;
  const stacked = look.stackFacts;
  // Inline chips reserve their fitted width in the header. Allow for layout events
  // that round down to the nearest whole point before the chips are drawn.
  const widths = confirmed.map(chip => chip.width + (stacked ? 0 : 0.5));
  const fit = available === null ? 0 : fitBarFacts(widths, available, gap, hasDelivery);
  const visible = confirmed.slice(0, fit);
  const lineHeight = look.factLineHeight;
  const fittedWidth = widths.slice(0, fit).reduce((sum, width) => sum + width, 0) + Math.max(0, fit - 1) * gap;
  // In the stacked layout a narrow delivery tag can borrow leading space on its own line.
  const width = stacked ? Math.max(available ?? 0, hasDelivery && fit ? widths[0]! + 0.5 : 0) : fittedWidth;
  const leading = Math.max(0, start - (width - (available ?? 0)));
  return (
    <View pointerEvents="box-none" style={stacked
      ? { position: 'absolute', bottom: fade, left: 0, right: 0, flexDirection: 'row' }
      : fit ? { flexDirection: 'row' } : { position: 'absolute' }}>
      {stacked ? <View pointerEvents="none" style={{ width: leading }} /> : null}
      <View
        accessible={fit > 0}
        aria-hidden={!fit}
        role="group"
        accessibilityLabel={visible.map(({ chip }) => chip.label).join(', ')}
        testID="player-bar-facts"
        pointerEvents="box-none"
        style={{ width, height: lineHeight }}
      >
        <View aria-hidden pointerEvents="box-none" style={{
          flexDirection: 'row', gap, height: lineHeight,
          alignItems: stacked ? 'flex-start' : 'center', justifyContent: stacked ? 'flex-start' : 'flex-end',
        }}>
          {visible.map(({ chip }, index) => {
            const delivery = index === 0 && hasDelivery;
            const badge = <FactChip look={look} label={chip.label} compact testID={delivery ? 'player-delivery' : 'player-output-fact'} />;
            return delivery && openInfo ? (
              <Pressable key="delivery" focusable={false} accessible={false}
                hitSlop={{ top: look.size(stacked ? 2 : 4), bottom: stacked ? 0 : look.size(4), left: look.size(4), right: look.size(4) }}
                onPointerDown={event => event.preventDefault()} onPress={() => openInfo(lastInput())}
                style={{ height: lineHeight, justifyContent: stacked ? 'flex-start' : 'center' }}>
                {badge}
              </Pressable>
            ) : <View key={delivery ? 'delivery' : chip.kind} pointerEvents="none">{badge}</View>;
          })}
        </View>
        <MeasureBarFacts key={measurementKey} look={look} chips={chips} onMeasured={setMeasured} />
      </View>
    </View>
  );
}

interface TopProps {
  closeButton: React.RefObject<Focusable | null>;
  facts: BarFacts;
  openInfo?(input: InfoInput): void;
  look: PlayerLook;
  title: string;
  visible: boolean;
  bleed?: ViewStyle;
  onClose(): void;
}

export const topFade = (look: PlayerLook) => look.small ? (look.short ? 44 : 72) : look.size(140);

/** Drawn again only when its props change (not for the clock). */
export const TopBar = memo(function TopBar({ look, title, visible, bleed, onClose, openInfo, closeButton, facts }: TopProps) {
  const showFacts = !!facts.delivery || facts.output.length > 0;
  const nonTvInfo = isTvFormFactor() ? undefined : openInfo;
  const fade = topFade(look);
  const [barWidth, setBarWidth] = useState<number | null>(null);
  const gap = look.size(look.small ? 14 : 20);
  const closeSize = 46;
  const titleStart = look.gutter + look.size(closeSize) + gap;
  const endInset = look.gutter + (nonTvInfo ? gap + look.size(PLAYER_BUTTON_WIDTH) : 0);
  // During rotation use the smaller of the last measurement and the new frame width.
  const end = barWidth === null ? null : Math.max(0, Math.min(barWidth, look.frameWidth) - endInset);
  const factsStart = end === null ? titleStart : Math.min(titleStart, end);
  const space = end === null ? null : end - factsStart;
  // Leave the title 160 design points, or half the space when the bar is tighter.
  const factsWidth = space === null || look.stackFacts ? space : Math.max(0, space - Math.min(look.size(160), Math.floor(space / 2)) - gap);
  const reserve = look.stackFacts ? look.size(4) + look.factLineHeight : 0;
  // The same style object while nothing changes: Reanimated compares and re-applies a new one each redraw.
  const shown = useMemo(() => shownStyle(look, visible, -14), [look, visible]);
  return (
    <FocusZone visible={visible} style={shown} backdrop={
      <LinearGradient
        colors={[look.scrim, look.scrim, clear(look.scrim)]}
        locations={[0, 0.55, 1]}
        style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, bleed]}
        pointerEvents="none"
      />
    }>
      <View
        testID="player-top-bar"
        onLayout={event => setBarWidth(event.nativeEvent.layout.width)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap,
          paddingTop: look.small ? (look.short ? 4 : 18) : look.size(30),
          paddingHorizontal: look.gutter,
          paddingBottom: fade + reserve,
        }}
      >
        <ChromeButton
          look={look}
          icon="back"
          label={msg('ui.closePlayer')}
          size={closeSize}
          onPress={onClose}
          testID="player-close" buttonRef={closeButton}
        />
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 4 }}>
          <Text
            style={[look.text(10, 650, look.inkQuiet), { letterSpacing: look.size(1.4), textTransform: 'uppercase' }]}
          >
            {msg('ui.nowPlaying')}
          </Text>
          <Text
            testID="player-title"
            numberOfLines={1}
            style={[
              look.display(look.small ? 24 : 34),
              { textShadowColor: look.shadow, textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 18 },
            ]}
          >
            {title}
          </Text>
        </View>
        {showFacts ? <BarFactRow look={look} facts={facts} openInfo={nonTvInfo} start={factsStart}
          available={factsWidth} fade={fade} /> : null}
        {nonTvInfo ? <InfoButton look={look} open={nonTvInfo} /> : null}
      </View>
    </FocusZone>
  );
});

interface BottomProps {
  closeButton: React.RefObject<Focusable | null>;
  rowInfoAvailable: boolean;
  nextTab?: number;
  rowOrigin: React.RefObject<string | undefined>;
  rowControls: React.RefObject<Set<string>>;
  openRowInfo(opener: string): void;
  recoverRowInfo(opener: string | undefined): void;
  openInfo(input: InfoInput): void;
  look: PlayerLook;
  state: PlayerChromeState;
  view: PlayerView;
  visible: boolean;
  reveal: Reveal;
  /** The target of a step taken a moment ago, which the engine has yet to report. */
  stepFrom(): number | null;
  blocked: boolean;
  opened: Opened;
  presentPanel: boolean;
  info: boolean;
  menuHeight: number;
  onMenuLayout(width: number, height: number): void;
  onRowLayout(height: number): void;
  /** The height of the bar's controls (the timeline and the button row), without its fade or padding, and
   * with the row's sink into that padding added back (the caller subtracts the sink for its own frame). */
  onControlsLayout(height: number): void;
  bleed?: ViewStyle;
  /** The frame's bottom safe-area inset under the bar, which counts toward its bottom margin. */
  bottomInset?: number;
  send(command: CommandInput): void;
  toggleFullscreen(): void;
  seek(seconds: number): void;
  seekBy(seconds: number): void;
  toggle(menu: Exclude<Opened, null>): void;
  closeMenu(): void;
  onActive(active: boolean): void;
  live: LiveWatch;
  /** A plugin overlay the viewer toggles from the chrome (the scores ticker): its button. */
  overlay?: TickerToggle;
  /** Plugin overlays that apply here, each with its switch (the subtitles menu lists them). */
  overlaySwitches?: OverlaySwitch[];
}

/** The chrome's button for a `toggle` player overlay (surfaces/player.tsx). */
export interface TickerToggle { available: boolean; ticker: boolean; toggleTicker(): void; /** The overlay's name (its setting's label). */ label: string }

const bottomFade = (look: PlayerLook) => look.small ? (look.short ? 48 : 80) : look.size(150);

export function BottomBar(props: BottomProps) {
  const { look, state, view, visible, blocked, opened, bleed } = props;
  const fade = bottomFade(look);
  const { rowOrigin, rowControls, openRowInfo, recoverRowInfo } = props;
  const nativeEntry = reportsFocusMoves();
  const entryAvailable = useRef(props.rowInfoAvailable);
  entryAvailable.current = props.rowInfoAvailable;
  const [rowArmed, setRowArmed] = useState(false);
  const handoff = useRef<RowInfoHandoff>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sendHandoff = useCallback(function send(event: RowInfoHandoffEvent) {
    const previous = handoff.current;
    const { state, action } = advanceRowInfoHandoff(previous, event, {
      supported: isTvFormFactor(), available: entryAvailable.current, controls: rowControls.current,
    });
    handoff.current = state;
    const deadline = rowInfoDeadline(state);
    if (deadline !== rowInfoDeadline(previous)) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (timer.current === undefined && deadline !== undefined) {
      timer.current = setTimeout(() => {
        timer.current = undefined;
        send({ type: 'expiry', at: performance.now() });
      }, Math.ceil(deadline - performance.now()));
    }
    if (event.type === 'unmount') return;
    setRowArmed(!!state);
    if (action?.type === 'open') openRowInfo(action.opener);
    if (action?.type === 'recover') recoverRowInfo(action.opener);
  }, [openRowInfo, recoverRowInfo, rowControls]);
  useLayoutEffect(() => {
    if (!nativeEntry) return;
    const unsubscribe = subscribeFocusMoves((move, at) => sendHandoff({ type: 'report', move, at }));
    return () => { unsubscribe(); sendHandoff({ type: 'unmount' }); };
  }, [nativeEntry, sendHandoff]);
  useLayoutEffect(() => {
    if (nativeEntry) sendHandoff({ type: 'availability', origin: rowOrigin.current });
  }, [nativeEntry, props.rowInfoAvailable, rowOrigin, sendHandoff]);
  const noteRowFocus = useCallback((id: string, event: RowFocusEvent) => {
    if (event === 'attach') {
      rowControls.current.add(id);
      return;
    }
    if (event === 'detach') rowControls.current.delete(id);
    if (event === 'focus') {
      rowOrigin.current = id;
      if (nativeEntry) sendHandoff({ type: 'row focus', id });
    } else if (rowOrigin.current === id) {
      rowOrigin.current = undefined;
      if (nativeEntry) sendHandoff({ type: 'opener blur', id, at: performance.now() });
    }
  }, [nativeEntry, rowControls, rowOrigin, sendHandoff]);
  // Forward Tab from the final row button wraps to Close, bypassing the directional destination.
  const nextTab = rowArmed && props.closeButton.current ? findNodeHandle(props.closeButton.current as never) : null;
  const reach = scrubberReach(look.tv, look.touch);
  const { phoneRow } = look;
  const padding = bottomBarPadding(look, props.bottomInset ?? 0);
  // The bar rises from no lower than its row's settled place above the inset (a phone's row: above the edge too).
  const { sink } = phoneRowFit(phoneRow, padding);
  const slide = phoneBarSlide(phoneRow, padding - sink, props.bottomInset ?? 0);
  const shown = useMemo(() => shownStyle(look, visible, slide), [look, visible, slide]);
  return (
    <FocusZone visible={visible} style={shown} backdrop={
      <LinearGradient
        colors={[clear(look.scrim), look.scrim, look.scrim]}
        locations={[0, 0.45, 1]}
        style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, bleed]}
        pointerEvents="none"
      />
    }>
      <View
        style={{
          paddingTop: fade,
          paddingHorizontal: look.gutter,
          paddingBottom: padding,
        }}
      >
        {/* The controls alone, without the fade above them or the padding under them, are what the
            chrome measures: both follow the look and the inset in the frame they change (a rotation). */}
        <View style={{ gap: look.size(phoneRow ? 8 : look.small ? 10 : 14) }} onLayout={event => props.onControlsLayout(event.nativeEvent.layout.height + sink)}>
        {state.actionError && !state.failure ? (
          <Text accessibilityRole="alert" style={look.text(13, 500, look.accent)}>
            {state.actionError}
          </Text>
        ) : null}
        {Platform.OS === 'web' && !look.small && opened === 'chapters' && view.chapters.length ? (
          <ChapterStrip look={look} view={view} disabled={blocked} onSeek={props.seek} />
        ) : null}
        {props.live.live ? (
          <View
            style={{
              alignItems: look.small || props.live.window?.seekable ? 'stretch' : 'flex-start',
              gap: look.size(10),
              // The timeline wrapper starts 10 pt above the drawn row. This padding keeps it inside
              // the live group even when it comes first.
              ...(props.live.window?.seekable && reach.above ? { paddingTop: reach.above, marginTop: -reach.above } : {}),
            }}
          >
            <LiveDial channelId={props.live.channelId} small={look.small} still={look.still} />
            <LiveStatusLine look={look} watch={props.live} />
            {look.small && !props.live.window?.seekable && !props.live.archive && props.live.behind <= 0
              ? <LiveMark look={look} watch={props.live} /> : null}
            {props.live.window?.seekable ? <LiveTimeline {...props} /> : null}
          </View>
        ) : (
          <Timeline {...props} />
        )}
        <RowFocus.Provider value={noteRowFocus}>
          <SteadyControls {...props} nextTab={nextTab ?? undefined} />
        </RowFocus.Provider>
        </View>
        {nativeEntry && rowArmed && props.rowInfoAvailable ? (
          <View nativeID={INFO_ROW_DESTINATION} testID={INFO_ROW_DESTINATION} accessible={false} accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants" aria-hidden focusable pointerEvents="box-none"
            onFocus={() => sendHandoff({ type: 'arrival', at: performance.now() })}
            onBlur={() => sendHandoff({ type: 'destination blur', origin: rowOrigin.current })}
            style={{ position: 'absolute', bottom: 0, left: look.gutter, right: look.gutter, height: 2 }} />
        ) : null}
      </View>
    </FocusZone>
  );
}

/** The timeline and the clock under it. */
function Timeline({ look, state, view, blocked, seek, onActive, visible, reveal, stepFrom }: BottomProps) {
  const reach = scrubberReach(look.tv, look.touch);
  return (
    <View style={reach.above ? { marginTop: -reach.above } : undefined}>
      <Scrubber
        look={look}
        view={view}
        preferred={Platform.isTV && visible && !blocked && reveal === 'timeline'}
        seekBack={(state.playbackChoices ?? defaultPlaybackChoices).seekBack}
        seekForward={(state.playbackChoices ?? defaultPlaybackChoices).seekForward}
        stepFrom={stepFrom}
        disabled={blocked}
        onSeek={seek}
        onActive={onActive}
        thumbnail={state.thumbnail}
        liveScrubSeek={state.liveScrubSeek}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={[look.text(12, 400, look.inkSecondary), { fontVariant: ['tabular-nums'] }]}>{view.elapsed}</Text>
        <Text style={[look.text(12, 400, look.inkSecondary), { fontVariant: ['tabular-nums'] }]}>{view.remaining}</Text>
      </View>
    </View>
  );
}

/**
 * A channel's rewind window (or Start over's programme so far) as the timeline: the start's clock
 * time on the left and the live edge clock on the right.
 * Positions are the window's own; the scrubber works in seconds from its start.
 */
function LiveTimeline({ look, state, view, blocked, seek, onActive, visible, reveal, stepFrom, live }: BottomProps) {
  const window = live.window!;
  const span = Math.max(0, window.edge - window.start);
  const relative = { ...view, position: window.position - window.start, duration: span, buffered: [], chapters: [] };
  const startsAt = live.windowStartAt;
  const reach = scrubberReach(look.tv, look.touch);
  return (
    <View testID="player-live-timeline" style={reach.above ? { marginTop: -reach.above } : undefined}>
      <Scrubber
        key={`${state.plan?.sessionId}:${state.plan?.sourceGeneration}`}
        look={look}
        view={relative}
        preferred={Platform.isTV && visible && !blocked && reveal === 'timeline'}
        seekBack={(state.playbackChoices ?? defaultPlaybackChoices).seekBack}
        seekForward={(state.playbackChoices ?? defaultPlaybackChoices).seekForward}
        stepFrom={() => { const from = stepFrom(); return from === null ? null : from - window.start; }}
        disabled={blocked}
        onSeek={seconds => seek(window.start + seconds)}
        onActive={onActive}
        live={{ label: seconds => time(startsAt + seconds * 1000), color: look.live, atEdge: !window.delayed && !window.startOver }}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={[look.text(12, 400, look.inkSecondary), { fontVariant: ['tabular-nums'] }]}>
          {live.archive === 'startOver' ? msg('catchUp.startOver') + ' · ' + time(startsAt) : time(startsAt)}
        </Text>
        <Text testID="player-live-edge-time" style={[look.text(12, window.delayed ? 600 : 700, window.delayed ? look.ink : look.live), { fontVariant: ['tabular-nums'] }]}>
          {time(live.windowEdgeAt)} · {msg('data.live')}
        </Text>
      </View>
    </View>
  );
}

// Read the live button before React replaces either layout, then focus its replacement after commit.
class RowLayout extends Component<{ compact: boolean; origin: BottomProps['rowOrigin']; children: ReactNode }> {
  getSnapshotBeforeUpdate(previous: Readonly<typeof this.props>) {
    return previous.compact !== this.props.compact ? this.props.origin.current ?? null : null;
  }
  componentDidUpdate(_previous: unknown, _state: unknown, id: string | null) {
    if (id && !focusPlayerButton(id) && !focusPlayerButton('player-more-button')) focusPlayerButton('player-toggle');
  }
  render() { return this.props.children; }
}

const SteadyControls = memo(Controls, sameControls);

function Controls(props: BottomProps) {
  const {
    state,
    look,
    view,
    blocked,
    opened,
    info,
    menuHeight,
    send,
    seekBy,
    seek,
    toggle,
    closeMenu,
    onActive,
    live,
    visible,
    reveal,
    overlay,
    overlaySwitches,
  } = props;
  // A channel plays at the live edge: channel up and down and the LIVE mark take the place of
  // the seek steps; no speed, no chapters. A rewind window brings the steps back.
  const timeline = !live.live;
  const rewind = live.live && !!live.window?.seekable;
  const [rowWidth, setRowWidth] = useState<number>();
  const startOverLabel = !timeline && !live.archive && !!live.startOver;
  const showLiveMark = !timeline || live.archive === 'catchUp';
  const showMultiview = !timeline && !live.archive && !!live.channelId;
  const showTicker = !timeline && !!overlay?.available;
  // Reserve each touch target and the space for labels that can change during playback.
  const tenFoot = isTvFormFactor();
  const iconCount = 4 + (tenFoot ? 2 : 0) + [ // Volume, subtitles, audio and quality.
    timeline || rewind, timeline || rewind, // The two seek buttons.
    timeline || (live.archive === 'startOver' && !!live.window),
    timeline && !!state.nextEpisode,
    !timeline, !timeline, // Channel up and down.
    showMultiview, showTicker,
    !!state.disc?.topMenu, !!state.disc?.popupMenu, !!state.disc,
    timeline, timeline, timeline && !!state.sleep, // Speed, chapters and sleep.
    !!state.picture, view.pip, view.fullscreen,
  ].filter(Boolean).length;
  const labelWidths = [...(showLiveMark ? [LIVE_LABEL_WIDTH] : []),
    ...(startOverLabel ? [START_OVER_LABEL_WIDTH] : [])];
  const { phoneRow } = look;
  const controlsWidth = look.size(phoneRow ? PLAYER_BUTTON_WIDTH : 52) + iconCount * look.size(PLAYER_BUTTON_WIDTH)
    + labelWidths.reduce((width, label) => width + look.size(label), 0)
    + (iconCount + labelWidths.length) * look.size(8);
  const fit = fitChromeRow(rowWidth ?? (look.small ? 0 : Infinity), controlsWidth, look.tv ? 0 : volumeSliderWidth(look));
  const overflow = fit === 'overflow';
  const gap = look.size(overflow ? PHONE_CONTROL_GAP : 8);
  const compact = rowWidth === undefined ? { showSteps: look.showSteps, wrap: true } : compactChromeRow(rowWidth, tenFoot, compactPlayWidth(phoneRow));
  const fitRow = phoneRowFit(phoneRow, bottomBarPadding(look, props.bottomInset ?? 0));
  const rowLayout = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    setRowWidth(layout.width);
    props.onRowLayout(layout.height);
  };
  const [menuInput, setMenuInput] = useState<InfoInput>();
  useLayoutEffect(() => setMenuInput(undefined), [opened, state.target?.kind, state.target?.id, state.plan?.sessionId]);
  const backHeld = useBackHeld();
  const afterMenu = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (opened || backHeld || !afterMenu.current) return;
    const leave = afterMenu.current;
    afterMenu.current = null;
    leave();
  }, [opened, backHeld]);
  const leaveFromMenu = (leave: () => void) => {
    // The watch blocks route removal while its menu holds Back.
    afterMenu.current = leave;
    closeMenu();
  };
  const anchorRef = useRef<ComponentRef<typeof View>>(null);
  // Back to live leaves as it takes the picture to the edge (the LIVE mark is not a control): focus
  // goes to the play toggle, not wherever the engine finds next (the top bar's Close on Android TV).
  const toggleRef = useRef<Focusable | null>(null);
  const names: Record<Exclude<Opened, null>, string> = {
    subtitles: msg('ui.subtitles'),
    audio: msg('ui.audio'),
    quality: msg('ui.quality'),
    speed: msg('player.speed'),
    sleep: msg('player.sleep'),
    chapters: msg('ui.chapters'),
    more: msg('ui.playbackSettings'),
    volume: msg('ui.volume'),
  };
  const menu = opened === 'chapters' && Platform.OS === 'web' && !look.small ? null : opened;
  const contents = (name: Exclude<Opened, null>): ReactNode => {
    switch (name) {
      case 'more':
        return <PhoneActions {...props} timeline={timeline} rewind={rewind} showSteps={compact.showSteps} leaveFromMenu={leaveFromMenu} />;
      case 'volume':
        return <View style={{ paddingHorizontal: look.size(12) }}>
          <Volume look={look} view={view} send={send} onActive={onActive} slider />
        </View>;
      case 'chapters':
        return <ChapterStrip look={look} view={view} disabled={blocked} onSeek={seek} />;
      case 'subtitles':
        return <SubtitlesMenu look={look} view={view} blocked={blocked} send={send} overlays={overlaySwitches} />;
      case 'audio':
        return <AudioMenu look={look} view={view} blocked={blocked} send={send} />;
      case 'quality':
        return qualityMenuRows({
          look, view, plan: state.plan, blocked, send, switchVersion: state.switchVersion,
          pendingVersionId: state.pendingVersionId, versionMessage: state.versionMessage,
          useAutomaticVersion: state.useAutomaticVersion,
          pendingQualityId: state.pendingQualityId, info, onInfo: () => setMenuInput(lastInput()),
          streaming: state.streaming, autoplay: state.episode ? state.autoplay : undefined,
          playbackChoices: state.playbackChoices, setPlaybackChoice: state.setPlaybackChoice,
        });
      case 'speed':
        return <SpeedMenu look={look} view={view} blocked={blocked} send={send} />;
      case 'sleep':
        return state.sleep ? <SleepMenu look={look} sleep={state.sleep} episode={!!state.episode} /> : null;
    }
  };
  // Each cluster keeps its measured intrinsic width. Yoga/the browser can move the
  // whole cluster onto the next line, then wrap its own controls if it fills that line.
  const cluster: ViewStyle = {
    maxWidth: '100%', flexShrink: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap,
  };
  const panel = menu && props.presentPanel ? (
    <OutlineInside.Provider value={false}><RowFocus.Provider value={null}>
      <MenuPanel look={look} name={names[menu]} maxHeight={menuHeight} wide={menu === 'quality' && (state.plan?.versions?.length ?? 0) > 1} anchorRef={anchorRef}
        onClose={closeMenu} onDismissed={menu === 'quality' && menuInput ? () => { setMenuInput(undefined); props.openInfo(menuInput); } : undefined} onPanelLayout={props.onMenuLayout}>
        {contents(menu)}
      </MenuPanel>
    </RowFocus.Provider></OutlineInside.Provider>
  ) : null;
  // Each TV button is a native focus destination. The play toggle claims focus once on reveal.
  const play = (
    <ChromeButton
      key={Platform.isTV && visible && !blocked ? 'focus-ready' : 'inactive'}
      look={look}
      primary
      preferred={Platform.isTV && visible && !blocked && (reveal === 'toggle' || (!timeline && !rewind))}
      icon={view.playing ? 'pause' : 'play'}
      label={view.ended ? msg('ui.finished') : view.playing ? msg('ui.pause') : msg('ui.play')}
      disabled={blocked}
      size={phoneRow ? PLAYER_BUTTON_WIDTH : overflow ? PHONE_PLAY_WIDTH : 52}
      face={phoneRow ? PHONE_PLAY_FACE : undefined}
      testID="player-toggle"
      buttonRef={toggleRef}
      onPress={() => { if (view.playing) live.leftLive(); send({ type: view.playing ? 'pause' : 'play' }); }}
    />
  );
  const { seekBack, seekForward } = state.playbackChoices ?? defaultPlaybackChoices;
  const steps = (
    <>
      <ChromeButton
        look={look}
        icon="skipBack" stepSeconds={seekBack}
        label={msg('ui.backSeconds', { seconds: seekBack })}
        disabled={blocked}
        testID="player-back-10"
        onPress={() => seekBy(-seekBack)}
      />
      <ChromeButton
        look={look}
        icon="skipForward" stepSeconds={seekForward}
        label={msg('ui.forwardSeconds', { seconds: seekForward })}
        disabled={blocked || (rewind ? !live.window?.delayed && !live.window?.startOver : view.duration <= 0)}
        testID="player-forward-10"
        onPress={() => seekBy(seekForward)}
      />
    </>
  );
  const captions = (
    <ChromeButton look={look} icon={view.subtitleId ? 'captionsOn' : 'captions'}
      compact label={names.subtitles} selected={opened === 'subtitles'}
      testID="player-cc-button" onPress={() => toggle('subtitles')} />
  );
  const volume = fit === 'full' || look.tv
    ? <Volume look={look} view={view} send={send} onActive={onActive} slider={!look.tv} />
    : <ChromeButton look={look} icon={view.muted || view.volume <= 0 ? 'speakerMute' : 'speaker'}
        compact label={names.volume} selected={opened === 'volume'}
        testID="player-volume-button" onPress={() => toggle('volume')} />;
  const channels = <LiveZap look={look} watch={live} disabled={!live.canZap} />;
  const more = <ChromeButton look={look} icon="more" compact label={names.more} selected={opened === 'more'}
    testID="player-more-button" onPress={() => toggle('more')} />;
  const infoButton = tenFoot ? <InfoButton look={look} open={props.openInfo} nextFocusForward={props.nextTab} /> : null;
  const row = overflow ? (
    <View ref={anchorRef} collapsable={false} onLayout={rowLayout} style={{ gap, marginBottom: -fitRow.sink }}>
      {showLiveMark && !look.small ? <LiveMark look={look} watch={live} onLeave={() => focusLater(toggleRef)} /> : null}
      <View testID="player-phone-controls"
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: compact.wrap ? 'wrap' : 'nowrap', gap,
          marginStart: -fitRow.start, marginEnd: -fitRow.end }}>
        <View style={cluster}>
          {play}
          {compact.showSteps ? (timeline || rewind ? steps : channels) : null}
        </View>
        <View style={cluster}>
          {volume}
          {captions}
          {more}
          {infoButton}
        </View>
      </View>
      {panel}
    </View>
  ) : (
    <View ref={anchorRef} collapsable={false} onLayout={rowLayout} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap, marginBottom: -fitRow.sink }}>
      {/* As in the overflow row, the end faces meet the timeline's ends; the measured row keeps its width. */}
      <View style={[cluster, { marginStart: -fitRow.start }]}>
        {play}
        {timeline || rewind ? steps : null}
        {timeline ? <ChromeButton look={look} icon="restart" label={msg('ui.startOver')}
          disabled={blocked} testID="player-start-over" onPress={() => seek(0)} /> : null}
        {/* An episode's next one, at any time, and after it ends (where it takes TV focus). */}
        {timeline && state.nextEpisode ? <ChromeButton look={look} icon="next" label={nextButtonLabel(state.nextEpisode)}
          preferred={Platform.isTV && visible && view.ended} testID="player-next-episode" onPress={state.nextEpisode.play} /> : null}
        {/* On a channel: the programme on air from its start (its start is in the archive); in Start over, back to its beginning. */}
        {!timeline && live.archive === 'startOver' && live.window ? <ChromeButton look={look} icon="restart" label={msg('ui.startOver')}
          disabled={blocked} testID="player-start-over" onPress={() => seek(live.window!.start)} /> : null}
        {startOverLabel && live.startOver ? <ChromeButton look={look} icon="restart" text={msg('catchUp.startOver')} label={msg('catchUp.startOver')}
          disabled={blocked} testID="player-start-over" onPress={live.startOver} /> : null}
        {timeline ? null : channels}
        {timeline || live.archive ? null : <LiveMultiview look={look} watch={live} muted={view.muted} />}
        {volume}
        {showLiveMark && !look.small ? <LiveMark look={look} watch={live} onLeave={() => focusLater(toggleRef)} /> : null}
      </View>
      <View style={[cluster, { marginLeft: 'auto', marginEnd: -fitRow.end, justifyContent: 'flex-end' }]}>
        {!timeline && overlay?.available ? (
          <ChromeButton
            look={look}
            icon={overlay.ticker ? 'tickerOn' : 'ticker'}
            compact
            label={msg(overlay.ticker ? 'player.hideOverlay' : 'player.showOverlay', { name: overlay.label })}
            selected={overlay.ticker}
            testID="player-ticker-button"
            onPress={overlay.toggleTicker}
          />
        ) : null}
        {state.disc?.topMenu ? <ChromeButton look={look} icon="chapters" compact label={msg('ui.discTopMenu')}
          testID="player-disc-top-menu" onPress={state.disc.topMenu} /> : null}
        {state.disc?.popupMenu ? <ChromeButton look={look} icon="more" compact label={msg('ui.discPopupMenu')}
          testID="player-disc-popup-menu" onPress={state.disc.popupMenu} /> : null}
        {state.disc ? <ChromeButton look={look} icon="stop" compact label={msg('ui.discStop')}
          testID="player-disc-stop" onPress={state.disc.stop} /> : null}
        {captions}
        <ChromeButton
          look={look}
          icon="audio"
          compact
          label={names.audio}
          selected={opened === 'audio'}
          testID="player-audio-button"
          onPress={() => toggle('audio')}
        />
        <ChromeButton
          look={look}
          icon="quality"
          compact
          label={names.quality}
          selected={opened === 'quality'}
          testID="player-quality-button"
          onPress={() => toggle('quality')}
        />
        {timeline ? (
          <>
            <ChromeButton
              look={look}
              icon="speed"
              compact
              label={names.speed}
              selected={opened === 'speed'}
              testID="player-speed-button"
              onPress={() => toggle('speed')}
            />
            <ChromeButton
              look={look}
              icon="chapters"
              compact
              label={msg('ui.chapters')}
              selected={opened === 'chapters'}
              disabled={!view.chapters.length}
              testID="player-chapters-button"
              onPress={() => toggle('chapters')}
            />
            {state.sleep ? (
              <ChromeButton
                look={look}
                icon="moon"
                compact
                label={names.sleep}
                selected={opened === 'sleep' || state.sleep.value.mode !== 'off'}
                testID="player-sleep-button"
                onPress={() => toggle('sleep')}
              />
            ) : null}
          </>
        ) : null}
        {state.picture ? (
          <ChromeButton
            look={look}
            icon={state.picture.fill ? 'pictureFill' : 'pictureFit'}
            compact
            label={msg(state.picture.fill ? 'player.picture.fit' : 'player.picture.fill')}
            selected={state.picture.fill}
            testID="player-picture-button"
            onPress={() => state.picture?.set(!state.picture.fill)}
          />
        ) : null}
        {view.pip ? (
          <ChromeButton
            look={look}
            icon="pip"
            compact
            label={msg('ui.pictureInPicture')}
            testID="player-pip-button"
            disabled={!view.pipReady}
            onPress={() => send({ type: 'pip' })}
          />
        ) : null}
        {view.fullscreen ? (
          <ChromeButton
            look={look}
            testID="player-fullscreen"
            icon="fullscreen"
            compact
            label={msg(view.fullscreenActive ? 'ui.exitFullscreen' : 'ui.fullscreen')}
            selected={view.fullscreenActive}
            onPress={props.toggleFullscreen}
          />
        ) : null}
        {tenFoot ? more : null}
        {infoButton}
      </View>
      {panel}
    </View>
  );
  return <OutlineInside.Provider value={phoneRow}><RowLayout compact={overflow} origin={props.rowOrigin}>{row}</RowLayout></OutlineInside.Provider>;
}

function PhoneActions({ look, state, view, blocked, live, overlay, seek, seekBy, send, toggle, closeMenu, timeline, rewind, toggleFullscreen, showSteps, leaveFromMenu }: BottomProps & {
  timeline: boolean;
  rewind: boolean;
  showSteps: boolean;
  leaveFromMenu(leave: () => void): void;
}) {
  const multiview = useMultiview();
  const { seekBack, seekForward } = state.playbackChoices ?? defaultPlaybackChoices;
  const action = (icon: PlayerIconName, label: string, testID: string, onPress: () => void, disabled = false, stepSeconds?: number) => (
    <MenuAction look={look} icon={icon} label={label} testID={testID} disabled={disabled} stepSeconds={stepSeconds}
      onPress={() => { closeMenu(); onPress(); }} />
  );
  const submenu = (icon: PlayerIconName, label: string, id: Exclude<Opened, null>, testID: string, disabled = false) => (
    <MenuAction look={look} icon={icon} label={label} testID={testID} disabled={disabled} onPress={() => toggle(id)} />
  );
  const atStart = live.archive === 'startOver' && live.window?.start;
  return (
    <>
      {!showSteps && (timeline || rewind) ? <>
        {action('skipBack', msg('ui.backSeconds', { seconds: seekBack }), 'player-back-10', () => seekBy(-seekBack), blocked, seekBack)}
        {action('skipForward', msg('ui.forwardSeconds', { seconds: seekForward }), 'player-forward-10', () => seekBy(seekForward),
          blocked || (rewind ? !live.window?.delayed && !live.window?.startOver : view.duration <= 0), seekForward)}
      </> : null}
      {!timeline && (rewind || !showSteps) ? <>
        {action('channelUp', msg('live.channelUp'), 'player-channel-up', () => live.zap(-1), !live.canZap)}
        {action('channelDown', msg('live.channelDown'), 'player-channel-down', () => live.zap(1), !live.canZap)}
      </> : null}
      {timeline || typeof atStart === 'number' ? action('restart', msg('ui.startOver'), 'player-start-over',
        () => seek(typeof atStart === 'number' ? atStart : 0), blocked) : null}
      {!timeline && !live.archive && live.startOver ? action('restart', msg('catchUp.startOver'), 'player-start-over', live.startOver, blocked) : null}
      {timeline && state.nextEpisode ? action('next', nextButtonLabel(state.nextEpisode),
        'player-next-episode', state.nextEpisode.play) : null}
      {!(live.window?.delayed && live.window.seekable) && (live.live || live.archive === 'catchUp') && (live.behind > 0 || live.archive || (live.paused && !!live.window?.seekable))
        ? action('live', msg('catchUp.backToLive'), 'player-go-live', live.backToLive) : null}
      {!timeline && !live.archive && multiview && live.channelId ? (
        <MenuAction look={look} icon="tiles" label={msg('multiview.add')} testID="player-multiview"
          onPress={() => leaveFromMenu(() => multiview.open(live.channelId, { replace: true, muted: view.muted }))} />
      ) : null}
      {!timeline && overlay?.available ? action(overlay.ticker ? 'tickerOn' : 'ticker',
        msg(overlay.ticker ? 'player.hideOverlay' : 'player.showOverlay', { name: overlay.label }), 'player-ticker-button', overlay.toggleTicker) : null}
      {state.disc?.topMenu ? action('chapters', msg('ui.discTopMenu'), 'player-disc-top-menu', state.disc.topMenu) : null}
      {state.disc?.popupMenu ? action('more', msg('ui.discPopupMenu'), 'player-disc-popup-menu', state.disc.popupMenu) : null}
      {state.disc ? action('stop', msg('ui.discStop'), 'player-disc-stop', state.disc.stop) : null}
      {submenu('audio', msg('ui.audio'), 'audio', 'player-audio-button')}
      {submenu('quality', msg('ui.quality'), 'quality', 'player-quality-button')}
      {timeline ? <>
        {submenu('speed', msg('player.speed'), 'speed', 'player-speed-button')}
        {submenu('chapters', msg('ui.chapters'), 'chapters', 'player-chapters-button', !view.chapters.length)}
        {state.sleep ? submenu('moon', msg('player.sleep'), 'sleep', 'player-sleep-button') : null}
      </> : null}
      {state.picture ? action(state.picture.fill ? 'pictureFill' : 'pictureFit',
        msg(state.picture.fill ? 'player.picture.fit' : 'player.picture.fill'), 'player-picture-button',
        () => state.picture?.set(!state.picture.fill)) : null}
      {view.pip ? action('pip', msg('ui.pictureInPicture'), 'player-pip-button', () => send({ type: 'pip' }), !view.pipReady) : null}
      {view.fullscreen ? action('fullscreen', msg(view.fullscreenActive ? 'ui.exitFullscreen' : 'ui.fullscreen'), 'player-fullscreen-button', toggleFullscreen) : null}
    </>
  );
}
