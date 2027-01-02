import { guideClockChannel, guideClockProgramme, guideListedRows, guideRowById, guideRowIndex, type GuideChannel, type GuideProgramme } from '@vela/core';
import { programmeOverlapping } from './geometry';
import { gapStep, programmeMinute } from './navigation';

type ListingRange = { from: number; to: number };

/** The timeline's range list is ordered by time. A known later listing cannot fill a hole. */
export function missingGuideCoverage(from: number, to: number, ranges: readonly ListingRange[] | undefined) {
  if (!ranges) return undefined;
  let minute = from;
  for (const range of ranges) {
    if (range.from > minute) break;
    minute = Math.max(minute, range.to);
    if (minute > to) return undefined;
  }
  return minute;
}

export interface GuideSelection {
  channel: string;
  programme: string;
  minute: number;
}

/** Move one programme or one known gap. Crossing the timeline asks for more coverage. */
export function guideTimeStep(channel: GuideChannel, programme: GuideProgramme | null, minute: number, direction: -1 | 1, minutes: number) {
  const programmes = channel.programmes;
  const selected = programme ? programmes.findIndex(p => p.id === programme.id) : -1;
  const listed = programmes[selected];
  if (!listed && (channel.listingsUnavailable || !channel.listingsLoaded)) return null;
  // The focused cell can outlive the listings window that supplied it.
  const current = listed ?? programme;
  const edge = current ? direction > 0 ? current.at + current.span : current.at : minute;
  const next = selected >= 0 ? programmes[selected + direction]
    : direction > 0 ? programmes.find(p => p.at >= edge) : programmes.findLast(p => p.at + p.span <= edge);
  if (next) return {
    minute: direction > 0 ? next.at : programmeMinute(next, next.at + next.span),
    programme: next,
  };
  const boundary = current ? direction > 0 ? edge : edge - 0.01
    : gapStep(minute, direction, minutes);
  return { minute: boundary, programme: null, after: current?.id, extend: boundary < 0 || boundary >= minutes };
}

/** Resolve against the current listings before publishing any part of the focus. */
export function guideFocusSelection(channel: GuideChannel, minute: number, preferred?: string) {
  const programme = channel.programmes.find(p => p.id === preferred && p.at <= minute && p.at + p.span > minute)
    ?? programmeOverlapping(channel, minute) ?? null;
  return {
    focus: { channel: channel.id, programme: programme?.id ?? '', minute },
    channel,
    programme,
  };
}

export function guideProgrammeOutlined(focus: GuideSelection | undefined, channel: string, programme: GuideProgramme): boolean {
  return focus?.channel === channel && focus.programme === programme.id &&
    programme.at <= focus.minute && focus.minute < programme.at + programme.span;
}

export function guideAccessibilityLabel(channel?: GuideChannel, programme?: GuideProgramme | null) {
  return [channel?.name, programme?.name, programme?.startLabel].filter(Boolean).join('. ');
}

/** Prefer the requested channel while its current listings are still loading. */
export function airingGuideRow(rows: readonly GuideChannel[], preferred: number, minute: number): number {
  const channel = rows[preferred];
  if (!channel || (!channel.listingsLoaded && !channel.listingsUnavailable) || programmeOverlapping(channel, minute)) return preferred;
  const listed = guideListedRows(rows);
  if (listed) return listed.find(at => programmeOverlapping(rows[at]!, minute)) ?? preferred;
  const airing = rows.findIndex(row => programmeOverlapping(row, minute));
  return airing < 0 ? preferred : airing;
}

/** Explicit programme focus keeps its title when the listings cache refreshes. */
export function guideDetailsProgramme(channel: GuideChannel, wanted: string, snapshot?: GuideProgramme | null) {
  return wanted ? channel.programmes.find(p => p.id === wanted && (snapshot == null || p.at === snapshot.at))
    ?? (snapshot?.id === wanted ? snapshot : undefined) : undefined;
}

export interface GuideDetailsSelection {
  channel: string;
  programme: string;
  snapshot?: GuideProgramme | null;
}

/** Search supplies the selection until this visit to the grid reports a viewer's choice. */
export function guidePageSelection(
  ordinary: GuideDetailsSelection, chosen: GuideDetailsSelection | undefined,
  handOff?: { channelId: string; programmeId: string; minute?: number },
): GuideDetailsSelection {
  if (!handOff) return ordinary;
  // A link to a channel alone asks for what is on now. One with a time can land where nothing is listed.
  const placed = !!handOff.programmeId || (handOff.minute ?? -1) >= 0;
  return chosen ?? { channel: handOff.channelId, programme: handOff.programmeId, ...(placed && { snapshot: null }) };
}

/** A landing report can describe an empty slice, or one clipped at midnight. */
export function guideHandOffLandingReport(atHandOff: boolean, moved: boolean,
  report: { opening?: boolean; press: boolean; action?: string }): boolean {
  return atHandOff && !report.press && (report.opening ?? (!moved && !report.action));
}

/** A filter can remove the selection. Fall back within the visible lineup, without borrowing
 * a programme snapshot from the previous channel. */
export function guideHeroSelection(rows: readonly GuideChannel[], epoch: number | undefined, selected: GuideDetailsSelection) {
  const selectedChannel = guideRowById(rows, selected.channel);
  const channel = selectedChannel ?? (guideListedRows(rows)?.map(at => rows[at]!) ?? rows).find(row => guideClockChannel(row, epoch).nowId) ?? rows[0];
  if (!channel) return undefined;
  // The grid reports empty time with a null snapshot. A page that opened before the channel's listings came
  // chose none either, and takes what is on once they are there.
  if (selectedChannel && !selected.programme && selected.snapshot === null) return { channel, programme: undefined };
  const now = guideClockChannel(channel, epoch).nowId;
  const snapshot = selectedChannel ? selected.snapshot : undefined;
  const wanted = selectedChannel && selected.programme || now;
  const programme = guideDetailsProgramme(channel, wanted, snapshot)
    ?? (snapshot === undefined ? channel.programmes.find(p => p.id === now) : undefined);
  return { channel, programme: programme && guideClockProgramme(programme, epoch) };
}

/** A live selection stays on its channel across the programme boundary and a listing gap. */
export function guideAiringSuccessor(channel: GuideChannel, previous: GuideProgramme, epoch: number | undefined) {
  if (!guideClockProgramme(previous, epoch).ended) return undefined;
  const now = guideClockChannel(channel, epoch).nowId;
  return now && now !== previous.id ? channel.programmes.find(programme => programme.id === now) : undefined;
}

/** A replayed programme stays the place to return to after it ends; a live channel moves on.
 * `flicked`: another channel than the one opened from the guide, so the guide lands on it at now. */
export type GuidePlaybackPlace = Pick<GuideSelection, 'channel' | 'programme'> & { replay?: boolean; flicked?: boolean };

/** Restore on the tuned channel even when its original programme leaves the listings window. */
export function playbackGuideSelection(rows: readonly GuideChannel[], place: GuidePlaybackPlace, minute: number) {
  const index = guideRowIndex(rows, place.channel);
  const channel = rows[index];
  if (!channel) return undefined;
  const programme = channel.programmes.find(candidate => candidate.id === place.programme)
    ?? programmeOverlapping(channel, minute) ?? null;
  return { index, channel, programme, minute: programme ? programmeMinute(programme, minute) : minute };
}
