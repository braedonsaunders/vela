import { expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

mock.module('react-native', () => ({ Platform: { isTV: true, OS: 'android' } }));
const { focusWay, picturePreferredFocus, timelineFocusWay } = await import('../src/widgets/player/player-focus');
const { timelineByRequest } = await import('../src/widgets/player/hand-off');
const { setTvHostFacts } = await import('../src/tv-focus');

test('the adapter decides how a wanted control is focused: by request only from the kept picture on a host that waits for presses', () => {
  expect(focusWay(true, true)).toBe('request');
  expect(focusWay(true, false)).toBe('prefer');
  expect(focusWay(false, true)).toBe('prefer');
  expect(focusWay(false, false)).toBe('prefer');
});

test('every reveal of the timeline goes through the adapter, on Apple TV too, kept or not', () => {
  // Apple TV, revealed from the kept picture: asked by request once laid out, not preferred.
  expect(timelineFocusWay(false, { wanted: true, kept: true, waits: true })).toEqual({ fromKept: true, prefer: false, ask: true });
  // Apple TV, the controls mounting fresh: its preferred focus as it mounts.
  expect(timelineFocusWay(false, { wanted: true, kept: false, waits: true })).toEqual({ fromKept: false, prefer: true, ask: false });
  // The way is kept through the reveal: the picture going mid-reveal does not turn on preferred focus.
  expect(timelineFocusWay(true, { wanted: true, kept: false, waits: true })).toEqual({ fromKept: true, prefer: false, ask: true });
  // Not wanted: nothing, and the next reveal decides again.
  for (const waits of [true, false]) {
    expect(timelineFocusWay(true, { wanted: false, kept: true, waits })).toEqual({ fromKept: false, prefer: false, ask: false });
  }
});

test('first-mount preferred focus is today\'s on hosts that do not wait for presses (Android TV, Vega, web, Windows)', () => {
  // Compares the value handed to useFocusClaim (which keeps its own base Platform.isTV gate, focus-claim.ts):
  // today's scrubber passed preferred && !viaRequest, viaRequest latched from the kept picture only on a host
  // with press facts, so never on these hosts.
  for (const wanted of [true, false]) {
    for (const kept of [true, false]) {
      let previous = false;
      for (let render = 0; render < 3; render += 1) {
        const today = wanted && !timelineByRequest(false, wanted, false);
        const way = timelineFocusWay(previous, { wanted, kept, waits: false });
        previous = way.fromKept;
        expect(way.prefer).toBe(today);
        expect(way.ask).toBe(false);
      }
    }
  }
  // And on Apple TV it is today's too: request from the kept picture, preferred otherwise.
  for (const kept of [true, false]) {
    const today = { prefer: !kept, ask: kept };
    const way = timelineFocusWay(false, { wanted: true, kept, waits: true });
    expect({ prefer: way.prefer, ask: way.ask }).toEqual(today);
  }
});

test('the picture\'s preferred focus is produced by the adapter: on a host with native TV focus, while wanted', () => {
  for (const tvFocus of ['system', 'guided'] as const) {
    setTvHostFacts({ tvFocus, tvKeyboard: false });
    expect(picturePreferredFocus(true)).toBe(true);
    expect(picturePreferredFocus(false)).toBe(false);
  }
  setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  expect(picturePreferredFocus(true)).toBe(false);
});

test('no focus way or host decision is left in the timeline or on the picture', () => {
  const src = (file: string) => readFileSync(join(import.meta.dir, '../src/widgets/player', file), 'utf8');
  const scrubber = src('scrubber.tsx');
  for (const name of ['useFocusClaim', 'timelineByRequest', 'timelineAskBy', 'timelineFocus', 'TimelineFocusClaim', '.waits', 'Platform.isTV', 'isTvFocus', 'playerHoldsPressFocus', 'requests.claim']) {
    expect(scrubber.includes(name)).toBe(false);
  }
  expect(scrubber.match(/hasTVPreferredFocus=\{[^}]*\}/g)).toEqual(['hasTVPreferredFocus={focus.hasTVPreferredFocus}']);
  const chrome = src('chrome.tsx');
  expect(chrome.includes('useFocusClaim')).toBe(false);
  // The shared stage checks use the host's capability, as the picture's focusable does.
  expect(chrome.includes('stageInputMounted({ tv: isTvFocus(),')).toBe(true);
  expect(chrome.includes('const stageHidden = isTvFocus() && ')).toBe(true);
  expect(chrome.includes('playerHoldsPressFocus()')).toBe(true); // keepsStageOnReveal's fact only
  const picture = chrome.slice(chrome.indexOf('ref={pictureRef'), chrome.indexOf('/>', chrome.indexOf('ref={pictureRef')));
  expect(picture.match(/hasTVPreferredFocus=\{.*\}/g)).toEqual(['hasTVPreferredFocus={picturePreferredFocus(!skip && !reminded && !panelHasRemote && !idle.visible)}']);
});
