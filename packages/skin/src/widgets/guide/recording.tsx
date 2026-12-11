// Live TV recording in the guide (features.liveRecording): the record dot on a programme, and the
// header's Record, Record series, Cancel recording (Stop recording while it runs) and Cancel series.
// Cells subscribe to their own mark, so a change repaints only the programmes it touches.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { msg, recordingActions, recordingMark, recordingMarkLabel, type GuideProgramme, type LiveRecordings, type RecordingAction, type RecordingMark, type RecordingsView } from '@vela/core';
import { controlHeight } from '../../control-height';
import type { GuideLook } from './look';
import { Line, Press } from './parts';

export const RecordingsContext = createContext<LiveRecordings | undefined>(undefined);

const NO_VIEW = (): RecordingsView | undefined => undefined;
const NO_SUBSCRIPTION = () => () => {};

function useRecordingsView(recordings: LiveRecordings | undefined) {
  const read: () => RecordingsView | undefined = recordings?.view ?? NO_VIEW;
  return useSyncExternalStore(recordings?.subscribe ?? NO_SUBSCRIPTION, read, read);
}

/** A programme's mark, for a guide cell. */
export function useRecordingMark(programmeId: string): RecordingMark {
  const recordings = useContext(RecordingsContext);
  const read = useCallback((): RecordingMark => recordings?.mark(programmeId) ?? '', [recordings, programmeId]);
  return useSyncExternalStore(recordings?.subscribe ?? NO_SUBSCRIPTION, read, read);
}

/** Every programme's mark, for a row drawn natively in one piece; changes identity with the recordings. */
export function useRecordingMarks(): (programmeId: string) => RecordingMark {
  const recordings = useContext(RecordingsContext);
  const view = useRecordingsView(recordings);
  return useCallback((programmeId: string) => recordingMark(view?.byProgramme.get(programmeId)), [view]);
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
export function RecordingPills({ look, programme, recordings, note = true }: {
  look: GuideLook; programme: GuideProgramme; recordings: LiveRecordings | undefined; note?: boolean;
}) {
  const view = useRecordingsView(recordings);
  if (!recordings || !view) return null;
  const recording = view.byProgramme.get(programme.id);
  const actions = recordingActions(programme, recording, recordings.offer);
  if (!actions.length) return null;
  const busy = view.busy.has(programme.id);
  const run = (action: RecordingAction) => {
    if (busy) return;
    if (action === 'record' || action === 'recordSeries') void recordings.record(programme.id, action === 'recordSeries');
    else if (action === 'cancelSeries') void recordings.cancelSeries(programme.id);
    else void recordings.cancel(programme.id);
  };
  const mark = recordingMark(recording);
  return (
    <>
      {/* Keyed by place: after Record the same pill becomes Cancel recording and keeps TV focus. */}
      {actions.map((action, index) => (
        <RecordPill key={index} look={look} action={action} busy={busy} onPress={() => run(action)} />
      ))}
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
function RecordPill({ look, action, busy, onPress }: { look: GuideLook; action: RecordingAction; busy: boolean; onPress(): void }) {
  const label = msg(LABELS[action]);
  const adds = action === 'record' || action === 'recordSeries';
  return (
    <Press
      label={label}
      onPress={onPress}
      testID={`guide-${action === 'recordSeries' ? 'record-series' : action === 'cancelSeries' ? 'cancel-series' : action === 'record' ? 'record' : action === 'stop' ? 'stop-recording' : 'cancel-recording'}`}
      style={({ hovered, focused, pressed }) => ({
        flexDirection: 'row', gap: 8, alignItems: 'center', ...controlHeight(30, 4), paddingLeft: 12, paddingRight: 14, flexShrink: 0,
        borderRadius: look.radiusControl, borderWidth: 1.5, borderColor: hovered || focused ? look.ink : look.edgeStrong,
        backgroundColor: hovered || focused ? look.cellHover : 'transparent',
        opacity: busy ? 0.6 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
        boxShadow: focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined,
      })}
    >
      <View style={{ width: 10, height: 10, borderRadius: action === 'stop' ? 2 : 5, flexShrink: 0,
        backgroundColor: adds || action === 'stop' ? look.now : 'transparent', borderWidth: adds || action === 'stop' ? 0 : 1.5, borderColor: look.ink }} />
      <Line look={look} size={13} weight={650}>{label}</Line>
    </Press>
  );
}
