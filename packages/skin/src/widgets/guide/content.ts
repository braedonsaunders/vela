import { guideClockEpoch, guideClockProgramme, guideClockRows, guideRowById, guideRowsBetween } from '@vela/core';
import type { GuideChannel, GuideModel } from '@vela/core';

const rowKeys = new WeakMap<GuideChannel, string>();
export function rowContentKey(channel: GuideChannel): string {
  let key = rowKeys.get(channel);
  if (key === undefined) {
    key = JSON.stringify([channel.id, channel.number, channel.name, channel.logo, channel.favorite, channel.failing, channel.listed, channel.listingsLoaded, channel.listingsUnavailable,
      channel.programmes.map(p => [p.id, p.name, p.at, p.span, p.episode, p.tone])]);
    rowKeys.set(channel, key);
  }
  return key;
}

/** Relative clock copy/progress belongs to the details and marker, not grid geometry. */
const keys = new WeakMap<object, string>();
export function gridContentKey(model: GuideModel, rows: GuideChannel[]): string {
  let key = keys.get(rows);
  if (key === undefined) {
    key = JSON.stringify(rows.map(rowContentKey));
    keys.set(rows, key);
  }
  return JSON.stringify([model.day, model.minutes, model.dayStarts, model.loadedRanges, model.ticks, key]);
}

/** Minute steps only. Player reports and sub-minute projections cannot move the guide marker. */
export function guideMinute(minute: number): number {
  return minute < 0 ? -1 : Math.floor(minute);
}


/**
 * The current minute on the timeline being shown. While the guide moves to another day, the live answer
 * and the shown timeline can start on different days: one day's minute is not the other's.
 */
export function shownGuideMinute(live: Pick<GuideModel, 'nowMinute' | 'startsAt'> | null | undefined,
  shown: Pick<GuideModel, 'nowMinute' | 'startsAt' | 'minutes'>): number {
  if (!live) return shown.nowMinute;
  if (live.startsAt === undefined || shown.startsAt === undefined || live.startsAt === shown.startsAt) return live.nowMinute;
  if (live.nowMinute < 0) return shown.nowMinute;
  const minute = live.nowMinute + (live.startsAt - shown.startsAt) / 60_000;
  return minute >= 0 && minute < shown.minutes ? minute : -1;
}

/** Frozen row copy must never make a formerly airing programme tune on a later press. */
export function currentlyAiring(model: GuideModel | null, channelId: string, programmeId: string): boolean {
  const programme = model && guideRowById(guideClockRows(model), channelId)?.programmes.find(p => p.id === programmeId);
  return programme ? guideClockProgramme(programme, guideClockEpoch(model)).airing : false;
}

const headers = new WeakMap<GuideModel, string>();
function gridHeader(model: GuideModel): string {
  let key = headers.get(model);
  if (key === undefined) {
    key = JSON.stringify([model.day, model.minutes, model.dayStarts, model.loadedRanges, model.ticks]);
    headers.set(model, key);
  }
  return key;
}

/** Compare shared rows first; never serialize a 10,000-channel lineup on each focus step. */
export function sameGridContent(a: GuideModel, aRows: GuideChannel[], b: GuideModel, bRows: GuideChannel[]): boolean {
  if (gridHeader(a) !== gridHeader(b) || aRows.length !== bRows.length) return false;
  if (aRows === bRows) return true;
  const same = (at: number) => aRows[at] === bRows[at] || rowContentKey(aRows[at]!) === rowContentKey(bRows[at]!);
  const between = guideRowsBetween(aRows, bRows);
  if (between) return [...between].every(same);
  return aRows.every((row, index) => row === bRows[index] || rowContentKey(row) === rowContentKey(bRows[index]!));
}
