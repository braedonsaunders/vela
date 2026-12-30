import { expect, test } from 'bun:test';
import { guideCalendarDays } from '../../core/src/live/guide';
import { viewportGuideDay } from '../src/widgets/guide/viewport-day';

const locale = { locale: 'en-US', formatLocale: 'en-US', resolvedLocale: 'en-US', utcOffset: 0, timeZone: 'America/Toronto' };
const at = (iso: string) => Date.parse(iso);

test('guide viewport changes day at midnight even inside a spanning programme', () => {
  const days = guideCalendarDays(at('2026-06-15T15:00:00Z'), -1, 2, locale);
  const origin = at('2026-06-15T04:00:00Z');
  // The same programme spans 23:45 through 00:45. Its own start is unchanged.
  expect(viewportGuideDay(days, origin, 1439.99)?.offset).toBe(0);
  expect(viewportGuideDay(days, origin, 1440)?.offset).toBe(1);
  expect(viewportGuideDay(days, origin, 1440)?.label).toBe('Tuesday, June 16');
  expect(viewportGuideDay(days, origin, 1440)?.shortLabel).toBe('Tomorrow');
  expect(viewportGuideDay(days, origin, 1430)?.offset).toBe(0);
  // Eight minutes past midnight, with now on screen beside yesterday's last half hour.
  expect(viewportGuideDay(days, origin, 1410, 1448)?.offset).toBe(1);
  expect(viewportGuideDay(days, origin, 1300, 1448)?.offset).toBe(0);
  // The runway can prepend and rebase without moving the absolute left edge.
  expect(viewportGuideDay(days, origin - 86_400_000, 2880)?.offset).toBe(1);
});

test('guide viewport observes short and long daylight saving days', () => {
  const spring = guideCalendarDays(at('2026-03-08T16:00:00Z'), 0, 1, locale);
  const fall = guideCalendarDays(at('2026-11-01T16:00:00Z'), 0, 1, locale);
  for (const [days, minutes] of [[spring, 1380], [fall, 1500]] as const) {
    expect(viewportGuideDay(days, days[0]!.at, minutes - 1)?.offset).toBe(0);
    expect(viewportGuideDay(days, days[0]!.at, minutes)?.offset).toBe(1);
  }
});

test('guide viewport labels the same instant in the viewer zone', () => {
  const now = at('2026-06-15T15:00:00Z'), left = at('2026-06-16T02:00:00Z');
  const toronto = guideCalendarDays(now, 0, 1, locale);
  const paris = guideCalendarDays(now, 0, 1, { ...locale, timeZone: 'Europe/Paris' });
  expect(viewportGuideDay(toronto, left, 0)?.offset).toBe(0);
  expect(viewportGuideDay(paris, left, 0)?.offset).toBe(1);
});
