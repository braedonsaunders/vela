import { guideTapLabel, type PhoneGuideActivation } from './phone-activation';
// One channel's row on the timeline: the programmes near the visible time, or, for a channel
// without listings, one wide "No listings · Watch live" button that stays in view.
import { guideClockProgramme } from '@vela/core';
import { useGuideClockEpoch, useGuideMinute } from './clock';
import { rowContentKey } from './content';
import { programmeGap, gapId, guideRowGaps, guideRowProgrammes, type GuideGap, type GuidePaintWindow } from './geometry';
import { ProgrammeSlots } from './navigation';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useLiveContext } from './live';
import { rowDrawing } from './drawing';
import { useRowRecordingMarks } from './recording';
import { useGuideReminderMarks } from './reminder-button';
import { Platform, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { msg, type GuideChannel, type GuideProgramme } from '@vela/core';
import { ProgrammeCell } from './cell';
import { guideRender } from './diagnostics';
import { useGuideRowFocus, type GuideRowFocus } from './row-focus';
import type { GuideLook } from './look';
import { Line, Press } from './parts';

interface RowProps {
  look: GuideLook;
  activation?: PhoneGuideActivation;
  lightweight: boolean;
  channel: GuideChannel;
  scale: number;
  row: number;
  small: boolean;
  landscapeScale?: number;
  width: number;
  /** Minutes to draw programmes over. */
  window: GuidePaintWindow & { left: number };
  visibleWidth: number;
  visibleHeight: number;
  rowTop: number;
  scrollY: SharedValue<number>;
  nowMinute: number;
  focus?: GuideRowFocus;
  selectedProgramme: string;
  selectedChannel: boolean;
  selectedMinute: number;
  focusTarget?: string;
  scrollX: SharedValue<number>;
  onFocus(channel: GuideChannel, programme: GuideProgramme | null): void;
  onPress(channel: GuideChannel, programme: GuideProgramme): void;
  onKey(channel: GuideChannel, programme: GuideProgramme | null, key: string, prevent: () => void): void;
  onWatch(channelId: string): void;
}

export const TimelineRow = memo(function TimelineRow(props: RowProps) {
  guideRender('row');
  const { look, channel, scale, row, width, window } = props;
  const Drawing = useLiveContext()?.GuideRow;
  const observesClock = Boolean(Drawing) && !props.lightweight;
  const epoch = useGuideClockEpoch(observesClock);
  const nowMinute = useGuideMinute(props.nowMinute, observesClock);
  // The programme components subscribe to their own outline. The row only
  // needs selection when it paints a gap or supplies a single drawing surface.
  const focused = useGuideRowFocus(props.focus, channel.id, !Drawing);
  const selectedProgramme = focused?.programme ?? props.selectedProgramme;
  const selectedChannel = Boolean(focused) || props.selectedChannel;
  const selectedMinute = focused?.minute ?? props.selectedMinute;
  const slots = useRef(new ProgrammeSlots()).current;
  // A listing response can replace the window while a key still owns its
  // destination. Keep the actual focus target mounted until focus moves.
  const [focusedProgramme, setFocusedProgramme] = useState<GuideProgramme>();
  const onProgrammeFocus = useCallback((channel: GuideChannel, programme: GuideProgramme) => {
    setFocusedProgramme(programme);
    props.onFocus(channel, programme);
  }, [props.onFocus]);
  const onProgrammeBlur = useCallback(() => setFocusedProgramme(undefined), []);
  const near = useMemo(() => guideRowProgrammes(channel.programmes, window, props.selectedProgramme, props.focusTarget, focusedProgramme),
    [channel, props.selectedProgramme, props.focusTarget, focusedProgramme, window]);
  const marks = useRowRecordingMarks(near, !props.lightweight);
  const reminders = useGuideReminderMarks();
  const drawing = useMemo(() => {
    if (!Drawing) return;
    guideRender('drawing');
    return rowDrawing(channel, near.map(programme => guideClockProgramme(programme, epoch)), scale, row, window, nowMinute, look, props.small, marks, false, false, true, reminders);
  }, [Drawing, channel, scale, row, window, look, props.small, near, epoch, nowMinute, marks, reminders]);
  const gap = selectedChannel && !selectedProgramme && channel.listingsLoaded && channel.listed && !channel.listingsUnavailable
    ? programmeGap(channel, selectedMinute, width / scale) : undefined;
  const [focusedGap, setFocusedGap] = useState<GuideGap>();
  // A listings or viewport update can replace the selected gap before the
  // destination's ref is attached. Keep the focused node until focus moves.
  const gaps = guideRowGaps(gap, focusedGap);
  const keys = Platform.isTV ? slots.keys(near.map(p => p.id)) : [];
  // Drawing owns a single host view for the row. Its programme focus event
  // updates selection without moving host focus onto an individual cell.
  return (
    <View style={{ width, height: row, borderBottomWidth: 1, borderBottomColor: look.hairline }}>
      {!channel.listingsLoaded && !channel.listingsUnavailable ? <View pointerEvents="none" style={{ position: 'absolute', left: Math.max(0, window.from) * scale, width: Math.max(0, window.to - Math.max(0, window.from)) * scale, top: 5, height: row - 11, backgroundColor: look.cell, opacity: 0.5 }} /> : null}
      {(channel.listingsUnavailable && !near.length) || channel.listingsLoaded && !channel.listed ? <WatchChannelCell {...props} selectedChannel={selectedChannel} /> : null}
      {gaps.map(gap => <GapCell key={gap.at} {...props} gap={gap} retainFocus={setFocusedGap} />)}
      {Drawing && drawing ? <Drawing drawing={drawing} selected={selectedProgramme}
        style={{ position: 'absolute', left: drawing.originX, top: 0, width: drawing.width, height: row }}
        onFocusProgramme={event => { const p = near.find(p => p.id === event.nativeEvent.id); if (p) props.onFocus(channel, p); }}
        onPressProgramme={event => { const p = near.find(p => p.id === event.nativeEvent.id); if (p) props.onPress(channel, p); }}
      /> : near.map((p, index) => (
        <ProgrammeCell
          key={Platform.isTV ? keys[index] : p.id}
          look={look}
          lightweight={props.lightweight}
          programme={p}
          activation={props.activation}
          recordingMark={marks?.get(p.id)}
          reminder={reminders.has(p.id)}
          channel={channel}
          scale={scale}
          row={row}
          small={props.small}
          landscapeScale={props.landscapeScale}
          nowMinute={props.nowMinute}
          visibleFrom={window.left}
          visibleWidth={props.visibleWidth}
          visibleHeight={props.visibleHeight}
          rowTop={props.rowTop}
          scrollY={props.scrollY}
          focus={props.focus}
          selected={p.id === selectedProgramme}
          scrollX={props.scrollX}
          onFocus={onProgrammeFocus}
          onBlur={onProgrammeBlur}
          onPress={props.onPress}
          onKey={props.onKey}
        />
      ))}
    </View>
  );
}, (a, b) => a.look === b.look && a.lightweight === b.lightweight && a.scale === b.scale && a.row === b.row && a.small === b.small && a.width === b.width
  && a.landscapeScale === b.landscapeScale && a.visibleHeight === b.visibleHeight && a.rowTop === b.rowTop && a.scrollY === b.scrollY && a.visibleWidth === b.visibleWidth && a.window.from === b.window.from && a.window.to === b.window.to && a.window.previous === b.window.previous
  && a.focus === b.focus && a.selectedMinute === b.selectedMinute && a.selectedChannel === b.selectedChannel && a.selectedProgramme === b.selectedProgramme && a.scrollX === b.scrollX
  && a.activation === b.activation && a.focusTarget === b.focusTarget
  && a.onFocus === b.onFocus && a.onPress === b.onPress && a.onKey === b.onKey && a.onWatch === b.onWatch
  && rowContentKey(a.channel) === rowContentKey(b.channel));

function WatchChannelCell({ look, channel, activation, row, visibleWidth, scrollX, onWatch, onFocus, onKey, selectedChannel }: RowProps) {
  const follow = useAnimatedStyle(() => ({ transform: [{ translateX: scrollX.value }] }));
  return (
    <Animated.View
      style={[
        { position: 'absolute', left: 6, top: 6, height: row - 13, width: Math.max(120, visibleWidth - 12) },
        follow,
      ]}
    >
      <Press
        focusable={!Platform.isTV}
        nativeID={`guide-empty-${channel.id}`}
        onKey={(key, prevent) => onKey(channel, null, key, prevent)}
        label={guideTapLabel(activation, channel.id, channel.name)}
        onPress={() => onWatch(channel.id)}
        onFocus={() => onFocus(channel, null)}
        style={({ hovered, focused }) => ({
          flex: 1,
          flexDirection: 'row',
          gap: 10,
          alignItems: 'center',
          paddingLeft: 16,
          borderRadius: look.radiusCell,
          borderWidth: 1,
          borderStyle: 'dashed',
          borderColor: focused || Platform.isTV && selectedChannel ? look.accent : look.edge,
          backgroundColor: hovered ? look.cell : 'transparent',
          boxShadow: focused || Platform.isTV && selectedChannel ? `inset 0px 0px 0px 2px ${look.accent}` : undefined,
        })}
      >
        {!channel.listingsUnavailable && <>
          <Line look={look} size={13} color={look.inkQuiet}>{msg('live.noListings')}</Line>
          <Line look={look} size={13} color={look.inkQuiet}>·</Line>
        </>}
        <Line look={look} size={13} weight={600} color={look.inkSecondary}>
          {msg('live.watch')}
        </Line>
      </Press>
    </Animated.View>
  );
}

/** A focused, known-empty interval stays at the same time when moving between channels. */
function GapCell({ look, channel, activation, scale, row, gap, scrollX, onFocus, onKey, onWatch, retainFocus }: RowProps & {
  gap: GuideGap;
  retainFocus(gap?: GuideGap): void;
}) {
  const left = gap.at * scale;
  const width = Math.max(2, gap.span * scale - 4);
  const label = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(0, Math.min(scrollX.value - left, width - 160)) }] }));
  return <Press nativeID={gapId(channel.id, gap.at)} focusable={!Platform.isTV}
    label={`${msg('live.noListings')}. ${msg('ui.watchChannel', { channel: channel.name })}`}
    onFocus={() => { retainFocus(gap); onFocus(channel, null); }}
    onBlur={() => retainFocus()}
    onKey={(key, prevent) => onKey(channel, null, key, prevent)} onPress={() => onWatch(channel.id)}
    style={({ focused }) => ({ position: 'absolute', left: left + 2, top: 5, width, height: row - 11, overflow: 'hidden',
      borderWidth: 1, borderStyle: 'dashed', borderColor: focused || Platform.isTV ? look.accent : look.edge, borderRadius: look.radiusCell, backgroundColor: look.cell })}>
    <Animated.View style={[{ flex: 1, justifyContent: 'center', paddingLeft: 16 }, label]}>
      <Line look={look} size={13} color={look.inkSecondary}>{msg('live.noListings')}</Line>
    </Animated.View>
  </Press>;
}
