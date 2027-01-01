import { GUIDE_COMPACT_CELL_WIDTH, guideCellInset, guideCellTitleFits } from './geometry';
import { LANDSCAPE_GUIDE_COPY, landscapeGuideCopy } from './phone-layout';
import { GUIDE_REMINDER_SIZE, reminderAccessibility } from './reminder-marks';
// One programme block on the timeline. Its label stays readable beside the rail when the
// programme began before the panel's left edge; an airing block fills as it runs.
import { guideTapAction, type PhoneGuideActivation } from './phone-activation';
import { useGuideCellClock } from './clock';
import { guideRender } from './diagnostics';
import { memo, type ComponentProps } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { msg, type GuideChannel, type GuideProgramme } from '@vela/core';
import { cellId, labelFollows, programmeBox, programmeFocusFrame } from './geometry';
import type { GuideLook } from './look';
import { Glyph, Line, Press } from './parts';
import { useGuideProgrammeFocus, type GuideRowFocus } from './row-focus';
import { RecordDot } from './recording';
import { recordingMarkLabel, type RecordingMark } from '@vela/core';

export interface CellProps {
  look: GuideLook;
  activation?: PhoneGuideActivation;
  lightweight: boolean;
  programme: GuideProgramme;
  recordingMark?: RecordingMark;
  reminder?: boolean;
  channel: GuideChannel;
  scale: number;
  row: number;
  small: boolean;
  landscapeScale?: number;
  nowMinute: number;
  visibleFrom: number;
  visibleWidth: number;
  visibleHeight: number;
  rowTop: number;
  scrollY: SharedValue<number>;
  selected: boolean;
  focus?: GuideRowFocus;
  /** The timeline's horizontal scroll, for the label that keeps clear of the panel's edge. */
  scrollX: SharedValue<number>;
  onFocus(channel: GuideChannel, programme: GuideProgramme): void;
  onBlur?(): void;
  onPress(channel: GuideChannel, programme: GuideProgramme): void;
  onKey(channel: GuideChannel, programme: GuideProgramme, key: string, prevent: () => void): void;
}

const passive = { hovered: false, focused: false, pressed: false };
/** TV focus is owned by the grid anchor. Passive cells avoid a focus registry and state per slot. */
function PassiveProgramme(props: ComponentProps<typeof Press>) {
  if (props.programmeFrame) return <ClippedProgramme {...props} />;
  return <View nativeID={props.nativeID} testID={props.testID} pointerEvents="none" accessible={false} focusable={false} style={props.style(passive)}>
    {typeof props.children === 'function' ? props.children(passive) : props.children}
  </View>;
}
/** Viewport clipping depends on geometry alone. Focus leaves the programme's native view mounted. */
function ClippedProgramme(props: ComponentProps<typeof Press>) {
  const frame = props.programmeFrame!;
  const clip = useAnimatedStyle(() => {
    const box = programmeFocusFrame(frame.left, frame.width, frame.scrollX.value, frame.viewportWidth, 1);
    const vertical = programmeFocusFrame(frame.top, frame.height, frame.scrollY.value - frame.rowTop, frame.viewportHeight, 1, 3);
    return { left: box.left, width: box.width, top: vertical.left, height: vertical.width,
      transform: [{ translateX: box.translateX }, { translateY: vertical.translateX }] };
  });
  return <Animated.View nativeID={props.nativeID} testID={props.testID} pointerEvents="none" accessible={false} focusable={false} style={[props.style(passive), clip]}>
    {typeof props.children === 'function' ? props.children(passive) : props.children}
  </Animated.View>;
}
const CellSurface = Platform.isTV ? PassiveProgramme : Press;

function nearViewportEdge(props: CellProps): boolean {
  const p = props.programme;
  return labelFollows(p.at, p.span, props.visibleFrom)
    || p.at + p.span > props.visibleFrom + props.visibleWidth / props.scale - 30;
}

function labelRoom({ programme, scale, visibleFrom, visibleWidth, small, landscapeScale }: CellProps) {
  const left = (programme.at - visibleFrom) * scale + 2;
  const width = Math.max(2, programme.span * scale - 4);
  const shown = Math.min(visibleWidth, left + width) - Math.max(0, left);
  const fontSize = (small || landscapeScale !== undefined ? 13 : 14) * (Platform.isTV ? 1.3 : 1);
  if (!guideCellTitleFits(shown, fontSize)) return 'empty';
  if (shown < GUIDE_COMPACT_CELL_WIDTH) return 'title';
  if (shown < 110) return 'marks';
  return 'detail';
}

function metaLine(p: GuideProgramme): string {
  const when = p.airing ? p.remainingLabel : msg('ui.startEnd', { start: p.startLabel, end: p.endLabel });
  return [when, p.episode].filter(Boolean).join(' · ');
}

export const ProgrammeCell = memo(function ProgrammeCell(props: CellProps) {
  guideRender('cell');
  const { look, lightweight, channel, scale, row, small, scrollX, landscapeScale } = props;
  const { programme: p, minute: nowMinute } = useGuideCellClock(props.programme, props.nowMinute);
  const logicallyFocused = useGuideProgrammeFocus(props.focus, channel.id, p);
  // Scheduled or recording: a red dot before the title (features.liveRecording).
  const mark = p.ended ? undefined : props.recordingMark;
  const reminder = !p.ended && props.reminder === true;
  const selected = props.selected || logicallyFocused;
  const left = p.at * scale;
  const width = p.span * scale;
  const { top, height } = programmeBox(row);
  const elapsed = p.airing ? Math.max(0, Math.min(width, (nowMinute - p.at) * scale)) : 0;
  const room = labelRoom(props);
  const labelled = room !== 'empty';
  const showMarks = room === 'marks' || room === 'detail';
  const compactCopy = landscapeScale !== undefined;
  const showDetails = room === 'detail' && (landscapeScale === undefined ||
    landscapeGuideCopy(height, landscapeScale).fits);
  // A past programme the archive still holds looks playable: it keeps its colour and gains a replay mark.
  const replay = p.replay === 'catchUp';
  const id = cellId(p.id, channel.id);
  const tapAction = p.airing && props.activation ? guideTapAction(props.activation, channel.id) : '';
  const label = CellSurface === PassiveProgramme ? '' : msg(tapAction ? 'live.airingProgrammeTap' : 'ui.programmeStartToEndChannelProgrammeDetails', {
    programme: p.name,
    start: p.startLabel,
    end: p.endLabel,
    channel: channel.name,
    action: tapAction,
  }) + (replay ? `, ${msg('catchUp.replayable')}` : '') + (mark ? `, ${recordingMarkLabel(mark)}` : '') + reminderAccessibility(reminder);
  return (
    <CellSurface
      lift
      programmeFrame={!Platform.isTV || nearViewportEdge(props) ? { left: left + 2, width: Math.max(2, width - 4), viewportWidth: props.visibleWidth, scrollX, top, height, rowTop: props.rowTop, viewportHeight: props.visibleHeight, scrollY: props.scrollY } : undefined}
      focusable={!Platform.isTV}
      nativeID={id}
      testID={id}
      onBlur={props.onBlur}
      label={label}
      selected={selected}
      onPress={() => props.onPress(channel, p)}
      onFocus={() => props.onFocus(channel, p)}
      onKey={(key, prevent) => props.onKey(channel, p, key, prevent)}
      style={({ hovered, focused }) => ({
        position: 'absolute',
        left: left + 2,
        top,
        width: Math.max(2, width - 4),
        height,
        flexDirection: 'row',
        alignItems: 'stretch',
        overflow: 'hidden',
        borderRadius: look.radiusCell,
        backgroundColor: focused || Platform.isTV && selected ? look.cellHover : p.airing ? look.live : hovered ? look.cellHover : look.cell,
        zIndex: focused || Platform.isTV && selected ? 3 : 0,
        boxShadow: Platform.isTV ? undefined : focused
          ? `0px 0px 2px ${look.shadow}`
          : selected
            ? `inset 0px 0px 0px 2px ${look.accent}`
            : undefined,
      })}
    >
      {({ focused }) => <>
      {!lightweight && elapsed > 0 ? <ProgrammeFill elapsed={elapsed} left={left + 2} scrollX={scrollX} look={look} /> : null}
      {!lightweight && p.tone >= 0 && width > 24 ? (
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 10,
            bottom: 10,
            width: 3,
            borderRadius: 2,
            backgroundColor: look.tone(p.tone),
            opacity: p.ended && !replay ? 0.5 : 0.9,
          }}
        />
      ) : null}
      {labelled ? <ProgrammeLabel look={look} small={small || compactCopy} compactCopy={compactCopy} title={p.name} reminder={showMarks && reminder} airing={p.airing}
        replayId={showMarks && replay ? p.id : undefined} mark={showMarks ? mark : undefined} inset={guideCellInset(showMarks ? GUIDE_COMPACT_CELL_WIDTH : 0)}
        lightweight={lightweight} hasDetails={showDetails} details={!lightweight && showDetails ? metaLine(p) : undefined} /> : null}
      {/* Over the content: a border of its own would take 4 px from the text in a low row. */}
      {focused || Platform.isTV && selected ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        borderWidth: 2, borderRadius: look.radiusCell, borderColor: look.accent,
      }]} /> : null}
      </>}
    </CellSurface>
  );
}, (a, b) => a.look === b.look && a.lightweight === b.lightweight && a.channel.id === b.channel.id && a.channel.name === b.channel.name
  && a.activation === b.activation && a.recordingMark === b.recordingMark && a.reminder === b.reminder
  && a.landscapeScale === b.landscapeScale && a.visibleHeight === b.visibleHeight && a.rowTop === b.rowTop && a.scrollY === b.scrollY && a.visibleWidth === b.visibleWidth && a.scale === b.scale && a.row === b.row && a.small === b.small && a.selected === b.selected && a.focus === b.focus && a.scrollX === b.scrollX
  && a.onFocus === b.onFocus && a.onBlur === b.onBlur && a.onPress === b.onPress && a.onKey === b.onKey
  && a.programme.id === b.programme.id && a.programme.name === b.programme.name
  && a.programme.at === b.programme.at && a.programme.span === b.programme.span
  && labelRoom(a) === labelRoom(b)
  && (!Platform.isTV || nearViewportEdge(a) === nearViewportEdge(b))
  && a.programme.episode === b.programme.episode && a.programme.tone === b.programme.tone
  && a.programme.replay === b.programme.replay && a.programme.ended === b.programme.ended
  && a.nowMinute === b.nowMinute && a.programme.airing === b.programme.airing);

/** Selection changes reuse the same text and replay glyph, including the Text layout. */
const ProgrammeLabel = memo(function ProgrammeLabel({ look, small, compactCopy, title, airing, replayId, mark = '', reminder, details, lightweight, hasDetails, inset }: {
  look: GuideLook;
  small: boolean;
  compactCopy: boolean;
  title: string;
  airing: boolean;
  lightweight: boolean;
  hasDetails: boolean;
  replayId?: string;
  reminder?: boolean;
  mark?: RecordingMark;
  details?: string;
  inset: number;
}) {
  return <View style={{ flex: 1, justifyContent: 'center', gap: compactCopy ? LANDSCAPE_GUIDE_COPY.gap : small ? 3 : 4, paddingHorizontal: inset, minWidth: 0 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 }}>
      {replayId === undefined ? null : <View style={{ width: small ? 11 : 12 }} testID={lightweight ? undefined : `replay-${replayId}`}>
        {lightweight ? null : <Glyph name="replay" size={small ? 11 : 12} color={look.accent} />}
      </View>}
      {mark ? <RecordDot look={look} mark={mark} size={small ? 7 : 8} /> : null}
      {reminder && !lightweight ? <View style={{ flexShrink: 0 }}>
        <Glyph name="bell" size={Platform.isTV ? GUIDE_REMINDER_SIZE / 1.3 : GUIDE_REMINDER_SIZE} color={look.accent} />
      </View> : null}
      <Line look={look} size={small ? 13 : 14} weight={airing ? 680 : 600} color={look.programmeInk} style={{ flexShrink: 1, minWidth: 0, ...(compactCopy && { lineHeight: LANDSCAPE_GUIDE_COPY.title, includeFontPadding: false }) }}>{title}</Line>
    </View>
    {hasDetails ? <View style={compactCopy ? undefined : { height: 20 }}>
      {details === undefined ? null : <Line look={look} size={12} color={airing ? look.programmeLiveInk : look.programmeSecondary} style={compactCopy ? { lineHeight: LANDSCAPE_GUIDE_COPY.detail, includeFontPadding: false } : undefined} tabular>{details}</Line>}
    </View> : null}
  </View>;
});

const ProgrammeFill = memo(function ProgrammeFill({ elapsed, left, scrollX, look }: {
  elapsed: number; left: number; scrollX: SharedValue<number>; look: GuideLook;
}) {
  const fill = useAnimatedStyle(() => ({ width: Math.max(0, elapsed - Math.max(0, scrollX.value + 6 - left)) }));
  return <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: look.liveFill }, fill]}>
    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, backgroundColor: look.accent }} />
  </Animated.View>;
});
