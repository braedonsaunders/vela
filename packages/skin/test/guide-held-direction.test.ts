import { expect, test } from 'bun:test';
import { heldGuideDirection } from '../src/widgets/guide/held-direction';
import { guideDirectionQueue } from '../src/widgets/guide/direction-queue';
import { latestFocusFrame } from '../src/focus-frame';
import { guideAccessibilityLabel, guideDetailsProgramme, guideFocusSelection, guideProgrammeOutlined, guideTimeStep, missingGuideCoverage } from '../src/widgets/guide/focus-selection';
import type { GuideChannel, GuideProgramme } from '@vela/core';

test('ordinary taps do not change rendering, while repeated input extends reduced rendering', async () => {
  const held = heldGuideDirection(40);
  const states: boolean[] = [];
  const unsubscribe = held.subscribe(() => states.push(held.snapshot()));
  held.input(false);
  expect(states).toEqual([]);
  held.input(true);
  await Bun.sleep(15);
  held.input(true);
  await Bun.sleep(15);
  expect(states).toEqual([true]);
  await Bun.sleep(40);
  expect(states).toEqual([true, false]);
  unsubscribe();
});

test('sequenced input rejects stale quiet and remains reduced until the last repeat settles', async () => {
  const held = heldGuideDirection(30);
  held.input(true, 10);
  held.quiet(10);
  held.input(true, 11);
  held.quiet(10);
  await Bun.sleep(45);
  expect(held.snapshot()).toBe(true);
  held.quiet(11);
  await Bun.sleep(10);
  expect(held.snapshot()).toBe(false);
});

test('leaving the guide clears the reduced state and invalidates an outstanding quiet signal', async () => {
  const held = heldGuideDirection(30);
  held.input(true, 1);
  held.quiet(1);
  held.clear();
  held.input(true, 2);
  await Bun.sleep(45);
  expect(held.snapshot()).toBe(true);
  held.clear();
  expect(held.snapshot()).toBe(false);
});

test('a held repeat keeps one waiting step until presentation acknowledges the previous step', () => {
  const input = guideDirectionQueue();
  input.input('ArrowRight', true);
  expect(input.peek()).toBe('ArrowRight');
  input.waitForCommit(input.take());
  expect(input.waitingRepeat()).toBe(true);
  for (let i = 0; i < 48; i++) input.input('ArrowRight', true);
  expect(input.peek()).toBeUndefined();
  expect(input.idle()).toBe(false);
  input.committed();
  expect(input.waitingRepeat()).toBe(false);
  expect(input.peek()).toBe('ArrowRight');
  input.take();
  expect(input.idle()).toBe(true);
});

test('fresh presses replace stale repeats and retain all twenty paced steps in order', () => {
  const input = guideDirectionQueue();
  input.waitForCommit();
  expect(input.waitingRepeat()).toBe(false);
  input.input('ArrowRight', true);
  const presses = Array.from({ length: 20 }, (_, i) => i % 2 ? 'ArrowDown' : 'ArrowLeft');
  for (const key of presses) input.input(key, false);
  input.input('ArrowDown', true);
  input.quiet();
  expect(input.peek()).toBeUndefined();
  input.committed();
  const accepted = [];
  for (let key = input.peek(); key; key = input.peek()) {
    accepted.push(key);
    input.take();
  }
  expect(accepted).toEqual(presses);
  expect(input.idle()).toBe(true);
});

test('releasing held Right discards the repeat blocked on listings and keeps outline, details and accessibility aligned', async () => {
  const programme = (id: string, name: string, at: number, startLabel: string): GuideProgramme => ({
    id, name, at, span: 30, startLabel, endLabel: '', summary: '', airing: false, ended: false, startsInLabel: '',
    progress: 0, remainingLabel: '', durationLabel: '',
    startsLabel: '', episode: '', rating: '', genre: '', tone: -1, art: '', replay: '',
  });
  const first = programme('first', 'First programme', 0, '7:00 PM');
  const next = programme('next', 'Next programme', 30, '7:30 PM');
  const last = programme('last', 'Last programme', 60, '8:00 PM');
  const tomorrow = programme('tomorrow', 'Tomorrow programme', 1440, '7:00 PM');
  const channel: GuideChannel = {
    id: 'channel', number: '5', name: 'Five', favorite: false, logo: '', group: '',
    listed: true, listingsLoaded: true, guideIds: [], now: '', next: '', nowId: first.id,
    nowProgress: 0, nowRemaining: '', nextLabel: '', nowArt: '', nowEpisode: '', nowEnds: '', nowGenre: '',
    programmes: [first, next, tomorrow], archiveDays: 0, nowStartOver: false,
  };
  let ranges = [{ from: 0, to: 60 }, { from: 1440, to: 1470 }];
  const held = heldGuideDirection(0);
  const frames: Array<() => void> = [];
  let outline = '';
  let accessibility = '';
  let details = '';
  let logical = guideFocusSelection(channel, 0);
  const input = guideDirectionQueue();
  const right = latestFocusFrame<number>(run => frames.push(run), minute => {
    // The last repeat lands outside the initial listings. A completed load hands
    // the same intent back to presentation before the decorations can return.
    if (missingGuideCoverage(logical.focus.minute, minute, ranges) !== undefined) return;
    const selected = guideFocusSelection(channel, minute);
    logical = selected;
    outline = channel.programmes.find(p => guideProgrammeOutlined(selected.focus, channel.id, p))?.name ?? '';
    accessibility = guideAccessibilityLabel(channel, selected.programme);
    held.presented(() => {
      const refreshed = { ...channel, programmes: [first, next] };
      details = guideDetailsProgramme(refreshed, selected.focus.programme, selected.programme)?.name ?? '';
    });
  });

  held.input(false, 1);
  held.input(true, 2);
  held.waitForPresentation();
  right.request(guideTimeStep(channel, logical.programme, logical.focus.minute, 1, 120)!.minute);
  frames.shift()?.();
  expect(outline).toBe(next.name);
  held.input(true, 3);
  for (let i = 0; i < 48; i++) input.input('ArrowRight', true);
  const boundary = guideTimeStep(channel, logical.programme, logical.focus.minute, 1, 1470)!;
  expect(boundary.programme?.name).toBe(tomorrow.name);
  expect(missingGuideCoverage(logical.focus.minute, boundary.minute, ranges)).toBe(60);
  const unlisten = held.subscribeQuiet(input.quiet);
  held.quiet(3);
  await Bun.sleep(5);
  expect(held.snapshot()).toBe(false);
  expect(input.idle()).toBe(true);

  channel.programmes = [first, next, last, tomorrow];
  ranges = [{ from: 0, to: 90 }, { from: 1440, to: 1470 }];
  expect(input.peek()).toBeUndefined();
  expect(outline).toBe(next.name);
  expect(details).toBe(next.name);
  expect(accessibility).toBe('Five. Next programme. 7:30 PM');
  unlisten();
});

test('a horizontal move waiting for listings yields to new navigation and never replays later', () => {
  const input = guideDirectionQueue();
  input.input('ArrowRight', false);
  expect(input.waitForListings()).toBe(true);
  expect(input.peek()).toBe('ArrowRight'); // A listings update can still retry it.
  input.input('ArrowDown', false);
  expect(input.peek()).toBe('ArrowDown');
  input.take();
  expect(input.idle()).toBe(true);
});

test('Select waits for both queued moves to commit even when a preceding horizontal move stalls', () => {
  const input = guideDirectionQueue();
  input.waitForCommit();
  for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowDown', 'Select']) input.input(key, false);
  expect(input.peek()).toBeUndefined();
  input.committed();
  expect(input.peek()).toBe('ArrowLeft');
  expect(input.waitForListings()).toBe(false);
  for (let row = 0; row < 2; row++) {
    expect(input.peek()).toBe('ArrowDown');
    input.waitForCommit(input.take());
    expect(input.peek()).toBeUndefined();
    input.committed();
  }
  expect(input.peek()).toBe('Select');
  input.take();
  expect(input.idle()).toBe(true);
});

test('quiet discards a repeat waiting for listings and retains an explicit press', () => {
  const input = guideDirectionQueue();
  input.input('ArrowRight', true);
  expect(input.waitForListings()).toBe(true);
  input.quiet();
  expect(input.idle()).toBe(true);
  input.input('ArrowLeft', false);
  expect(input.waitForListings()).toBe(true);
  input.quiet();
  expect(input.peek()).toBe('ArrowLeft');
});
