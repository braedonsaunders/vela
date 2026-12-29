export interface GuideCalendarDay {
  offset: number;
  at: number;
  label: string;
  shortLabel: string;
}

export function viewportGuideDay(days: readonly GuideCalendarDay[] | undefined, startsAt: number, left: number) {
  if (!days) return;
  const at = startsAt + left * 60_000;
  for (let index = days.length - 1; index >= 0; index--) {
    const day = days[index]!;
    if (at >= day.at) return day;
  }
}
