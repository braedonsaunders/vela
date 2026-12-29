import { expect, test } from 'bun:test';
import type { GuideModel } from '@vela/core';
import { guideDayOffset, prependOffset, requestedDays, timeline } from '../src/widgets/guide/timeline';
import { timeWindow } from '../src/widgets/guide/navigation';

const block = (day: number, minutes = 1440): GuideModel => ({
  day, dayLabel: '', fromLabel: '', untilLabel: '', minutes, nowMinute: day === 0 ? 100 : -1,
  nowLabel: '', landing: 100, ticks: [{ id: String(day), label: '', minute: 0, hour: true }],
  days: [], groups: [], guides: [], tuneOrder: [], channels: [],
});

test('timeline appends and prepends local days without moving the visible instant', () => {
  const one = timeline(new Map([[1, block(1)]]), 1);
  const appended = timeline(new Map([[1, block(1)], [2, block(2, 1500)]]), 1);
  expect(appended.dayStarts).toEqual({ 1: 0, 2: 1440 });
  expect(appended.minutes).toBe(2940);
  const prepended = timeline(new Map([[0, block(0, 1380)], [1, block(1)], [2, block(2, 1500)]]), 1);
  expect(prependOffset(one.dayStarts, prepended.dayStarts)).toBe(1380);
  expect(prepended.nowMinute).toBe(100);
  expect(prepended.ticks.map(t => t.minute)).toEqual([0, 1380, 2820]);
});

test('nearby edges request adjacent days within the seven-day cap', () => {
  expect(requestedDays(1, 2, 100, 2800, 2880)).toEqual([0, 3]);
  expect(requestedDays(0, 6, 0, 10080, 10080)).toEqual([]);
  expect(requestedDays(0, 0, 200, 1000, 1440)).toEqual([]);
});

test('a request for the next day starts from the retained timeline end', () => {
  const model = timeline(new Map([[-2, block(-2)], [-1, block(-1)], [0, block(0, 1380)]]), -1);
  expect(guideDayOffset(model, -3)).toBe(-1440);
  expect(guideDayOffset(model, 0)).toBe(2880);
  expect(guideDayOffset(model, 1)).toBe(4260);
  expect(timeWindow(2473, 5143, guideDayOffset(model, 1))).toEqual({ from: 0, to: 900 });
});

test('local midnight relabels day offsets without moving the retained absolute timeline', () => {
  const origin = Date.parse('2026-11-18T05:00:00Z');
  expect(prependOffset({ 0: 0, 1: 1440 }, { [-1]: 0, 0: 1440 }, origin, origin)).toBe(0);
  expect(prependOffset({ [-1]: 0, 0: 1380 }, { 0: 0 }, origin, origin + 1380 * 60000)).toBe(-1380);
});

test('prefetching one channel in another day reuses every unchanged timeline row', () => {
  const channel = (id: string) => ({ id, listed: true, programmes: [{ id: `${id}-p`, at: 0, span: 30 }] }) as GuideModel['channels'][number];
  const today = { ...block(0), channels: [channel('a'), channel('b')] };
  const tomorrow = { ...block(1), channels: [channel('a'), channel('b')] };
  const first = timeline(new Map([[0, today], [1, tomorrow]]), 0);
  const updated = { ...tomorrow, channels: [tomorrow.channels[0]!, { ...tomorrow.channels[1]!, programmes: [] }] };
  const second = timeline(new Map([[0, today], [1, updated]]), 0);
  expect(second.channels[0]).toBe(first.channels[0]);
  expect(second.channels[1]).not.toBe(first.channels[1]);
  expect(first.channels[0]!.programmes.map(p => p.at)).toEqual([0, 1440]);
  expect(second.channels[1]!.programmes).toHaveLength(1);
});

test('a day landing before an intervening day keeps its absolute position', () => {
  const start = Date.parse('2026-11-01T04:00:00Z');
  const today = { ...block(0, 1500), startsAt: start };
  const tomorrow = { ...block(1), startsAt: start + 1500 * 60000 };
  const after = { ...block(2), startsAt: start + (1500 + 1440) * 60000 };
  const first = timeline(new Map([[0, today], [2, after]]), 0);
  const complete = timeline(new Map([[0, today], [1, tomorrow], [2, after]]), 0);
  expect(first.dayStarts[2]).toBe(2940);
  expect(first.dayStarts[2]).toBe(complete.dayStarts[2]);
  expect(first.minutes).toBe(complete.minutes);
});

test('a changed part of a timeline row keeps its existing cells and never extends the source cell', () => {
  const cell = (id: string, at: number, span: number) => ({ id, at, span }) as GuideModel['channels'][number]['programmes'][number];
  const row = (programmes: GuideModel['channels'][number]['programmes']) =>
    ({ id: 'a', listed: true, programmes }) as GuideModel['channels'][number];
  const crossing = cell('crossing', 1410, 30);
  const secondHalf = cell('crossing', 0, 30);
  const stable = cell('stable', 30, 30);
  const today = { ...block(0), channels: [row([crossing])] };
  const tomorrow = { ...block(1), channels: [row([secondHalf, stable])] };
  const first = timeline(new Map([[0, today], [1, tomorrow]]), 0).channels[0]!.programmes;
  const extendedDay = { ...tomorrow, channels: [row([secondHalf, stable, cell('later', 60, 30)])] };
  const second = timeline(new Map([[0, today], [1, extendedDay]]), 0).channels[0]!.programmes;
  expect(crossing.span).toBe(30);
  expect(first[0]?.span).toBe(60);
  expect(second[0]?.span).toBe(60);
  expect(second[1]).toBe(first[1]);
});
