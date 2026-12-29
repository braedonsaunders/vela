// Live TV recording in the guide (features.liveRecording): the record dot on a programme, and the
// header's Record, Record series, Cancel recording (Stop recording while it runs) and Cancel series.
// Rows subscribe to their own marks and pass a single mark to each memoized cell.
import { createContext, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { msg, recordingActions, recordingMark, recordingMarkLabel, type GuideProgramme, type LiveRecordings, type RecordingAction, type RecordingMark, type RecordingsView } from '@vela/core';
import { controlHeight } from '../../control-height';
import { GuideChoiceButton, IconButton, PHONE_CONTROL } from './controls-bar';
import type { GuideLook } from './look';
import { Line, Press } from './parts';
import { fitGuideRecordings } from './phone-layout';
import { recordingMarkSelection } from './recording-marks';

export const RecordingsContext = createContext<LiveRecordings | undefined>(undefined);

const NO_VIEW = (): RecordingsView | undefined => undefined;
const NO_MARKS = () => undefined;
const NO_SUBSCRIPTION = () => () => {};

function useRecordingsView(recordings: LiveRecordings | undefined) {
  const read: () => RecordingsView | undefined = recordings?.view ?? NO_VIEW;
  return useSyncExternalStore(recordings?.subscribe ?? NO_SUBSCRIPTION, read, read);
}

/** Subscribe once per row. Marks outside the row retain its existing snapshot. */
export function useRowRecordingMarks(programmes: readonly GuideProgramme[], enabled: boolean) {
  const context = useContext(RecordingsContext);
  const recordings = enabled ? context : undefined;
  const read = useMemo(() => {
    if (!recordings) return NO_MARKS;
    const select = recordingMarkSelection(programmes);
    return () => select(recordings.readMarks());
  }, [recordings, programmes]);
  return useSyncExternalStore(recordings?.subscribeMarks ?? NO_SUBSCRIPTION, read, NO_MARKS);
}

/** The native surface draws its whole viewport in one piece. */
export function useRecordingMarks() {
  const recordings = useContext(RecordingsContext);
  return useSyncExternalStore(recordings?.subscribeMarks ?? NO_SUBSCRIPTION,
    recordings?.readMarks ?? NO_MARKS, NO_MARKS);
}

/** The small record dot: broadcast red while scheduled or recording, muted in conflict. */
export function RecordDot({ look, mark, size = 8 }: { look: GuideLook; mark: RecordingMark; size?: number }) {
  if (!mark) return null;
  return <View testID={`record-dot-${mark}`} style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0,
    backgroundColor: mark === 'conflict' ? look.inkQuiet : look.now }} />;
}

const LABELS: Record<RecordingAction, string> = {
  record: 'liveRecording.record', recordSeries: 'liveRecording.recordSeries', cancel: 'liveRecording.cancel',
  stop: 'liveRecording.stop', cancelSeries: 'liveRecording.cancelSeries',
};

/** The header's recording actions for the selected programme; nothing when it cannot be recorded. */
export function RecordingPills({ look, programme, recordings, note = true, phone = false, choiceWidth, choiceGap = 4, remote = false, combined = false }: {
  look: GuideLook; programme: GuideProgramme; recordings: LiveRecordings | undefined; note?: boolean; phone?: boolean; choiceWidth?: number; choiceGap?: number; remote?: boolean; combined?: boolean;
}) {
  const view = useRecordingsView(recordings);
  const [widths, setWidths] = useState<Partial<Record<RecordingAction, number>>>({});
  if (!recordings || !view) return null;
  const recording = view.byProgramme.get(programme.id);
  const actions = recordingActions(programme, recording, recordings.offer, recordings.ruleFor(programme.id),
    view.pendingRules.get(programme.id)?.outcome);
  if (!actions.length) return null;
  const busy = view.busy.has(programme.id);
  const run = (action: RecordingAction) => {
    if (busy) return;
    if (action === 'record' || action === 'recordSeries') void recordings.record(programme.id, action === 'recordSeries');
    else if (action === 'cancelSeries') void recordings.cancelSeries(programme.id);
    else void recordings.cancel(programme.id);
  };
  const mark = recordingMark(recording);
  const fit = combined && actions.length > 1 ? 'menu' : choiceWidth === undefined ? undefined : fitGuideRecordings(choiceWidth,
    actions.map(action => widths[action] ?? Infinity), choiceGap);
  const options = actions.map(action => ({
    value: action,
    label: msg(action === 'record' ? 'liveRecording.thisProgramme' : action === 'recordSeries' ? 'liveRecording.wholeSeries' : LABELS[action]),
  }));
  return (
    <>
      {fit === 'menu' ? (
        <GuideChoiceButton look={look} label={mark ? `${msg('liveRecording.record')}, ${recordingMarkLabel(mark)}` : msg('liveRecording.record')}
          glyph="disc" color={look.now} on={!!mark} options={options} selected="" onPick={run} testID="guide-record-options" padded={false} remote={remote} region="header" />
      ) : actions.map((action, index) => (
        // Keyed by place so a Record pill keeps TV focus when it becomes Cancel recording.
        <RecordPill key={index} look={look} action={action} busy={busy} phone={fit ? !remote && fit === 'single' : phone}
          touch={fit !== undefined && !remote} onPress={() => run(action)} />
      ))}
      {fit && !(combined && actions.length > 1) ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', opacity: 0, flexDirection: 'row', width: 4096 }}>
        {actions.map(action => <View key={action} style={{ flexShrink: 0 }} onLayout={event => {
          const width = event.nativeEvent.layout.width;
          setWidths(previous => previous[action] === width ? previous : { ...previous, [action]: width });
        }}><RecordPill look={look} action={action} busy={false} phone={false} touch={!remote} measure /></View>)}
      </View> : null}
      {note && view.failed === programme.id ? (
        <Line look={look} size={12} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>{msg('liveRecording.failed')}</Line>
      ) : note && mark ? (
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexShrink: 1, minWidth: 0 }}>
          <RecordDot look={look} mark={mark} />
          <Line look={look} size={12} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>{recordingMarkLabel(mark)}</Line>
        </View>
      ) : null}
    </>
  );
}

/** An outlined pill as Start over's, with the record dot for Record and a square for Stop. */
function RecordPill({ look, action, busy, phone, touch, onPress, measure }: { look: GuideLook; action: RecordingAction; busy: boolean; phone: boolean; touch?: boolean; onPress?(): void; measure?: boolean }) {
  const label = msg(LABELS[action]);
  const adds = action === 'record' || action === 'recordSeries';
  const testID = `guide-${action === 'recordSeries' ? 'record-series' : action === 'cancelSeries' ? 'cancel-series' : action === 'record' ? 'record' : action === 'stop' ? 'stop-recording' : 'cancel-recording'}`;
  if (phone && onPress) {
    const glyph = { record: 'disc', recordSeries: 'layers', cancel: 'close', stop: 'stop-fill', cancelSeries: 'cancel-series' }[action];
    return <IconButton phone look={look} glyph={glyph} label={label} testID={testID} onPress={onPress}
      color={adds || action === 'stop' ? look.now : look.ink} dimmed={busy} />;
  }
  const geometry = {
    flexDirection: 'row' as const, gap: touch ? 5 : 8, alignItems: 'center' as const,
    ...controlHeight(touch ? PHONE_CONTROL.size : 30, 4),
    paddingLeft: touch ? 7 : 12, paddingRight: touch ? 7 : 14, flexShrink: 0, borderWidth: 1.5,
  };
  const face = <>
    <View style={{ width: 10, height: 10, borderRadius: action === 'stop' ? 2 : 5, flexShrink: 0,
      backgroundColor: adds || action === 'stop' ? look.now : 'transparent', borderWidth: adds || action === 'stop' ? 0 : 1.5, borderColor: look.ink }} />
    <Line look={look} size={13} weight={650}>{label}</Line>
  </>;
  if (measure) return <View style={geometry}>{face}</View>;
  return (
    <Press
      label={label}
      onPress={onPress}
      testID={testID}
      hitSlop={touch ? PHONE_CONTROL.slop : undefined}
      style={({ hovered, focused, pressed }) => ({
        ...geometry,
        borderRadius: look.radiusControl, borderColor: hovered || focused ? look.ink : look.edgeStrong,
        backgroundColor: hovered || focused ? look.cellHover : 'transparent',
        opacity: busy ? 0.6 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
        boxShadow: focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined,
      })}
    >
      {face}
    </Press>
  );
}
