import { dateText } from './date';
import { catalogs } from './catalogs';

export interface LocaleContext { locale: string; formatLocale: string; resolvedLocale: string; timeZone: string; utcOffset: number }
/** The device's own locale and time zone: the context until a host or server sets another. Times
 * (a clock, a guide, air dates) read in the viewer's zone, never UTC by default. */
export function deviceLocale(): LocaleContext {
  try {
    const options = new Intl.DateTimeFormat().resolvedOptions();
    const locale = options.locale || 'en';
    const timeZone = options.timeZone || 'UTC';
    new Intl.DateTimeFormat(locale, { timeZone });
    return { locale, formatLocale: locale, resolvedLocale: locale, timeZone, utcOffset: -new Date().getTimezoneOffset() };
  } catch {
    return { locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'UTC', utcOffset: 0 };
  }
}
let current: LocaleContext = deviceLocale();
export function setLocale(json: string): void {
  const value = JSON.parse(json) as LocaleContext;
  if (!value || typeof value.locale !== 'string' || typeof value.formatLocale !== 'string' || typeof value.resolvedLocale !== 'string' || typeof value.timeZone !== 'string' || typeof value.utcOffset !== 'number') throw new Error('Invalid locale context');
  // Validate before replacing the context: invalid native settings must not poison rendering.
  new Intl.NumberFormat(value.formatLocale);
  new Intl.DateTimeFormat(value.formatLocale, { timeZone: value.timeZone });
  current = value;
}
export function localeContext(): LocaleContext { return current; }
/** A request projects synchronously under its own locale without changing the session locale. */
export function withLocale<T>(json: string | LocaleContext | undefined, run: () => T): T {
  if (!json) return run();
  const previous = current;
  if (typeof json === 'string') setLocale(json);
  else current = json;
  try { return run(); } finally { current = previous; }
}
const catalogNames = new Map<string, string>();
/** The catalog of a locale: its own, its language's, or English. */
function catalogName(locale: string): string {
  let found = catalogNames.get(locale);
  if (found === undefined) {
    const name = locale.toLowerCase(), names = Object.keys(catalogs);
    found = names.find(k => k.toLowerCase() === name) ?? names.find(k => k.toLowerCase() === name.split('-')[0]) ?? 'en';
    catalogNames.set(locale, found);
  }
  return found;
}
export function msg(key: string, params: Record<string, string | number> = {}): string {
  const found = catalogName(current.resolvedLocale);
  const other = key.replace(/\.(zero|one|two|few|many)$/, '.other');
  const template = catalogs[found]?.[key] ?? catalogs[found]?.[other] ?? catalogs.en?.[key] ?? catalogs.en?.[other] ?? key;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (all, name: string) => name in params ? String(params[name]) : all);
}
/** Intl construction is expensive on TV; keep a bounded cache separated by locale/options. */
function formatter<T>(cache: Map<string, T>, key: string, create: () => T): T {
  const hit = cache.get(key);
  if (hit) return hit;
  const value = create(); cache.set(key, value);
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  return value;
}
const numbers = new Map<string, Intl.NumberFormat>();
const plurals = new Map<string, Intl.PluralRules>();
const relativeTimes = new Map<string, Intl.RelativeTimeFormat>();
export function number(value: number, options?: Intl.NumberFormatOptions): string {
  const plain = plainInteger(value, options);
  if (plain !== undefined) return plain;
  return formatter(numbers, `${current.formatLocale}|${JSON.stringify(options)}`, () => new Intl.NumberFormat(current.formatLocale, options)).format(value);
}
/** A number that names something, like a year, a season or an episode: "2027", never "2,027". */
export function numeral(value: number): string {
  return number(value, { useGrouping: false });
}
/** Whether the locale writes integers in ASCII digits (Hermes formats through ICU over JNI on Android:
 * a card's runtime and year, a player's clock, cost a 32-bit TV box hundreds of milliseconds). */
const asciiDigits = new Map<string, boolean>();
/** A small non-negative integer as Intl would write it, without Intl: no grouping (under 1000, or
 * grouping off), the locale's digits ASCII, and only the options that do not change such a number. */
function plainInteger(value: number, options?: Intl.NumberFormatOptions): string | undefined {
  if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) return undefined;
  const { useGrouping, minimumIntegerDigits, maximumFractionDigits, ...rest } = options ?? {};
  if (Object.keys(rest).length || (useGrouping !== false && value >= 1000) || (minimumIntegerDigits ?? 1) > 21) return undefined;
  if (maximumFractionDigits !== undefined && (!Number.isInteger(maximumFractionDigits) || maximumFractionDigits < 0 || maximumFractionDigits > 100)) return undefined;
  const locale = current.formatLocale;
  let ascii = asciiDigits.get(locale);
  if (ascii === undefined) {
    try { ascii = new Intl.NumberFormat(locale, { useGrouping: false }).format(9876543210) === '9876543210'; } catch { ascii = false; }
    asciiDigits.set(locale, ascii);
  }
  return ascii ? String(value).padStart(minimumIntegerDigits ?? 1, '0') : undefined;
}
export function plural(value: number): string {
  return typeof Intl.PluralRules === 'function' ? formatter(plurals, current.resolvedLocale, () => new Intl.PluralRules(current.resolvedLocale)).select(value) : value === 1 ? 'one' : 'other';
}

/** Signed whole minutes or hours relative to now, in the viewer's language. */
export function relativeTime(value: number, unit: 'minute' | 'hour', locale = current.formatLocale): string {
  if (typeof Intl.RelativeTimeFormat === 'function') {
    return formatter(relativeTimes, locale, () => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })).format(value, unit);
  }
  if (value === 0) return msg(`relativeTime.${unit}.current`);
  const count = Math.abs(value);
  const direction = value < 0 ? 'past' : 'future';
  return msg(`relativeTime.${unit}.${direction}.${plural(count)}`, { count: number(count) });
}

// Durations and percentages are catalog strings around a plain number, never Intl's `unit` or
// `percent` styles: Hermes on Apple formats those through the platform's measurement formatter
// in base units (90 minutes drew as "5,400s").
export function minute(value: number): string {
  return msg(`unit.minute.${plural(value)}`, { count: number(value) });
}
/** A remaining running time, the one wording everywhere: "2 h 29 min", "2 h", "30 min". */
export function duration(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds / 60));
  const hours = Math.floor(total / 60), minutes = total % 60;
  if (!hours) return minute(minutes);
  return minutes ? msg('unit.hoursMinutes', { hours: number(hours), minutes: number(minutes) }) : msg('unit.hours', { hours: number(hours) });
}
export function second(value: number, maximumFractionDigits = 0): string {
  return msg(`unit.second.${plural(value)}`, { count: number(value, { maximumFractionDigits }) });
}
/** A fraction (0.42) as a whole percentage ("42%"). */
export function percent(fraction: number): string {
  return msg('unit.percent', { value: number(Math.round(fraction * 100)) });
}
const times = new Map<number, string>();
let timesFor = '';
/** A guide asks for the same few hundred start and end times thousands of times over. */
export function time(value: number): string {
  const scope = `${current.formatLocale}|${current.timeZone}`;
  if (scope !== timesFor || times.size >= 4096) { times.clear(); timesFor = scope; }
  let label = times.get(value);
  if (label === undefined) times.set(value, label = formatTime(value));
  return label;
}
function formatTime(value: number): string {
  return dateText(current.formatLocale, { timeZone: current.timeZone, hour: 'numeric', minute: '2-digit' }, value, 'minute');
}
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const two = (value: number) => number(value, { minimumIntegerDigits: 2, useGrouping: false });
  // An hour or more (an audiobook, a long film) reads as hours, minutes and seconds.
  if (whole >= 3600) return `${number(Math.floor(whole / 3600), { useGrouping: false })}:${two(Math.floor(whole / 60) % 60)}:${two(whole % 60)}`;
  return `${number(Math.floor(whole / 60), { useGrouping: false })}:${two(whole % 60)}`;
}
