import { expect, test } from 'bun:test';
import { guideClockEpoch, guideClockRows, guideFocus, loadGuide, VelaError, type GuideApi } from '@vela/core';
import { LiveController } from '../src/widgets/guide/controller';
import { guideDayStart, guideGridVisit, guidePageDay, guideProgrammeLanding, guideRenderView, timeline } from '../src/widgets/guide/timeline';
import { guideHandOffLandingReport, guideHeroSelection, guidePageSelection, type GuideDetailsSelection } from '../src/widgets/guide/focus-selection';

const DAY = 86400000;
let sequence = 0;

for (const [time, replay] of [['00:35', 'catchUp'], ['00:05', 'startOver']] as const) {
  test(`an overnight Search programme keeps ${replay} when the earlier listings arrive after the landing report`, async () => {
    const now = Date.parse(`2026-12-08T${time}:00Z`);
    const locale = JSON.stringify({ locale: 'en', formatLocale: 'en', resolvedLocale: 'en', timeZone: 'UTC', utcOffset: 0 });
    const programme = { id: 'overnight', channelId: 'one', name: 'Overnight', summary: '', artwork: [],
      start: '2026-12-07T23:46:00Z', end: '2026-12-08T00:16:00Z', catchUp: true, startOver: true };
    const api: GuideApi = {
      channels: async () => ({ continuation: 'exhausted', items: [
        { id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [], archiveDays: 1 },
      ] }),
      guide: async ({ from, until }) => ({ from, until, continuation: 'exhausted',
        items: programme.start < until && programme.end > from ? [programme] : [] }),
    };
    const scope = `overnight-hand-off-${++sequence}`;
    const options = { clock: () => now, archive: true, archiveDays: 1 };
    const place = guideFocus(replay === 'catchUp' ? '2026-12-07T23:51:00Z' : new Date(now).toISOString(), now, locale, 1);
    const today = await loadGuide(api, 0, now, scope, undefined, locale, undefined, undefined, options);
    const handOff = { channelId: 'one', programmeId: programme.id };
    const ordinary = { channel: 'one', programme: '' };
    const hero = (model: typeof today, reported?: GuideDetailsSelection) => guideHeroSelection(
      guideClockRows(model), guideClockEpoch(model), guidePageSelection(ordinary, reported, handOff),
    )?.programme;
    expect(guideDayStart(today, place.day)).toBe(replay === 'catchUp' ? undefined : 0);
    expect(hero(today)).toMatchObject({ id: programme.id, at: 0, span: 16, replay });
    const empty = { channel: 'one', programme: '', snapshot: null };
    const report = { opening: true, press: false, action: 'details' };
    const reported = guideHandOffLandingReport(true, true, report) ? undefined : empty;
    expect(hero(today, reported)).toMatchObject({ id: programme.id, replay });

    const yesterday = await loadGuide(api, -1, now, scope, undefined, locale, undefined, undefined, options);
    const complete = timeline(new Map([[0, today], [-1, yesterday]]), place.day);
    expect(hero(complete, reported)).toMatchObject({ id: programme.id, at: 1426, span: 30, replay });
    expect(guideHandOffLandingReport(true, false, { press: false })).toBe(true);
    expect(guideHandOffLandingReport(true, true, { press: false })).toBe(false);
    expect(guideHandOffLandingReport(true, false, { ...report, opening: false })).toBe(false);
  });
}

/** A guide that has today's listings. Later days answer only when the test lets them. */
function guide() {
  const now = Date.parse('2026-11-18T17:00:00Z');
  const future = { id: 'tomorrow-film', channelId: 'one', name: 'Tomorrow’s film', summary: '', artwork: [],
    start: '2026-11-19T16:07:00Z', end: '2026-11-19T17:30:00Z' };
  let later: 'wait' | 'answer' | 'refuse' = 'wait';
  let release: (() => void)[] = [];
  const controller = new LiveController({
    timing: { now: () => now, set: (run, delay) => setTimeout(run, delay === 5000 ? delay : Math.min(delay, 5)), clear: timer => clearTimeout(timer) },
    scope: `guide-hand-off-${++sequence}`, memory: { get: () => null, set: () => {} }, openWatch: () => {},
    source: {
      channels: async () => ({ items: [{ id: 'one', name: 'One', number: '1', kind: 'tv', favorite: false, artwork: [] }], continuation: 'exhausted' }),
      guide: async query => {
        if (Date.parse(String(query.from)) > now + DAY / 2) {
          if (later === 'wait') await new Promise<void>(resolve => { release.push(resolve); });
          if (later === 'refuse') throw new VelaError({ class: 'policy', code: 'forbidden', message: 'Forbidden', retry: { allowed: false } }, 403);
        }
        return { from: query.from, until: query.until, continuation: 'exhausted',
          items: future.start < String(query.until) && future.end > String(query.from) ? [future] : [] };
      },
      tune: async () => { throw new Error('Unexpected tune'); }, stop: async () => {},
    },
  });
  return { controller, now, future, settle: () => Bun.sleep(40), later(next: 'answer' | 'refuse') { later = next; release.forEach(run => run()); release = []; } };
}

test('a hand-off to tomorrow waits for tomorrow instead of using today\'s start', async () => {
  const s = guide();
  const close = s.controller.open('guide');
  try {
    await s.settle();
    expect(guideDayStart(s.controller.view().guide!, 0)).toBe(0);
    // Search covers the guide; its result picks tomorrow and opens the guide again.
    close();
    s.controller.chooseDay(1);
    s.controller.open('guide');
    await s.settle();
    const waiting = s.controller.view();
    expect(waiting.day).toBe(1);
    expect(waiting.guide!.day).toBe(1);
    expect(guideDayStart(waiting.guide!, 1)).toBeUndefined();
    s.later('answer');
    await s.settle();
    const tomorrow = s.controller.view();
    expect(guideDayStart(tomorrow.guide!, 1)).toBe(1440);
    s.controller.chooseDay(0);
    const returned = guideRenderView(s.controller.view(), tomorrow);
    expect(returned.day).toBe(0);
    expect(returned.guide?.day).toBe(0);
    expect(returned.guide?.nowMinute).toBeGreaterThanOrEqual(0);
  } finally { s.controller.dispose(); }
});

test('Search opens on its requested day and Back restores the ordinary page day', () => {
  const ordinary = guidePageDay(true, 1, undefined);
  expect(ordinary).toBe(0);
  const handed = guidePageDay(true, ordinary, undefined, 1);
  expect(handed).toBe(1);
  expect(guidePageDay(false, 3, handed, 1)).toBe(3);
  expect(guidePageDay(true, 3, ordinary)).toBe(0);
});

test('day changes bypass deferred listings both on landing and on Back', () => {
  const today = { day: 0, guide: { day: 0, dayStarts: { 0: 0, 1: 1440 } }, tile: { fullscreen: false } };
  const tomorrow = { ...today, day: 1, guide: { ...today.guide, day: 1 } };
  const shown = guideRenderView(tomorrow, today);
  expect(shown.day).toBe(1);
  expect(120 + guideDayStart(shown.guide, shown.day)!).toBe(1560);
  expect(guideRenderView(today, tomorrow)).toBe(today);
  expect(guideRenderView(today, { ...today, guide: tomorrow.guide })).toBe(today);
  expect(guideRenderView({ ...tomorrow, guide: { ...tomorrow.guide } }, tomorrow)).toBe(tomorrow);
});

test('a day that can\'t be read says so and can be tried again', async () => {
  const s = guide();
  s.controller.open('guide');
  const warn = console.warn;
  console.warn = () => {};
  try {
    await s.settle();
    s.controller.chooseDay(1);
    s.later('refuse');
    await s.settle();
    expect(s.controller.view()).toMatchObject({ dayFailed: true, load: 'ready' });
    s.later('answer');
    s.controller.retry();
    expect(s.controller.view()).toMatchObject({ dayFailed: false, load: 'ready' });
    await s.settle();
    expect(guideDayStart(s.controller.view().guide!, 1)).toBe(1440);
  } finally { console.warn = warn; s.controller.dispose(); }
});

test('clearing and replacing a deep link reuse the mounted guide grid', () => {
  const fromSearch = guideGridVisit(undefined, 0, 'world-news/180', true);
  const cleared = guideGridVisit(fromSearch, 0, '', false);
  const nextLink = guideGridVisit(cleared, 0, 'sports-one/300', true);
  const start = { mountKey: fromSearch.mountKey, mode: 'guide' };
  expect(cleared).toMatchObject(start);
  expect(nextLink).toMatchObject(start);
  expect(nextLink.handOffKey).toBe('sports-one/300');
  expect(guideGridVisit(cleared, 1, '', false).mountKey).not.toBe(fromSearch.mountKey);
});

test('Search prepares the exact programme for the first guide frame while preserving the ordinary guide', async () => {
  const s = guide();
  const close = s.controller.open('guide');
  const { minute, day } = guideFocus(s.future.start, s.now);
  const focus = { channelId: s.future.channelId, programmeId: s.future.id, minute, day };
  try {
    await s.settle();
    const ordinary = s.controller.view().guide!;
    const preparation = s.controller.prepareProgrammeGuide(focus.channelId, focus.programmeId, s.future.start);
    expect(s.controller.programmeGuideFrame(focus)).toBeUndefined();
    expect(s.controller.view().guide).toBe(ordinary);
    s.later('answer');
    await preparation;
    const firstFrame = s.controller.programmeGuideFrame(focus)!;
    expect(firstFrame.day).toBe(day);
    expect(guideProgrammeLanding(firstFrame, focus)).toBe(minute);
    expect(s.controller.view().guide).toBe(ordinary);
    expect(s.controller.programmeGuideFrame({ ...focus, programmeId: 'another' })).toBeUndefined();
    expect(s.controller.adoptProgrammeGuide(focus)).toBe(true);
    const adopted = s.controller.view().guide!;
    expect(guideProgrammeLanding(adopted, focus)).toBe(guideDayStart(adopted, day)! + minute);
    expect(s.controller.programmeGuideFrame(focus)).toBeUndefined();
    s.controller.chooseDay(0);
    expect(s.controller.view().guide?.day).toBe(0);
  } finally { close(); s.controller.dispose(); }
});
