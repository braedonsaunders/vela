import { expect, test } from 'bun:test';
import { PlaybackSwitches } from '../src/store/playback-switches';

const original = { selectedPathId: 'original', selectedVersionId: 'hd' };
const remux = { ...original, selectedPathId: 'remux' };
const alternate = { ...original, selectedVersionId: '4k' };

test('a new broker generation cannot rearm the same fallback request', () => {
  const switches = new PlaybackSwitches();
  expect(switches.allow('request', original, remux)).toBe(true);
  const revised = { ...original, sourceGeneration: 2 };
  expect(switches.allow('plan', original, revised)).toBe(true);
  expect(switches.allow('request', revised, remux)).toBe(false);
});

test('plan revisions preserve a one-way handoff and reject a repeated version transition', () => {
  const switches = new PlaybackSwitches();
  expect(switches.allow('plan', original, alternate)).toBe(true);
  expect(switches.allow('plan', alternate, alternate)).toBe(true);
  expect(switches.allow('plan', alternate, original)).toBe(true);
  expect(switches.allow('plan', original, alternate)).toBe(false);
  switches.reset();
  expect(switches.allow('plan', original, alternate)).toBe(true);
});

test('an automatic release change counts even while the version picker stays on Auto', () => {
  const first = { ...original, selectedVersionId: 'auto', playingVersionId: 'hd' };
  const second = { ...first, playingVersionId: '4k' };
  const switches = new PlaybackSwitches();
  expect(switches.allow('plan', first, second)).toBe(true);
  expect(switches.allow('plan', second, first)).toBe(true);
  expect(switches.allow('plan', first, { ...second, selectedPathId: 'replacement' })).toBe(false);
});

test('a source can be reopened once while ordinary plan revisions keep flowing', () => {
  const switches = new PlaybackSwitches();
  expect(switches.allow('reload', original, original)).toBe(true);
  expect(switches.allow('plan', original, original)).toBe(true);
  expect(switches.allow('reload', original, original)).toBe(false);
});

test('an automatically restarted session gets its own fallback, but only once', () => {
  const switches = new PlaybackSwitches();
  expect(switches.allow('request', original, remux, 'first')).toBe(true);
  expect(switches.allow('request', original, remux, 'first')).toBe(false);
  expect(switches.allow('request', original, remux, 'restarted')).toBe(true);
  expect(switches.allow('request', original, remux, 'restarted')).toBe(false);
});
