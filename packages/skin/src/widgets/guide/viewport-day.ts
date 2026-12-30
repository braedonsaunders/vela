export interface GuideCalendarDay {
  offset: number;
  at: number;
  label: string;
  shortLabel: string;
}

/** How far before now a guide standing at now can start: a third of the widest zoom (4½ hours), and
 * a little for rounding. */
export const NOW_LEAD = 95;

/** The day the guide is on: the one at its left edge, except that a guide standing at now is on
 * today, although shortly after midnight its left edge is still yesterday. */
export function guideViewportMinute(left: number, now: number): number {
  'worklet';
  return now >= left && now <= left + NOW_LEAD ? now : left;
}

export function viewportGuideDay(days: readonly GuideCalendarDay[] | undefined, startsAt: number, left: number, now = -1) {
  if (!days) return;
  const at = startsAt + guideViewportMinute(left, now) * 60_000;
  for (let index = days.length - 1; index >= 0; index--) {
    const day = days[index]!;
    if (at >= day.at) return day;
  }
}
