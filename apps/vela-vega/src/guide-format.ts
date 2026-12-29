import { msg, withLocale, type LocaleContext } from '@vela/core';

export interface VegaGuideFormat {
  hours: [string, string][];
  digits: string[];
  offsets: [number, number][];
  interval: string;
  episode: string;
}

const minuteMs = 60_000;
const sixHours = 360;
const day = 1440;
const formats = new Map<string, VegaGuideFormat>();

/** Describe the viewer's clock once for the native worker. Offset changes use UTC minutes,
 * including the two distinct occurrences of a local time during a fall-back transition. */
export async function vegaGuideFormat(locale: LocaleContext, startsAt: number, minutes: number,
  cancelled: () => boolean): Promise<VegaGuideFormat | undefined> {
  const first = Math.floor(startsAt / minuteMs) - day;
  const end = first + minutes + 2 * day;
  const key = [locale.resolvedLocale, locale.formatLocale, locale.timeZone, first, end].join('|');
  const cached = formats.get(key);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat(locale.formatLocale, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const digits = new Intl.NumberFormat(locale.formatLocale, {
    numberingSystem: formatter.resolvedOptions().numberingSystem, useGrouping: false,
  });
  const zone = new Intl.DateTimeFormat('en-US', {
    timeZone: locale.timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  const offsetAt = (at: number) => {
    const values: Record<string, number> = {};
    for (const part of zone.formatToParts(at * minuteMs)) values[part.type] = Number(part.value);
    return Date.UTC(values.year!, values.month! - 1, values.day!, values.hour!, values.minute!) / minuteMs - at;
  };
  let deadline = performance.now() + 8;
  const pause = async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    deadline = performance.now() + 8;
  };
  const hours: VegaGuideFormat['hours'] = [];
  for (let hour = 0; hour < 24 && !cancelled(); hour++) {
    const parts = formatter.formatToParts(Date.UTC(2026, 0, 1, hour));
    const minute = parts.findIndex(part => part.type === 'minute');
    if (minute < 0) return;
    hours.push([parts.slice(0, minute).map(part => part.value).join(''),
      parts.slice(minute + 1).map(part => part.value).join('')]);
    if (performance.now() >= deadline) await pause();
  }
  const offsets: VegaGuideFormat['offsets'] = [[first, offsetAt(first)]];
  for (let prior = first; prior < end && !cancelled();) {
    const at = Math.min(end, prior + sixHours);
    const offset = offsetAt(at);
    const old = offsets.at(-1)![1];
    if (offset !== old) {
      let lo = prior, hi = at;
      while (hi - lo > 1) {
        const mid = Math.floor((hi + lo) / 2);
        if (offsetAt(mid) === old) lo = mid;
        else hi = mid;
      }
      offsets.push([hi, offset]);
    }
    prior = at;
    if (performance.now() >= deadline) await pause();
  }
  if (cancelled()) return;
  const value = withLocale(locale, () => ({
    hours, offsets, digits: Array.from({ length: 10 }, (_, i) => digits.format(i)),
    interval: msg('ui.startEnd', { start: '{start}', end: '{end}' }),
    episode: msg('live.seasonEpisode', { season: '{season}', episode: '{episode}' }),
  }));
  formats.set(key, value);
  if (formats.size > 8) formats.delete(formats.keys().next().value!);
  return value;
}
