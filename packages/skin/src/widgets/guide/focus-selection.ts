import type { GuideChannel, GuideProgramme } from '@vela/core';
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
  const airing = rows.findIndex(row => programmeOverlapping(row, minute));
  return airing < 0 ? preferred : airing;
}

/** Explicit programme focus keeps its title when the listings cache refreshes. */
export function guideDetailsProgramme(channel: GuideChannel, wanted: string, snapshot?: GuideProgramme | null) {
  return wanted ? channel.programmes.find(p => p.id === wanted && (snapshot == null || p.at === snapshot.at))
    ?? (snapshot?.id === wanted ? snapshot : undefined) : undefined;
}

export type GuidePlaybackPlace = Pick<GuideSelection, 'channel' | 'programme'>;

/** Restore on the tuned channel even when its original programme leaves the listings window. */
export function playbackGuideSelection(rows: readonly GuideChannel[], place: GuidePlaybackPlace, minute: number) {
  const index = rows.findIndex(channel => channel.id === place.channel);
  const channel = rows[index];
  if (!channel) return undefined;
  const programme = channel.programmes.find(candidate => candidate.id === place.programme)
    ?? programmeOverlapping(channel, minute) ?? null;
  return { index, channel, programme, minute: programme ? programmeMinute(programme, minute) : minute };
}
