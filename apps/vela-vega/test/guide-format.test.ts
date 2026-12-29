import { expect, test } from 'bun:test';
import { vegaGuideFormat } from '../src/guide-format';

test('exports both offsets at a repeated local time and the viewer’s clock glyphs', async () => {
  const startsAt = Date.UTC(2026, 10, 1, 4);
  const locale = { locale: 'ar-EG', formatLocale: 'ar-EG', resolvedLocale: 'ar', timeZone: 'America/New_York', utcOffset: -240 };
  const result = await vegaGuideFormat(locale, startsAt, 1500, () => false);
  expect(result?.offsets).toEqual([[startsAt / 60_000 - 1440, -240], [Date.UTC(2026, 10, 1, 6) / 60_000, -300]]);
  expect(result?.digits[2]).toBe('٢');
  const clock = result?.hours[1];
  expect(clock && `${clock[0]}٣٠${clock[1]}`).toBe(
    new Intl.DateTimeFormat('ar-EG', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
      .formatToParts(Date.UTC(2026, 10, 1, 1, 30)).map(part => part.value).join(''),
  );
});
