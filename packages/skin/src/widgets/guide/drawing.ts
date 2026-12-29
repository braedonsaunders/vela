import { guideClockProgramme, msg, recordingMarkLabel, type GuideChannel, type GuideProgramme, type RecordingMark } from '@vela/core';
import type { StyleProp, ViewStyle } from 'react-native';
import type { GuideLook } from './look';
import { GUIDE_COMPACT_CELL_WIDTH } from './geometry';
import { guideAccessibilityLabel } from './focus-selection';
import { guideReminderIcon, reminderAccessibility } from './reminder-marks';
export interface RowDrawing {
  channelId: string; originX: number; width: number; height: number; radius: number;
  colours: { background: string; surface: string; cell: string; live: string; liveEdge: string; edge: string; fill: string; accent: string; ink: string; secondary: string; reminder?: string };
  reminderIcon?: string; reminderLabel?: string;
  font: string; boldFont: string; titleSize: number; detailSize: number;
  cells: { android?: { title: string; label: string; replay: boolean; recording?: RecordingMark; dimTone: boolean };
    clock?: { name: string; startLabel: string; endLabel: string; episode: string; replayUntil?: number; details: boolean };
    id: string; x: number; width: number; airing: boolean; elapsed: number; title: string; detail: string; tone: string; label: string;
    ended?: boolean; replay?: boolean; recording?: RecordingMark; reminder?: boolean }[];
}

/** Labels that belong to a listing. The Android canvas derives the clock-dependent styling and
 * remaining time, and the accessibility surfaces compose their own descriptions on demand. */
export function androidGuideDrawing(look: GuideLook, small: boolean, touch: boolean, scale: number, height: number, startsAt: number) {
  const labels = new WeakMap<GuideProgramme, Map<number, Pick<RowDrawing['cells'][number], 'clock' | 'detail' | 'tone'>>>();
  const style = {
    height, radius: look.radiusCell,
    colours: { background: look.page, surface: look.ui.raised, cell: look.cell, live: look.live, liveEdge: look.liveEdge,
      edge: look.hairline, fill: look.liveFill, accent: look.programmeLiveInk, ink: look.programmeInk, secondary: look.programmeSecondary, reminder: look.accent },
    reminderIcon: guideReminderIcon, reminderLabel: msg('liveReminder.marked'),
    font: String(look.font(600).fontFamily ?? ''), boldFont: String(look.font(680).fontFamily ?? ''),
    titleSize: (small ? 13 : 14) * (touch ? 1 : 1.3), detailSize: 12 * (touch ? 1 : 1.3),
  };
  const text = (p: GuideProgramme, archiveDays: number) => {
    let byArchive = labels.get(p);
    if (!byArchive) labels.set(p, byArchive = new Map());
    const saved = byArchive.get(archiveDays);
    if (saved) return saved;
    const details = p.span * scale > 110;
    const end = startsAt + (p.at + p.span) * 60_000;
    const expires = Math.max(end, startsAt + (p.at + archiveDays * 1440) * 60_000);
    const catchUp = guideClockProgramme(p, end).replay === 'catchUp';
    const replayUntil = catchUp
      ? guideClockProgramme(p, expires + 1).replay === 'catchUp' ? Number.MAX_SAFE_INTEGER : expires
      : undefined;
    const value = {
      clock: { name: p.name, startLabel: p.startLabel, endLabel: p.endLabel, episode: details ? p.episode : '', replayUntil, details },
      detail: details ? [msg('ui.startEnd', { start: p.startLabel, end: p.endLabel }), p.episode].filter(Boolean).join(' · ') : '',
      tone: p.tone >= 0 && p.span * scale > 24 ? look.tone(p.tone) : '',
    };
    byArchive.set(archiveDays, value);
    return value;
  };
  return (channel: GuideChannel, programmes: readonly GuideProgramme[], from: number, to: number,
    recording: readonly (RecordingMark | undefined)[], reminders?: readonly boolean[]): RowDrawing => {
    const originX = from * scale;
    return { ...style, channelId: channel.id, originX, width: Math.max(1, to * scale - originX), cells: programmes.map((p, i) => {
      const title = p.name;
      return { ...text(p, channel.archiveDays), id: p.id, x: p.at * scale + 2 - originX,
        width: Math.max(2, p.span * scale - 4), airing: false, elapsed: 0, title, label: '',
        reminder: reminders?.[i] === true,
        android: { title, label: '', replay: false, recording: recording[i], dimTone: false } };
    }) };
  };
}
export interface GuideRowDrawingProps {
  drawing: RowDrawing;
  selected: string;
  onFocusProgramme?(event: { nativeEvent: { id: string } }): void;
  onPressProgramme?(event: { nativeEvent: { id: string } }): void;
  style?: StyleProp<ViewStyle>;
}

/** Only the visible time window plus a margin crosses the native drawing boundary. */
export function rowDrawing(channel: GuideChannel, programmes: GuideProgramme[], scale: number, height: number,
  window: { from: number; to: number }, now: number, look: GuideLook, small: boolean,
  marks?: ReadonlyMap<string, RecordingMark>, android = false, touch = false, includeGeneralAccessibilityLabel = true, reminders?: ReadonlySet<string>): RowDrawing {
  const originX = Math.max(0, window.from) * scale;
  return { channelId: channel.id, originX, width: Math.max(1, window.to * scale - originX), height, radius: look.radiusCell,
    colours: { background: look.page, surface: look.ui.raised, cell: look.cell, live: look.live, liveEdge: look.liveEdge, edge: look.hairline, fill: look.liveFill, accent: look.programmeLiveInk, ink: look.programmeInk, secondary: look.programmeSecondary, reminder: look.accent },
    reminderIcon: guideReminderIcon, reminderLabel: msg('liveReminder.marked'),
    font: String(look.font(600).fontFamily ?? ''), boldFont: String(look.font(680).fontFamily ?? ''), titleSize: (small ? 13 : 14) * (touch ? 1 : 1.3), detailSize: 12 * (touch ? 1 : 1.3),
    // A past programme the archive still holds draws like a playable one, its title behind a replay mark;
    // one this viewer is recording, behind a record dot (hollow in conflict).
    cells: programmes.map(p => {
      const showMarks = p.span * scale - 4 >= GUIDE_COMPACT_CELL_WIDTH;
      const recording = p.ended ? undefined : marks?.get(p.id);
      const marked = !p.ended && reminders?.has(p.id) === true;
      const title = p.name;
      return { id: p.id, x: p.at * scale + 2 - originX, width: Math.max(2, p.span * scale - 4), airing: p.airing, reminder: marked,
      ...(android && { android: { title, label: guideAccessibilityLabel(channel, p),
        replay: p.replay === 'catchUp', recording, dimTone: p.ended && p.replay !== 'catchUp' } }),
      elapsed: p.airing ? Math.max(0, Math.min(p.span * scale - 4, (now - p.at) * scale)) : 0,
      ...(touch ? { ended: p.ended && p.replay !== 'catchUp', replay: p.replay === 'catchUp', recording } : {}),
      title: touch || !showMarks ? title : `${recording ? (recording === 'conflict' ? '\u25CB ' : '\u25CF ') : ''}${p.replay === 'catchUp' ? `\u21BA ${title}` : title}`, detail: p.span * scale > 110 ? [p.airing ? p.remainingLabel : msg('ui.startEnd', { start: p.startLabel, end: p.endLabel }), p.episode].filter(Boolean).join(' · ') : '',
      tone: p.tone >= 0 && p.span * scale > 24 ? look.tone(p.tone) : '',
      label: includeGeneralAccessibilityLabel ? msg('ui.programmeStartToEndChannelProgrammeDetails', { programme: p.name, channel: channel.name, start: p.startLabel, end: p.endLabel })
        + (p.replay === 'catchUp' ? `, ${msg('catchUp.replayable')}` : '') + (recording ? `, ${recordingMarkLabel(recording)}` : '') + reminderAccessibility(marked) : '' };
    }) };
}
