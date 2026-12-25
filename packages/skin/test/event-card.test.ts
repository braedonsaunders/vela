import { afterEach, expect, test } from 'bun:test';
import { detailModel, entry, withLocale } from '@vela/core';
import type { Title } from '@vela/protocol';
import { eventCard } from '../src/event-card';
import { setPipeClock } from '../src/screen/pipes';
import { kindLabel, VOCABULARY, type Ctx, type Env } from '../src/vocabulary';

afterEach(() => setPipeClock(undefined));

const game = (startsAt?: string): Title => ({
  id: '9000000001', kind: 'movie', name: 'Texans at Eagles', summary: '', genres: [], artwork: [], airDate: '2026-12-25',
  event: { label: 'NFL', league: 'National Football League', ...(startsAt ? { startsAt } : {}) },
});
const cardOf = (title: Title) => entry({ id: title.id, kind: 'title', title, receiptToken: '' });
/** Runs with the device in a zone, at a moment. */
const zone = (timeZone: string, now: string, run: () => void) => {
  setPipeClock(() => Date.parse(now));
  withLocale(JSON.stringify({ locale: 'en', formatLocale: 'en-US', resolvedLocale: 'en-US', timeZone, utcOffset: 0 }), run);
};
const card = (key: string, title: Title) => VOCABULARY[key]!({ card: cardOf(title) } as Ctx, {} as Env);

test('an event names its league instead of Film and starts in the device\'s zone', () => {
  const title = game('2026-12-26T00:30:00Z');
  zone('America/New_York', '2026-12-24T15:00:00Z', () => {
    expect(kindLabel(cardOf(title))).toBe('NFL');
    // The server's own day, for older apps, is never read.
    expect(cardOf(title).airDate).toBe('');
    expect(card('card.yearLabel', title)).toBe('Tomorrow 7:30 PM');
    expect(card('card.facts', title)).toBe('Tomorrow 7:30 PM');
    expect(card('card.label', title)).toContain('Tomorrow 7:30 PM');
  });
  expect(cardOf(title).viewerActions).toEqual([]);
  expect(cardOf({ ...title, presentation: { viewerActions: ['favorite'] } }).viewerActions).toEqual(['favorite']);
  zone('Europe/Berlin', '2026-12-24T15:00:00Z', () => expect(card('card.yearLabel', title)).toBe('Sat 1:30 AM'));
});

test('the start is written when it is drawn, not when the row was read', () => zone('America/New_York', '2026-12-24T15:00:00Z', () => {
  const read = cardOf(game('2026-12-26T00:30:00Z'));
  setPipeClock(() => Date.parse('2026-12-25T15:00:00Z'));
  expect(eventCard(read).yearLabel).toBe('7:30 PM');
}));

test('a day without a fixed time names the day alone, in every zone', () => {
  for (const timeZone of ['America/Los_Angeles', 'UTC', 'Pacific/Auckland']) {
    zone(timeZone, '2026-12-25T12:30:00Z', () => {
      expect(card('card.yearLabel', game('2026-12-28'))).toBe('Mon');
      expect(card('card.yearLabel', game('2027-01-20'))).toBe('Jan 20');
    });
  }
  zone('UTC', '2026-12-25T00:30:00Z', () => expect(card('card.yearLabel', game('2026-12-26'))).toBe('Tomorrow'));
});

test('an event without a start shows none, and a film keeps its year and its word', () => zone('UTC', '2026-12-25T00:30:00Z', () => {
  expect(card('card.yearLabel', game())).toBe('');
  const film: Title = { ...game(), event: undefined, year: 2012 };
  expect(card('card.yearLabel', film)).toBe('2012');
  expect(kindLabel(cardOf(film))).toBe('Film');
  expect(VOCABULARY['detail.kindLabel']!({} as Ctx, { detail: detailModel({ title: game(), cast: [], extras: [], chapters: [] }) } as Env)).toBe('NFL');
}));
