// The chrome's two bars over gradients that fade into the picture: the top bar (close, and
// what is playing) and the bottom bar (a refused command, the chapter strip, the timeline,
// the clock, then icon transport and the screening controls with their menus). Both fade
// in place with the chrome's visibility.
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { Component, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { findNodeHandle, Platform, Pressable, Text, useWindowDimensions, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { defaultPlaybackChoices, msg, time } from '@vela/core';
import { easing } from '../../motion';
import { useHost } from '../../host';
import { NativeButtons, ChromeButton, focusPlayerButton, OutlineInside, RowFocus, type RowFocusEvent } from './button';
import { ChapterList, ChapterStrip } from './chapters';
import { LiveDial, LiveMark, LiveMultiview, LiveStatusLine, LiveZap, type LiveWatch } from './live';
import { nextButtonLabel } from './next-title';
import { confirmNext, type NextConfirmation } from './next-confirmation';
import type { CommandInput, PlayerChromeState } from './context';
import type { OverlaySwitch } from '../../surfaces/player';
import type { PlayerLook } from './look';
import { bottomBarPadding, compactChromeRow, compactPlayWidth, fitTransportControls, type TransportControl, toolbarFit, PHONE_NEXT_GAP, PHONE_PLAY_FACE, PHONE_PLAY_WIDTH, phoneRowFit, PLAYER_BUTTON_WIDTH } from './phone-layout';
import { FactChip, MenuAction, MenuPanel } from './menu';
import type { Menu } from './menu-stack';
import { AudioMenu, PreferencesMenu, qualityMenuRows, SleepMenu, SpeedMenu, SubtitlesMenu } from './menus';
import { fitBarFacts, type BarFacts } from './bar-facts';
import { playbackEndsAt } from './paused-info-model';
import { scrubberReach, seekPreviewSource, type PlayerView } from './present';
import { sameControls } from './steady-controls';
import { Scrubber } from './scrubber';
import { SCRUBBER_TEST_ID, type RemoteTimeline } from './remote-actions';
import { sameNativeControlsSource, type NativeControlsLayerProps } from './native-controls-contract';
import { Volume, volumeSliderWidth } from './volume';
import type { Focusable } from '../../escape';
import {
  INFO_BUTTON, INFO_ROW_DESTINATION, advanceRowInfoHandoff, rowInfoDeadline,
  type InfoInput, type RowInfoHandoff, type RowInfoHandoffEvent,
} from './info-access';
import { isTvFocus, isTvFormFactor, lastInput, reportsFocusMoves, subscribeFocusMoves } from '../../tv-focus';
import type { PlayerIconName } from './icons';
import { useMultiview } from '../multiview/context';
import { focusZoneProps } from './key-target';
import { PLAYER_CHROME_TRANSITION_MS } from './idle-visibility';
import { PlayerControlsLayer } from './controls-layer';
import type { SeekReason } from '@vela/protocol/types';

/** TV: focus to a control once the one it replaces has left the tree. */
function focusLater(target: { current: Focusable | null }): void {
  if (!Platform.isTV) return;
  requestAnimationFrame(() => target.current?.requestTVFocus?.());
}

const LIVE_LABEL_WIDTH = 140;
const START_OVER_LABEL_WIDTH = 144;

export type Opened = Menu | null;
/** Where a TV chrome's focus lands as it comes up. */
export type Reveal = 'toggle' | 'timeline';

/** `#rrggbb[aa]` with no alpha, so a gradient fades in the colour itself rather than through black. */
function clear(colour: string): string {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(colour);
  return hex ? `#${hex[1]}00` : 'transparent';
}

// UIKit must be able to focus the controls in the same commit that removes the hidden
// picture target. An animated bar can still be moving when requestTVFocus is processed.
function shownStyle(look: PlayerLook, visible: boolean): ViewStyle {
  return {
    opacity: visible ? 1 : 0,
    transitionProperty: ['opacity'],
    transitionDuration: look.tv || look.still ? 0 : PLAYER_CHROME_TRANSITION_MS,
    // Native Reanimated takes a bezier only as cubicBezier(): easing() converts the CSS text.
    transitionTimingFunction: easing('cubic-bezier(0.16, 1, 0.3, 1)'),
  } as ViewStyle;
}

type QuietKeys = NativeControlsLayerProps['quietKeys'];

/** Hidden controls leave the focus tree. Native TV removes its focus guides as well so
 * they cannot retain a destination in the hidden row. */
function FocusZone({ visible, style, backdrop, children, Layer, armed, quietKeys, still, onControlMove }: {
  Layer?: PlayerChromeState['NativeControlsLayer'];
  onControlMove?: NativeControlsLayerProps['onControlMove'];
  armed?: boolean;
  quietKeys?: QuietKeys;
  still?: boolean;
  visible: boolean;
  style: ViewStyle;
  backdrop: ReactNode;
  children: ReactNode;
}) {
  if (Layer) return <PlayerControlsLayer Layer={Layer} shown={visible} armed={!!armed} quietKeys={quietKeys} still={!!still} onControlMove={onControlMove} backdrop={backdrop}
    diagnostics={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'}>
    {children}
  </PlayerControlsLayer>;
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
  Layer?: PlayerChromeState['NativeControlsLayer'];
  Button?: PlayerChromeState['NativeControlsButton'];
  armed?: boolean;
  quietKeys?: QuietKeys;
  menuOpen: boolean;
  closeButton: React.RefObject<Focusable | null>;
  facts: BarFacts;
  openInfo?(input: InfoInput): void;
  look: PlayerLook;
  /** The channel over a live programme's title, in place of Now playing. */
  channel?: string;
  title: string;
  logo?: string;
  episode?: string;
  visible: boolean;
  bleed?: ViewStyle;
  fadeTrim: number;
  onClose(): void;
}

export const topFade = (look: PlayerLook) => look.small ? (look.short ? 44 : 72) : look.size(140);

/** Drawn again only when its props change (not for the clock). */
export const TopBar = memo(function TopBar({ menuOpen, look, channel, title, logo, episode, visible, bleed, fadeTrim, onClose, openInfo, closeButton, facts, Layer, Button, armed, quietKeys }: TopProps) {
  const { image } = useHost();
  const [failedLogo, setFailedLogo] = useState<string>();
  const source = useMemo(() => logo && image(logo), [image, logo]);
  const titleSize = look.small ? 24 : 34;
  const showFacts = !!facts.delivery || facts.output.length > 0;
  const nonTvInfo = isTvFormFactor() ? undefined : openInfo;
  const fade = topFade(look);
  const web = Platform.OS === 'web';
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
  const shown = useMemo(() => shownStyle(look, visible), [look, visible]);
  return (
    <FocusZone visible={visible} Layer={Layer} armed={armed} quietKeys={quietKeys} still={look.still || look.tv} style={shown} backdrop={
      <LinearGradient
        testID="player-top-scrim"
        colors={[look.scrim, look.scrim, clear(look.scrim)]}
        locations={[0, 0.55, 1]}
        style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: fadeTrim }, bleed]}
        pointerEvents="none"
      />
    }>
      <NativeButtons.Provider value={Button}><View
        pointerEvents={menuOpen ? 'box-none' : 'auto'}
        testID="player-top-bar"
        {...(web ? { dataSet: { velaPlayerHeader: visible ? 'visible' : 'hidden' } } : {})}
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
          <Text numberOfLines={1} testID="player-eyebrow"
            style={[look.text(10, 650, look.inkQuiet), { letterSpacing: look.size(1.4), textTransform: 'uppercase' }]}
          >
            {channel || msg('ui.nowPlaying')}
          </Text>
          {source && failedLogo !== logo ? (
            <Image key={logo} source={source} testID="player-title" accessible accessibilityLabel={title}
              contentFit="contain" contentPosition="left" onError={() => setFailedLogo(logo)}
              style={{ alignSelf: 'stretch', height: look.size(titleSize * 2.4) }} />
          ) : (
            <Text testID="player-title" numberOfLines={1}
              style={[
                look.display(titleSize),
                { textShadowColor: look.shadow, textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 18 },
              ]}>
              {title}
            </Text>
          )}
          {episode ? <Text numberOfLines={1} style={[look.text(14, 500), { textShadowColor: look.shadow, textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 8 }]}>{episode}</Text> : null}
        </View>
        {showFacts ? <BarFactRow look={look} facts={facts} openInfo={nonTvInfo} start={factsStart}
          available={factsWidth} fade={fade} /> : null}
        {nonTvInfo ? <InfoButton look={look} open={nonTvInfo} /> : null}
      </View></NativeButtons.Provider>
    </FocusZone>
  );
});

interface BottomProps {
  remoteElsewhere?: boolean;
  quietKeys?: QuietKeys;
  onInputActivity?(): void;
  noteNativeSeek?(seconds: number, reason?: SeekReason): void;
  closeButton: React.RefObject<Focusable | null>;
  rowInfoAvailable: boolean;
  nextTab?: number;
  rowOrigin: React.RefObject<{ id: string } | undefined>;
  rowControls: React.RefObject<Set<string>>;
  openRowInfo(opener: string): void;
  recoverRowInfo(opener: string | undefined): void;
  openInfo(input: InfoInput): void;
  look: PlayerLook;
  state: PlayerChromeState;
  view: PlayerView;
  visible: boolean;
  reveal: Reveal;
  /** The bar is up only because the viewer changed channel: no control claims focus,
   * which stays on the picture until the viewer asks for the bar (chrome.tsx). */
  informational?: boolean;
  /** The target of a step taken a moment ago, which the engine has yet to report. */
  stepFrom(): number | null;
  remoteTimeline: React.RefObject<RemoteTimeline | null>;
  /** The timeline gained or lost focus. */
  onTimelineFocus?(focused: boolean): void;
  /** TV: native focus target below the timeline (first paused rail when mounted). */
  timelineNextFocusUp?: number;
  onTimelineNode?(tag: number | undefined): void;
  onToggleNode?(tag: number | undefined): void;
  blocked: boolean;
  opened: Opened;
  dialogKey: number;
  onDialogEvent(event: 'show' | 'dismiss' | 'unmount'): void;
  menuFrom?: string;
  inlineChapters: boolean;
  menuFocus?: string;
  popMenu(source?: 'dialog'): void;
  onNextIntent(): void;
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
  seek(seconds: number, reason?: SeekReason): void;
  seekBy(seconds: number): void;
  toggle(menu: Exclude<Opened, null>, from?: string): void;
  closeMenu(): void;
  onActive(active: boolean): void;
  onPreviewClearance(clearance: number): void;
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
  const latestLive = useRef(props.live);
  latestLive.current = props.live;
  const liveActions = useMemo(() => ({
    backToLive: () => latestLive.current.backToLive(),
    leftLive: () => latestLive.current.leftLive(),
    startOver: () => latestLive.current.startOver?.(),
    zap: (step: -1 | 1) => latestLive.current.zap(step),
  }), []);
  const toolbarLive = state.NativePlayerControls
    ? { ...props.live, ...liveActions, startOver: props.live.startOver ? liveActions.startOver : null }
    : props.live;
  const next = state.nextEpisode;
  const phoneNext = look.phoneRow && !props.live.live && next?.episode.kind === 'episode';
  const confirmKey = phoneNext && visible && !blocked && !opened
    ? JSON.stringify([state.target?.id, state.plan?.sessionId, next.episode.id]) : null;
  const [confirmation, setConfirmation] = useState<NextConfirmation | null>(null);
  const pending = confirmation?.key === confirmKey ? confirmation : null;
  useEffect(() => { setConfirmation(null); }, [confirmKey]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setConfirmation(current => current === pending ? null : current),
      Math.max(0, pending.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);
  const pressNext = useCallback(() => {
    if (!confirmKey || !next) return;
    props.onNextIntent();
    const intent = confirmNext(pending, confirmKey, Date.now());
    setConfirmation(intent);
    if (!intent) next.play();
  }, [confirmKey, next, pending, props.onNextIntent]);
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
    if (nativeEntry) sendHandoff({ type: 'availability', origin: rowOrigin.current?.id });
  }, [nativeEntry, props.rowInfoAvailable, rowOrigin, sendHandoff]);
  const activity = props.onInputActivity;
  const noteRowFocus = useCallback((id: string, event: RowFocusEvent) => {
    if (event === 'attach') {
      rowControls.current.add(id);
      return;
    }
    if (event === 'detach') rowControls.current.delete(id);
    if (event === 'focus') {
      activity?.();
      rowOrigin.current = { id };
      if (nativeEntry) sendHandoff({ type: 'row focus', id });
    } else if (rowOrigin.current?.id === id) {
      rowOrigin.current = undefined;
      if (nativeEntry) sendHandoff({ type: 'opener blur', id, at: performance.now() });
    }
  }, [nativeEntry, rowControls, rowOrigin, sendHandoff, activity]);
  // Forward Tab from the final row button wraps to Close, bypassing the directional destination.
  const nextTab = rowArmed && props.closeButton.current ? findNodeHandle(props.closeButton.current as never) : null;
  const reach = scrubberReach(look.tv, look.touch);
  const { phoneRow } = look;
  const padding = bottomBarPadding(look, props.bottomInset ?? 0);
  const { sink } = phoneRowFit(phoneRow, padding);
  const shown = useMemo(() => shownStyle(look, visible), [look, visible]);
  return (
    <FocusZone visible={visible} Layer={state.NativeControlsLayer} armed={state.routeFocused !== false && !blocked && !opened && !props.remoteElsewhere} quietKeys={props.quietKeys}
      still={look.still || look.tv} style={shown}
      onControlMove={({ nativeEvent: { id, previous } }) => {
        if (previous === SCRUBBER_TEST_ID) props.onTimelineFocus?.(false);
        else if (previous) noteRowFocus(previous, 'blur');
        if (id === SCRUBBER_TEST_ID) {
          activity?.();
          props.onTimelineFocus?.(true);
        } else if (id) noteRowFocus(id, 'focus');
      }}
      backdrop={
      <LinearGradient
        colors={[clear(look.scrim), look.scrim, look.scrim]}
        locations={[0, 0.45, 1]}
        style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, bleed]}
        pointerEvents="none"
      />
    }>
      <View pointerEvents={opened ? 'box-none' : 'auto'}
        style={{
          paddingTop: fade,
          paddingHorizontal: look.gutter,
          paddingBottom: padding,
        }}
      >
        {/* The controls alone, without the fade above them or the padding under them, are what the
            chrome measures: both follow the look and the inset in the frame they change (a rotation). */}
        <NativeButtons.Provider value={state.NativeControlsButton}>
        <View style={{ gap: look.size(phoneRow ? 8 : look.small ? 10 : 14) }} onLayout={event => props.onControlsLayout(event.nativeEvent.layout.height + sink)}>
        {state.actionError && !state.failure ? (
          <Text accessibilityRole="alert" style={look.text(13, 500, look.accent)}>
            {state.actionError}
          </Text>
        ) : null}
        {pending && next ? (
          <View testID="player-next-confirmation" style={{ alignSelf: 'flex-end', maxWidth: '100%', flexDirection: 'row',
            alignItems: 'center', gap: 8, paddingStart: 12, paddingEnd: 4, borderRadius: look.radiusControl, backgroundColor: look.popover }}>
            <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[look.text(14, 650), { flexShrink: 1 }]}>
              {msg('player.nextConfirm', { name: next.label })}
            </Text>
            <ChromeButton look={look} icon="back" label={msg('cardMenu.undo')} text={msg('cardMenu.undo')}
              testID="player-next-undo" onPress={() => setConfirmation(null)} />
          </View>
        ) : null}
        {props.inlineChapters && view.chapters.length ? (
          <ChapterStrip look={look} view={view} disabled={blocked} onSeek={seconds => props.seek(seconds, 'chapter')} />
        ) : null}
        {props.live.live ? (
          <View
            style={{
              alignItems: look.small || props.live.rewinds ? 'stretch' : 'flex-start',
              gap: look.size(10),
              // Native TV control tooltips open above the buttons. Keep the live
              // clock labels clear of that space, including wider translations.
              marginBottom: look.tv && props.live.rewinds ? look.size(20) : undefined,
              // The timeline wrapper starts 10 pt above the drawn row. This padding keeps it inside
              // the live group even when it comes first.
              ...(props.live.window?.seekable && reach.above ? { paddingTop: reach.above, marginTop: -reach.above } : {}),
            }}
          >
            <LiveDial channelId={props.live.channelId} small={look.small} still={look.still} />
            <LiveStatusLine look={look} watch={props.live} />
            {look.small && !props.live.rewinds && !props.live.archive && props.live.behind <= 0
              ? <LiveMark look={look} watch={props.live} /> : null}
            {props.live.window?.seekable ? state.NativePlayerControls && state.plan ? <NativeTimeline {...props} /> : <LiveTimeline {...props} />
              : props.live.rewinds ? <LiveTimelinePlace look={look} live={props.live} native={!!state.NativePlayerControls && !!state.plan} /> : null}
          </View>
        ) : (
          <Timeline {...props} />
        )}
        <RowFocus.Provider value={noteRowFocus}>
          <SteadyControls {...props} live={toolbarLive} nextTab={nextTab ?? undefined} phoneNext={phoneNext ? pressNext : undefined} />
        </RowFocus.Provider>
        </View>
        </NativeButtons.Provider>
        {nativeEntry && rowArmed && props.rowInfoAvailable ? (
          <View nativeID={INFO_ROW_DESTINATION} testID={INFO_ROW_DESTINATION} accessible={false} accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants" aria-hidden focusable pointerEvents="box-none"
            onFocus={() => sendHandoff({ type: 'arrival', at: performance.now() })}
            onBlur={() => sendHandoff({ type: 'destination blur', origin: rowOrigin.current?.id })}
            style={{ position: 'absolute', bottom: 0, left: look.gutter, right: look.gutter, height: 2 }} />
        ) : null}
      </View>
    </FocusZone>
  );
}

/** The VOD timeline and its time labels. */
function Timeline(props: BottomProps) {
  return props.state.NativePlayerControls && props.state.plan
    ? <NativeTimeline {...props} />
    : <ReactTimeline {...props} />;
}

const timelineTrackHeight = (look: PlayerLook) => look.size(look.tv ? 30 : 22);
/** The clocks under the native timeline, which hold a finger's reach below its bar too. */
const nativeTimelineLabels = (look: PlayerLook, fontScale: number) =>
  Math.ceil(Math.max(look.size(18) * fontScale, scrubberReach(look.tv, look.touch).below));

/** Where a channel's timeline will be, before there is enough of it to seek in: nothing moves when it comes. */
function LiveTimelinePlace({ look, live, native }: { look: PlayerLook; live: LiveWatch; native: boolean }) {
  const { fontScale } = useWindowDimensions();
  const bar = look.size(4);
  return (
    <View testID="player-live-timeline-place" pointerEvents="none">
      <View style={{ height: timelineTrackHeight(look), justifyContent: 'center' }}>
        <View style={{ height: bar, borderRadius: bar / 2, backgroundColor: look.track, opacity: 0.6 }} />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', height: native ? nativeTimelineLabels(look, fontScale) : undefined }}>
        <Text style={[look.text(12, 700, look.live), { fontVariant: ['tabular-nums'] }]}>
          {live.window ? `${time(live.windowEdgeAt)} · ` : ''}{msg('data.live')}
        </Text>
      </View>
    </View>
  );
}

function NativeTimeline({ look, state, view, blocked, opened, visible, reveal, informational, onTimelineFocus, timelineNextFocusUp, onTimelineNode, live, onActive, seek, noteNativeSeek, onInputActivity }: BottomProps) {
  const Surface = state.NativePlayerControls!;
  const plan = state.plan!;
  const ref = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    onTimelineNode?.(findNodeHandle(ref.current) ?? undefined);
    return () => onTimelineNode?.(undefined);
  }, [onTimelineNode]);
  const steps = state.playbackChoices ?? defaultPlaybackChoices;
  const font = look.text(12, 400, look.inkSecondary);
  const reach = scrubberReach(look.tv, look.touch);
  const trackHeight = timelineTrackHeight(look);
  const { fontScale } = useWindowDimensions();
  const labelHeight = nativeTimelineLabels(look, fontScale);
  const [preview, setPreview] = useState('');
  const pending = useRef<(() => void) | undefined>(undefined);
  const previewActive = useRef(false);
  useEffect(() => () => {
    pending.current?.();
    pending.current = undefined;
    if (previewActive.current) {
      previewActive.current = false;
      onActive(false);
    }
  }, [state.thumbnail, plan.sessionId, plan.sourceGeneration, onActive]);
  const showPreview = ({ nativeEvent: { request, session, source, seconds } }: Parameters<import('./native-controls-contract').NativePlayerControlsProps['onPreview']>[0]) => {
    if (!sameNativeControlsSource(plan, { session, source })) return;
    pending.current?.();
    pending.current = undefined;
    previewActive.current = seconds !== undefined;
    onActive(previewActive.current);
    if (seconds === undefined) { setPreview(''); return; }
    if (!state.thumbnail || live.live) return;
    const thumbnail = state.thumbnail;
    const refresh = () => {
      const frame = thumbnail.frame(seconds);
      if (frame) setPreview(JSON.stringify({ ...frame, request, session: plan.sessionId, source: plan.sourceGeneration }));
    };
    pending.current = thumbnail.subscribe(refresh);
    refresh();
  };
  const model = {
    session: plan.sessionId, source: plan.sourceGeneration, label: msg('ui.playbackPosition'),
    back: steps.seekBack, forward: steps.seekForward,
    marks: view.chapters.map(chapter => chapter.seconds).filter(seconds => seconds > 0),
    segments: plan.markers?.map(mark => [mark.startSeconds, mark.endSeconds, mark.kind === 'credits' ? look.inkQuiet : look.accent] as const) ?? [],
    live: live.live, liveLabel: msg('data.live'), liveColor: look.live,
    livePrefix: live.archive === 'startOver' ? msg('catchUp.startOver') + ' · ' : '',
    endsAt: msg('player.pause.endsAt', { time: '{time}' }) + ' ·',
    wallOffset: live.window ? live.windowStartAt / 1000 - live.window.start : 0,
    barThickness: look.size(4), focusThickness: look.size(6), halo: look.focusHalo,
    previewWidth: look.size(look.tv ? 240 : 176), popover: look.popover,
    font: font.fontFamily, fontSize: font.fontSize ?? 12, trackHeight, labelHeight, thumbRadius: look.size(7),
    strong: look.trackStrong, track: look.track, ink: look.ink, secondary: look.inkSecondary,
    accent: look.accent, page: look.page,
  };
  return <Surface ref={ref} model={model} testID={SCRUBBER_TEST_ID} style={{ height: trackHeight + labelHeight }}
    enabled={!blocked && !opened && state.routeFocused !== false && (visible || !!state.NativeControlsLayer)}
    ticking={state.routeFocused !== false && (visible || !!state.NativeControlsLayer)}
    preferred={look.tv && visible && !informational && reveal === 'timeline'}
    diagnostics={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'}
    nextUp={timelineNextFocusUp} preview={preview} onPreview={showPreview}
    onCommit={({ nativeEvent: event }) => {
      if (!sameNativeControlsSource(plan, event) || !Number.isFinite(event.seconds)) return;
      if (event.handled) noteNativeSeek?.(event.seconds, event.reason);
      else seek(event.seconds, event.reason);
      onInputActivity?.();
      onActive(false);
    }}
    onTimelineFocus={({ nativeEvent: { focused } }) => {
      if (focused) onInputActivity?.();
      onTimelineFocus?.(focused);
    }} />;
}

function ReactTimeline({ look, state, view, blocked, seek, onActive, onPreviewClearance, visible, reveal, informational, stepFrom, remoteTimeline, onTimelineFocus, timelineNextFocusUp, onTimelineNode }: BottomProps) {
  const reach = scrubberReach(look.tv, look.touch);
  return (
    <View style={reach.above ? { marginTop: -reach.above } : undefined}>
      <Scrubber
        look={look}
        view={view}
        source={seekPreviewSource(state.plan)}
        preferred={Platform.isTV && visible && !blocked && !informational && reveal === 'timeline'}
        nextFocusUp={timelineNextFocusUp}
        onScrubberNode={onTimelineNode}
        seekBack={(state.playbackChoices ?? defaultPlaybackChoices).seekBack}
        seekForward={(state.playbackChoices ?? defaultPlaybackChoices).seekForward}
        stepFrom={stepFrom}
        disabled={blocked}
        hidden={!visible}
        routeFocused={state.routeFocused}
        timelineOwner={state.timeline}
        remoteTimeline={remoteTimeline}
        onFocusChange={onTimelineFocus}
        onSeek={seek}
        onActive={onActive}
        onPreviewClearance={onPreviewClearance}
        thumbnail={state.thumbnail}
        liveScrubSeek={state.liveScrubSeek}
      />
      <TimelineTimes look={look} view={view} visible={visible} />
    </View>
  );
}

function TimelineTimes({ look, view, visible }: Pick<BottomProps, 'look' | 'view' | 'visible'>) {
  const [, tick] = useState(0);
  const [available, setAvailable] = useState(0);
  const [measured, setMeasured] = useState<{ label: string; width: number }>();
  const end = visible ? playbackEndsAt(Date.now(), view.position, view.duration, view.speed, false) : undefined;
  const hasEnd = end !== undefined;
  useEffect(() => {
    if (!hasEnd) return;
    const timer = setInterval(() => tick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [hasEnd]);

  const label = end === undefined ? '' : msg('player.pause.endsAt', { time: time(end) }) + ' ·';
  const text = { ...look.text(12, 400, look.inkSecondary), fontVariant: ['tabular-nums' as const] };
  const gap = look.size(4);
  const endsAtFits = measured?.label === label && measured.width + gap * 3 <= available;
  return (
    <View testID="player-timeline-times" style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Text testID="player-timeline-elapsed" style={text}>{view.elapsed}</Text>
      <View
        pointerEvents="none"
        onLayout={event => setAvailable(event.nativeEvent.layout.width)}
        style={{ flex: 1, minWidth: 0, alignItems: 'flex-end', justifyContent: 'center', alignSelf: 'stretch', overflow: 'hidden' }}
      >
        {label ? (
          <View
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ position: 'absolute', left: 0, top: 0, width: 10000, alignItems: 'flex-start', opacity: 0 }}
          >
            <Text key={label} numberOfLines={1} style={text}
              onLayout={event => setMeasured({ label, width: event.nativeEvent.layout.width })}>{label}</Text>
          </View>
        ) : null}
        {label && endsAtFits ? (
          <Text testID="player-timeline-ends-at" numberOfLines={1}
            style={[text, { opacity: 0.85, marginEnd: gap }]}>{label}</Text>
        ) : null}
      </View>
      <Text testID="player-timeline-remaining" style={text}>{view.remaining}</Text>
    </View>
  );
}

/**
 * A channel's rewind window (or Start over's programme so far) as the timeline: the start's clock
 * time on the left and the live edge clock on the right.
 * Positions are the window's own; the scrubber works in seconds from its start.
 */
function LiveTimeline({ look, state, view, blocked, seek, onActive, onPreviewClearance, visible, reveal, informational, stepFrom, live, remoteTimeline, onTimelineFocus }: BottomProps) {
  const window = live.window!;
  const span = Math.max(0, window.edge - window.start);
  const relative = { ...view, position: window.position - window.start, duration: span, buffered: [], chapters: [] };
  const startsAt = live.windowStartAt;
  const reach = scrubberReach(look.tv, look.touch);
  return (
    <View testID="player-live-timeline" style={reach.above ? { marginTop: -reach.above } : undefined}>
      <Scrubber
        look={look}
        view={relative}
        source={seekPreviewSource(state.plan)}
        preferred={Platform.isTV && visible && !blocked && !informational && reveal === 'timeline'}
        seekBack={(state.playbackChoices ?? defaultPlaybackChoices).seekBack}
        seekForward={(state.playbackChoices ?? defaultPlaybackChoices).seekForward}
        stepFrom={() => { const from = stepFrom(); return from === null ? null : from - window.start; }}
        disabled={blocked}
        hidden={!visible}
        routeFocused={state.routeFocused}
        timelineOwner={state.timeline}
        remoteTimeline={remoteTimeline}
        onFocusChange={onTimelineFocus}
        onSeek={(seconds, reason) => seek(window.start + seconds, reason)}
        onActive={onActive}
        onPreviewClearance={onPreviewClearance}
        live={{ start: window.start, label: seconds => time(startsAt + seconds * 1000), color: look.live, atEdge: !window.delayed && !window.startOver }}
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
    return previous.compact !== this.props.compact ? this.props.origin.current?.id ?? null : null;
  }
  componentDidUpdate(_previous: unknown, _state: unknown, id: string | null) {
    if (id && !focusPlayerButton(id) && !focusPlayerButton('player-more-button')) focusPlayerButton('player-toggle');
  }
  render() { return this.props.children; }
}

const SteadyControls = memo(Controls, sameControls);

function Controls(props: BottomProps & { phoneNext?: () => void }) {
  const {
    state,
    look,
    view,
    blocked,
    opened,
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
  // the seek steps; no speed, no chapters. A rewind window brings the steps back, and a channel that is
  // getting one keeps their place, dimmed.
  const timeline = !live.live;
  const rewind = live.live && live.rewinds;
  const rewindReady = rewind && !!live.window?.seekable;
  const [rowWidth, setRowWidth] = useState<number>();
  const startOverLabel = !timeline && !live.archive && !!live.startOver;
  const showLiveMark = !timeline || live.archive === 'catchUp';
  const multiview = useMultiview();
  const showMultiview = !timeline && !live.archive && !!live.channelId && (isTvFormFactor() || !!multiview);
  const showTicker = !timeline && !!overlay?.available;
  // Reserve each touch target and the space for labels that can change during playback.
  const tenFoot = isTvFormFactor();
  const iconCount = 5 + Number(tenFoot) + [ // Volume, subtitles, audio, quality, More and optional Info.
    timeline || rewind, timeline || rewind, // The two seek buttons.
    timeline || (live.archive === 'startOver' && !!live.window),
    timeline && !!state.nextEpisode,
    !timeline, !timeline, // Channel up and down.
    showMultiview, showTicker,
    !!state.disc?.topMenu, !!state.disc?.popupMenu, !!state.disc,
    timeline, timeline, timeline && !!state.sleep, // Speed, chapters and sleep.
    !tenFoot && !!state.picture, view.pip, view.fullscreen,
  ].filter(Boolean).length;
  const labelWidths = [...(showLiveMark ? [LIVE_LABEL_WIDTH] : []),
    ...(startOverLabel ? [START_OVER_LABEL_WIDTH] : [])];
  const { phoneRow } = look;
  const controlsWidth = look.size(phoneRow ? PLAYER_BUTTON_WIDTH : 52) + iconCount * look.size(PLAYER_BUTTON_WIDTH)
    + (props.phoneNext ? PHONE_NEXT_GAP : 0)
    + labelWidths.reduce((width, label) => width + look.size(label), 0);
  const fitRow = phoneRowFit(phoneRow, bottomBarPadding(look, props.bottomInset ?? 0));
  const available = (rowWidth ?? (look.small ? 0 : Infinity)) + fitRow.start + fitRow.end;
  const { fit, gap: legacyGap } = toolbarFit(available, controlsWidth, iconCount + labelWidths.length,
    look.tv ? 0 : volumeSliderWidth(look), look.size(8), tenFoot);
  const overflow = fit === 'overflow';
  const compact = rowWidth === undefined ? { showSteps: look.showSteps, wrap: true, volumeInMore: false, rowWidth: 0 }
    : compactChromeRow(tenFoot ? available / look.scale : available, tenFoot, compactPlayWidth(phoneRow), !!props.phoneNext);
  const button = look.size(PLAYER_BUTTON_WIDTH);
  const markOnBar = showLiveMark && !look.small;
  const canGoLive = live.behind > 0 || !!live.window?.delayed || !!live.archive || (live.paused && !!live.window?.seekable);
  const archiveStart = !timeline && live.archive === 'startOver' && !!live.window;
  const transport = tenFoot ? undefined : fitTransportControls(rowWidth === undefined ? Infinity : available,
    [look.size(phoneRow ? PLAYER_BUTTON_WIDTH : 52), button, button, ...(timeline || rewind ? [button, button] : []),
      ...(props.phoneNext ? [button + PHONE_NEXT_GAP] : [])], {
      liveMark: markOnBar ? [look.size(canGoLive ? LIVE_LABEL_WIDTH : 65)] : undefined,
      startOver: startOverLabel ? [look.size(START_OVER_LABEL_WIDTH)] : timeline || archiveStart ? [button] : undefined,
      next: timeline && state.nextEpisode && !props.phoneNext ? [button] : undefined,
      chapters: timeline ? [button] : undefined,
      fullscreen: view.fullscreen ? [button] : undefined,
      discTop: state.disc?.topMenu ? [button] : undefined,
      discPopup: state.disc?.popupMenu ? [button] : undefined,
      discStop: state.disc ? [button] : undefined,
      ticker: showTicker ? [button] : undefined,
      picture: state.picture ? [button] : undefined,
      multiview: showMultiview ? [button] : undefined,
      pip: view.pip ? [button] : undefined,
      sleep: timeline && state.sleep ? [button] : undefined,
      speed: timeline ? [button] : undefined,
      quality: [button],
      channels: !timeline ? [button, button] : undefined,
      audio: [button],
      volume: [button],
    }, volumeSliderWidth(look), look.size(8), look.touch);
  const gap = transport?.gap ?? legacyGap;
  const onBar = (name: TransportControl) => !transport?.inMore.has(name);
  const rowLayout = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    setRowWidth(layout.width);
    props.onRowLayout(layout.height);
  };
  const anchorRef = useRef<ComponentRef<typeof View>>(null);
  // Back to live leaves as it takes the picture to the edge (the LIVE mark is not a control): focus
  // goes to the play toggle, not wherever the engine finds next (the top bar's Close on Android TV).
  const toggleRef = useRef<Focusable | null>(null);
  const lastToggleNode = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const tag = toggleRef.current && look.tv ? (findNodeHandle(toggleRef.current as never) ?? undefined) : undefined;
    if (lastToggleNode.current !== tag) {
      lastToggleNode.current = tag;
      props.onToggleNode?.(tag);
    }
  });
  useLayoutEffect(() => () => {
    if (lastToggleNode.current !== undefined) {
      lastToggleNode.current = undefined;
      props.onToggleNode?.(undefined);
    }
  }, [props.onToggleNode]);
  const names: Record<Exclude<Opened, null>, string> = {
    subtitles: msg('ui.subtitles'),
    audio: msg('ui.audio'),
    quality: msg('ui.quality'),
    speed: msg('player.speed'),
    sleep: msg('player.sleep'),
    chapters: msg('ui.chapters'),
    more: msg('ui.moreNav'),
    preferences: msg('player.preferences'),
    volume: msg('ui.volume'),
  };
  const menu = props.inlineChapters ? null : opened;
  const remoteVolume = look.tv && state.NativeControlsVolume?.remoteAdjustable ? state.NativeControlsVolume : undefined;
  const contents = (name: Exclude<Opened, null>): ReactNode => {
    switch (name) {
      case 'more':
        return <>
          {overflow || transport ? <PhoneActions {...props} timeline={timeline} rewind={rewind} showSteps={compact.showSteps}
            phoneNext={props.phoneNext} backToLiveInMore={markOnBar && canGoLive && !onBar('liveMark')} volumeInMore={compact.volumeInMore} transport={transport} /> : null}
          <MenuAction look={look} icon="preferences" label={names.preferences} testID="player-preferences-button"
            preferred={props.menuFocus === 'player-preferences-button' || !overflow}
            onPress={() => toggle('preferences', 'player-preferences-button')} />
          {tenFoot && state.picture ? (
            <MenuAction look={look} icon={state.picture.fill ? 'pictureFill' : 'pictureFit'}
              label={msg(state.picture.fill ? 'player.picture.fit' : 'player.picture.fill')}
              testID="player-picture-button" onPress={() => state.picture?.set(!state.picture.fill)} />
          ) : null}
        </>;
      case 'preferences':
        return <PreferencesMenu look={look} />;
      case 'volume':
        return <View style={{ paddingHorizontal: look.size(12) }}>
          <Volume look={look} view={view} send={send} onActive={onActive} slider
            NativeSlider={remoteVolume} showMutedLevel={!!remoteVolume} hideMute={!!transport && onBar('volume')} />
        </View>;
      case 'chapters':
        return <ChapterList look={look} view={view} disabled={blocked} onSeek={seconds => seek(seconds, 'chapter')} />;
      case 'subtitles':
        return <SubtitlesMenu look={look} view={view} blocked={blocked} send={send} overlays={overlaySwitches} />;
      case 'audio':
        return <AudioMenu look={look} view={view} blocked={blocked} replacing={state.audioShapingReplacing} send={send} />;
      case 'quality':
        return qualityMenuRows({
          look, view, plan: state.plan, blocked, send, switchVersion: state.switchVersion,
          pendingVersionId: state.pendingVersionId, versionMessage: state.versionMessage,
          useAutomaticVersion: state.useAutomaticVersion,
          pendingQualityId: state.pendingQualityId,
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
    maxWidth: '100%', flexShrink: 0, flexDirection: 'row', flexWrap: tenFoot ? 'nowrap' : 'wrap', alignItems: 'center', gap,
  };
  const panel = menu ? (
    <NativeButtons.Provider value={undefined}><OutlineInside.Provider value={false}><RowFocus.Provider value={null}>
      <MenuPanel look={look} name={names[menu]} maxHeight={menuHeight} wide={menu === 'quality' && (state.plan?.versions?.length ?? 0) > 1} anchorRef={anchorRef}
        dialogKey={props.dialogKey} onDialogEvent={props.onDialogEvent} onClose={closeMenu} onBack={props.popMenu} child={!!props.menuFrom}
        focus={props.menuFocus} more={menu === 'more'}
        onPanelLayout={props.onMenuLayout}>
        {contents(menu)}
      </MenuPanel>
    </RowFocus.Provider></OutlineInside.Provider></NativeButtons.Provider>
  ) : null;
  // Each TV button is a native focus destination. The play toggle claims focus once on reveal.
  const play = (
    <ChromeButton
      key={!state.NativeControlsButton && Platform.isTV && visible && !blocked ? 'focus-ready' : 'inactive'}
      look={look}
      primary
      preferred={Platform.isTV && visible && !blocked && !props.informational && (reveal === 'toggle' || (!timeline && !rewindReady))}
      icon={view.running ? 'pause' : 'play'}
      label={view.ended ? msg('ui.finished') : view.running ? msg('ui.pause') : msg('ui.play')}
      disabled={blocked}
      size={phoneRow ? PLAYER_BUTTON_WIDTH : overflow ? PHONE_PLAY_WIDTH : 52}
      face={phoneRow ? PHONE_PLAY_FACE : undefined}
      testID="player-toggle"
      nativeToggle={state.plan && !state.plan.live && !state.disc && state.nativePlayIntent
        ? { session: state.plan.sessionId, source: state.plan.sourceGeneration } : undefined}
      onNativeToggle={state.nativePlayIntent}
      buttonRef={toggleRef}
      onPress={() => { if (view.running) live.leftLive(); send({ type: view.running ? 'pause' : 'play' }); }}
    />
  );
  const { seekBack, seekForward } = state.playbackChoices ?? defaultPlaybackChoices;
  const steps = (
    <>
      <ChromeButton
        look={look}
        icon="skipBack" stepSeconds={seekBack}
        label={msg('ui.backSeconds', { seconds: seekBack })}
        disabled={blocked || (rewind && !rewindReady)}
        testID="player-back-10"
        onPress={() => seekBy(-seekBack)}
      />
      <ChromeButton
        look={look}
        icon="skipForward" stepSeconds={seekForward}
        label={msg('ui.forwardSeconds', { seconds: seekForward })}
        disabled={blocked || (rewind ? !rewindReady || !live.window?.delayed && !live.window?.startOver : view.duration <= 0)}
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
  const volume = (transport?.showSlider ?? (fit === 'full' || look.tv)) && !remoteVolume
    ? <Volume look={look} view={view} send={send} onActive={onActive} slider={!look.tv} NativeSlider={state.NativeControlsVolume} />
    : <ChromeButton look={look} icon={view.muted || view.volume <= 0 ? 'speakerMute' : 'speaker'}
        compact label={transport ? msg(view.muted ? 'ui.unmute' : 'ui.mute') : names.volume} selected={transport ? view.muted : opened === 'volume'}
        testID={transport ? 'player-mute' : 'player-volume-button'}
        onPress={() => transport ? send({ type: 'mute', muted: !view.muted }) : toggle('volume')} />;
  const channels = <LiveZap look={look} watch={live} disabled={!live.canZap} />;
  const more = <ChromeButton look={look} icon="more" compact label={names.more} selected={opened === 'more' || !!props.menuFrom}
    testID="player-more-button" onPress={() => toggle('more')} />;
  const infoButton = tenFoot ? <InfoButton look={look} open={props.openInfo} nextFocusForward={props.nextTab} /> : null;
  const next = timeline ? state.nextEpisode : null;
  const nextButton = next ? <ChromeButton look={look} icon="next" label={nextButtonLabel(next)}
    preferred={Platform.isTV && visible && !props.informational && view.ended} disabled={!!props.phoneNext && blocked}
    testID="player-next-episode" onPress={props.phoneNext ?? next.play} /> : null;
  const pip = view.pip ? <ChromeButton look={look} icon="pip" compact
    label={msg('ui.pictureInPicture')} testID="player-pip-button" disabled={!view.pipReady}
    onPress={() => send({ type: 'pip' })} /> : null;
  const row = overflow && !transport ? (
    <View ref={anchorRef} collapsable={false} onLayout={rowLayout} style={{ gap, marginBottom: -fitRow.sink }}>
      {showLiveMark && !look.small ? <LiveMark look={look} watch={live} onLeave={() => focusLater(toggleRef)} /> : null}
      <View testID="player-phone-controls"
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: !tenFoot && compact.wrap ? 'wrap' : 'nowrap', gap,
          marginStart: -fitRow.start, marginEnd: -fitRow.end }}>
        <View style={cluster}>
          {play}
          {compact.showSteps ? (timeline || rewind ? steps : channels) : null}
          {props.phoneNext && nextButton ? <View style={{ marginStart: PHONE_NEXT_GAP }}>{nextButton}</View> : null}
        </View>
        <View style={cluster}>
          {compact.volumeInMore ? null : volume}
          {captions}
          {more}
          {infoButton}
        </View>
      </View>
      {panel}
    </View>
  ) : (
    <View ref={anchorRef} testID={phoneRow ? "player-phone-controls" : undefined} collapsable={false} onLayout={rowLayout} style={{ flexDirection: 'row', flexWrap: tenFoot || transport && !transport.wrap ? 'nowrap' : 'wrap', alignItems: 'center', gap, marginBottom: -fitRow.sink }}>
      {/* As in the overflow row, the end faces meet the timeline's ends; the measured row keeps its width. */}
      <View style={[cluster, { marginStart: -fitRow.start }]}>
        {play}
        {timeline || rewind ? steps : null}
        {timeline && onBar('startOver') ? <ChromeButton look={look} icon="restart" label={msg('ui.startOver')}
          disabled={blocked} testID="player-start-over" onPress={() => seek(0, 'start-over')} /> : null}
        {/* An episode's next one, at any time, and after it ends (where it takes TV focus). */}
        {onBar('next') ? props.phoneNext && nextButton ? <View style={{ marginStart: PHONE_NEXT_GAP }}>{nextButton}</View> : nextButton : null}
        {/* On a channel: the programme on air from its start (its start is in the archive); in Start over, back to its beginning. */}
        {archiveStart && onBar('startOver') ? <ChromeButton look={look} icon="restart" label={msg('ui.startOver')}
          disabled={blocked} testID="player-start-over" onPress={() => seek(live.window!.start, 'start-over')} /> : null}
        {startOverLabel && live.startOver && onBar('startOver') ? <ChromeButton look={look} icon="restart" text={msg('catchUp.startOver')} label={msg('catchUp.startOver')}
          disabled={blocked} testID="player-start-over" onPress={live.startOver} /> : null}
        {!timeline && onBar('channels') ? channels : null}
        {showMultiview && onBar('multiview') ? <LiveMultiview look={look} watch={live} muted={view.muted} /> : null}
        {onBar('volume') ? volume : null}
        {markOnBar && onBar('liveMark') ? <LiveMark look={look} watch={live} onLeave={() => focusLater(toggleRef)} /> : null}
      </View>
      <View style={[cluster, { marginLeft: 'auto', marginEnd: -fitRow.end, justifyContent: 'flex-end' }]}>
        {showTicker && overlay && onBar('ticker') ? (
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
        {state.disc?.topMenu && onBar('discTop') ? <ChromeButton look={look} icon="chapters" compact label={msg('ui.discTopMenu')}
          testID="player-disc-top-menu" onPress={state.disc.topMenu} /> : null}
        {state.disc?.popupMenu && onBar('discPopup') ? <ChromeButton look={look} icon="more" compact label={msg('ui.discPopupMenu')}
          testID="player-disc-popup-menu" onPress={state.disc.popupMenu} /> : null}
        {state.disc && onBar('discStop') ? <ChromeButton look={look} icon="stop" compact label={msg('ui.discStop')}
          testID="player-disc-stop" onPress={state.disc.stop} /> : null}
        {captions}
        {onBar('audio') ? <ChromeButton
          look={look}
          icon="audio"
          compact
          label={names.audio}
          selected={opened === 'audio'}
          testID="player-audio-button"
          onPress={() => toggle('audio')}
        /> : null}
        {onBar('quality') ? <ChromeButton
          look={look}
          icon="quality"
          compact
          label={names.quality}
          selected={opened === 'quality'}
          testID="player-quality-button"
          onPress={() => toggle('quality')}
        /> : null}
        {timeline ? (
          <>
            {onBar('speed') ? <ChromeButton
              look={look}
              icon="speed"
              compact
              label={names.speed}
              selected={opened === 'speed'}
              testID="player-speed-button"
              onPress={() => toggle('speed')}
            /> : null}
            {onBar('chapters') ? <ChromeButton
              look={look}
              icon="chapters"
              compact
              label={msg('ui.chapters')}
              selected={opened === 'chapters'}
              disabled={!view.chapters.length}
              testID="player-chapters-button"
              onPress={() => toggle('chapters')}
            /> : null}
            {state.sleep && onBar('sleep') ? (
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
        {!tenFoot && state.picture && onBar('picture') ? (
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
        {onBar('pip') ? pip : null}
        {view.fullscreen && onBar('fullscreen') ? (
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
        {more}
        {infoButton}
      </View>
      {panel}
    </View>
  );
  return <OutlineInside.Provider value={phoneRow}><RowLayout compact={!transport && overflow} origin={props.rowOrigin}>{row}</RowLayout></OutlineInside.Provider>;
}

function PhoneActions({ menuFocus, look, state, view, blocked, live, overlay, seek, seekBy, send, toggle, closeMenu, timeline, rewind, toggleFullscreen, showSteps, phoneNext, backToLiveInMore, volumeInMore, transport }: BottomProps & {
  timeline: boolean;
  rewind: boolean;
  showSteps: boolean;
  phoneNext?: () => void;
  backToLiveInMore: boolean;
  volumeInMore: boolean;
  transport?: ReturnType<typeof fitTransportControls>;
}) {
  const multiview = useMultiview();
  const { seekBack, seekForward } = state.playbackChoices ?? defaultPlaybackChoices;
  const action = (icon: PlayerIconName, label: string, testID: string, onPress: () => void, disabled = false, stepSeconds?: number) => (
    <MenuAction look={look} icon={icon} label={label} testID={testID} disabled={disabled} stepSeconds={stepSeconds}
      onPress={() => { closeMenu(); onPress(); }} />
  );
  const submenu = (icon: PlayerIconName, label: string, id: Exclude<Opened, null>, testID: string, disabled = false) => (
    <MenuAction look={look} icon={icon} label={label} testID={testID} disabled={disabled}
      preferred={menuFocus === testID} onPress={() => toggle(id, testID)} />
  );
  const audio = submenu('audio', msg('ui.audio'), 'audio', 'player-audio-button');
  const tenFoot = isTvFormFactor();
  const yielded = (name: TransportControl, legacy = true) => transport?.inMore.has(name) ?? legacy;
  const atStart = live.archive === 'startOver' && live.window?.start;
  const rewindReady = !!live.window?.seekable;
  return (
    <>
      {!tenFoot && yielded('audio') ? audio : null}
      {yielded('volume', volumeInMore) ? submenu(view.muted ? 'speakerMute' : 'speaker', msg('ui.volume'), 'volume', 'player-volume-button') : null}
      {!transport && !showSteps && (timeline || rewind) ? <>
        {action('skipBack', msg('ui.backSeconds', { seconds: seekBack }), 'player-back-10', () => seekBy(-seekBack), blocked || (rewind && !rewindReady), seekBack)}
        {action('skipForward', msg('ui.forwardSeconds', { seconds: seekForward }), 'player-forward-10', () => seekBy(seekForward),
          blocked || (rewind ? !rewindReady || !live.window?.delayed && !live.window?.startOver : view.duration <= 0), seekForward)}
      </> : null}
      {!timeline && yielded('channels', rewind || !showSteps) ? <>
        {action('channelUp', msg('live.channelUp'), 'player-channel-up', () => live.zap(-1), !live.canZap)}
        {action('channelDown', msg('live.channelDown'), 'player-channel-down', () => live.zap(1), !live.canZap)}
      </> : null}
      {(timeline || typeof atStart === 'number') && yielded('startOver') ? action('restart', msg('ui.startOver'), 'player-start-over',
        () => seek(typeof atStart === 'number' ? atStart : 0, 'start-over'), blocked) : null}
      {!timeline && !live.archive && live.startOver && yielded('startOver') ? action('restart', msg('catchUp.startOver'), 'player-start-over', live.startOver, blocked) : null}
      {timeline && state.nextEpisode && yielded('next', !phoneNext) ? action('next', nextButtonLabel(state.nextEpisode),
        'player-next-episode', phoneNext ?? state.nextEpisode.play) : null}
      {(transport ? backToLiveInMore : !(live.window?.delayed && live.window.seekable)) && (live.live || live.archive === 'catchUp') && (live.behind > 0 || (transport && live.window?.delayed) || live.archive || (live.paused && !!live.window?.seekable))
        ? action('live', msg('catchUp.backToLive'), 'player-go-live', live.backToLive) : null}
      {!timeline && !live.archive && multiview && live.channelId && yielded('multiview') ? action('tiles', msg('multiview.add'),
        'player-multiview', () => multiview.open(live.channelId, { replace: true, muted: view.muted })) : null}
      {!timeline && overlay?.available && yielded('ticker') ? action(overlay.ticker ? 'tickerOn' : 'ticker',
        msg(overlay.ticker ? 'player.hideOverlay' : 'player.showOverlay', { name: overlay.label }), 'player-ticker-button', overlay.toggleTicker) : null}
      {state.disc?.topMenu && yielded('discTop') ? action('chapters', msg('ui.discTopMenu'), 'player-disc-top-menu', state.disc.topMenu) : null}
      {state.disc?.popupMenu && yielded('discPopup') ? action('more', msg('ui.discPopupMenu'), 'player-disc-popup-menu', state.disc.popupMenu) : null}
      {state.disc && yielded('discStop') ? action('stop', msg('ui.discStop'), 'player-disc-stop', state.disc.stop) : null}
      {tenFoot ? audio : null}
      {yielded('quality') ? submenu('quality', msg('ui.quality'), 'quality', 'player-quality-button') : null}
      {timeline ? <>
        {yielded('speed') ? submenu('speed', msg('player.speed'), 'speed', 'player-speed-button') : null}
        {yielded('chapters') ? submenu('chapters', msg('ui.chapters'), 'chapters', 'player-chapters-button', !view.chapters.length) : null}
        {state.sleep && yielded('sleep') ? submenu('moon', msg('player.sleep'), 'sleep', 'player-sleep-button') : null}
      </> : null}
      {!tenFoot && state.picture && yielded('picture') ? action(state.picture.fill ? 'pictureFill' : 'pictureFit',
        msg(state.picture.fill ? 'player.picture.fit' : 'player.picture.fill'), 'player-picture-button',
        () => state.picture?.set(!state.picture.fill)) : null}
      {view.pip && yielded('pip') ? action('pip', msg('ui.pictureInPicture'), 'player-pip-button', () => send({ type: 'pip' }), !view.pipReady) : null}
      {view.fullscreen && yielded('fullscreen') ? action('fullscreen', msg(view.fullscreenActive ? 'ui.exitFullscreen' : 'ui.fullscreen'), 'player-fullscreen-button', toggleFullscreen) : null}
    </>
  );
}
