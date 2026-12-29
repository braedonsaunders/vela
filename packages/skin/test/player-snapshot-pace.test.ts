import { describe, expect, test } from 'bun:test';
import type { Snapshot } from '@vela/player-api';
import { CLOCK_REDRAW_MS, QUIET_CLOCK_REDRAW_MS, clockMoved, clockRedrawMs, nativeClockMoved, paceSnapshot, sameSnapshotFacts, withClock } from '../src/widgets/player/snapshot-pace';
import { sameNativeControlsSource } from '../src/widgets/player/native-controls-contract';
import { sameControls, type ControlProps } from '../src/widgets/player/steady-controls';
import { present } from '../src/widgets/player/present';
import { UP_NEXT_LEAD_MAX_SECONDS } from '../src/widgets/player/up-next-model';
import { pictureProgress } from '../src/widgets/player/picture-progress';

const drawSnapshot = (last: Parameters<typeof paceSnapshot>[0], next: Snapshot, now: number) => paceSnapshot(last, next, now) !== null;

const snapshot = (fields: Partial<Snapshot>): Snapshot => ({
  sessionId: 's', sourceGeneration: 1, seekGeneration: 1, state: 'playing', waiting: false, seekTarget: null,
  position: 10, duration: 600, playable: [{ start: 0, end: 30 }], audioTrackId: 'a1', subtitleTrackId: null,
  throughputHistory: [], volume: 1, muted: false, ...fields,
}) as unknown as Snapshot;

describe('player chrome snapshot pacing', () => {
  test('the first snapshot is drawn, and remembered with its time', () => {
    const first = snapshot({});
    expect(paceSnapshot(null, first, 5)).toEqual({ facts: first, at: 5 });
  });

  test('a report that only moves the clock waits for the next second', () => {
    const last = { facts: snapshot({ position: 10 }), at: 1000 };
    const moved = snapshot({ position: 10.25, playable: [{ start: 0, end: 31 }], throughputHistory: [5e6] });
    expect(drawSnapshot(last, moved, 1250)).toBe(false);
    expect(drawSnapshot(last, moved, 1000 + CLOCK_REDRAW_MS)).toBe(true);
  });

  for (const speed of [0.5, 1, 2]) {
    test(`draws the first report at the Up Next lead at ${speed}×`, () => {
      const plan = { sessionId: 's', durationSeconds: 180,
        markers: [{ kind: 'credits' as const, startSeconds: 130, endSeconds: 165 }] };
      const shown = snapshot({ duration: 180, position: 169.875, speed });
      const last = { facts: shown, at: 1000 };
      const options = { plan, shown, countdownSeconds: 10 };
      const due = snapshot({ duration: 180, position: shown.position + speed / 4, speed });
      expect(paceSnapshot(last, shown, 1100, CLOCK_REDRAW_MS, options)).toBeNull();
      expect(paceSnapshot(last, due, 1250, CLOCK_REDRAW_MS)).toBeNull();
      const drawn = paceSnapshot(last, due, 1250, CLOCK_REDRAW_MS, options);
      expect(drawn).toEqual({ facts: shown, at: 1250 });
      expect(paceSnapshot(drawn, { ...due, position: due.position + speed / 4 }, 1500, CLOCK_REDRAW_MS,
        { ...options, shown: due })).toBeNull();
    });
  }

  test('the first report after overlapping non-final credits brings up the fallback card', () => {
    const shown = snapshot({ duration: 180, position: 172.5, speed: 2 });
    const last = { facts: shown, at: 1000 };
    const options = { plan: { sessionId: 's', durationSeconds: 180,
      markers: [{ kind: 'credits' as const, startSeconds: 130, endSeconds: 173 }] }, shown, countdownSeconds: 10 };
    expect(paceSnapshot(last, { ...shown, position: 172.75 }, 1100, CLOCK_REDRAW_MS, options)).toBeNull();
    expect(paceSnapshot(last, { ...shown, position: 173 }, 1250, CLOCK_REDRAW_MS, options)).toEqual({ facts: shown, at: 1250 });
  });

  test('anything the viewer did or must see is drawn at once', () => {
    const last = { facts: snapshot({}), at: 1000 };
    expect(drawSnapshot(last, snapshot({ state: 'paused' }), 1010)).toBe(true);
    expect(drawSnapshot(last, snapshot({ waiting: true }), 1010)).toBe(true);
    expect(drawSnapshot(last, snapshot({ seekTarget: 70, seekGeneration: 2 }), 1010)).toBe(true);
    expect(drawSnapshot(last, snapshot({ subtitleTrackId: 's2' }), 1010)).toBe(true);
    expect(drawSnapshot(last, snapshot({ failure: { kind: 'network', message: 'x', recoverable: true } } as Partial<Snapshot>), 1010)).toBe(true);
  });

  test('an AVPlayer variant change redraws immediately when only the indicated bitrate changes', () => {
    const fields = { backend: 'aether-hls' as const, currentBitrateBps: 1_700_000 };
    const last = { facts: snapshot(fields), at: 1000 };
    expect(drawSnapshot(last, snapshot({ ...fields, currentBitrateBps: 9_830_000 }), 1250)).toBe(true);
    expect(drawSnapshot(last, snapshot({ ...fields, throughputBps: 63_756_577 }), 1250)).toBe(false);
  });

  test('the facts leave out the clock, so equal facts compare equal across ticks', () => {
    expect(sameSnapshotFacts(snapshot({ position: 1 }), snapshot({ position: 2, duration: 601 }))).toBe(true);
    // The native event's own stamp changes with every report.
    const stamped = (stamp: number) => ({ ...snapshot({ totalFrames: stamp }), timeStamp: stamp }) as unknown as Snapshot;
    expect(sameSnapshotFacts(stamped(1), stamped(2))).toBe(true);
    expect(sameSnapshotFacts(snapshot({ volume: 1 }), snapshot({ volume: 0.5 }))).toBe(false);
  });

  test('a redraw for the clock keeps the drawn facts (same objects) under the new clock', () => {
    const tracks = [{ id: 'a1', label: 'English', language: 'en' }];
    const drawn = snapshot({ audioTracks: tracks, format: { video: { codec: 'hevc' } } } as unknown as Partial<Snapshot>);
    const next = snapshot({ position: 11, playable: [{ start: 0, end: 32 }], audioTracks: [{ id: 'a1', label: 'English', language: 'en' }],
      format: { video: { codec: 'hevc' } } } as unknown as Partial<Snapshot>);
    const shown = withClock(drawn, next, sameSnapshotFacts(drawn, next));
    expect(shown.position).toBe(11);
    expect(shown.playable).toEqual([{ start: 0, end: 32 }]);
    expect(shown.audioTracks).toBe(drawn.audioTracks);
    expect(sameSnapshotFacts(shown, next)).toBe(true);
    // A change of facts draws the new report as it is.
    expect(withClock(drawn, snapshot({ state: 'paused' }), false).state).toBe('paused');
    expect(withClock(null, next, true)).toBe(next);
  });

  test('the chrome\'s menus keep their rows while only the clock moves', () => {
    const plan = { sessionId: 's', sourceGeneration: 1, seekGeneration: 1, selectedPathId: 'p', paths: [], audioTracks: [{ id: 'a1', name: 'English' }],
      subtitleTracks: [], chapters: [], positionSeconds: 0 } as never;
    const first = snapshot({ audioTracks: [], subtitleTracks: [], renditions: [], capabilities: { pip: false, fullscreen: false, audioSwitch: true } } as unknown as Partial<Snapshot>);
    const a = present(plan, first);
    const b = present(plan, withClock(first, snapshot({ position: 12, audioTracks: [], subtitleTracks: [], renditions: [], capabilities: { pip: false, fullscreen: false, audioSwitch: true } } as unknown as Partial<Snapshot>), true));
    expect(b.position).toBe(12);
    expect(b.audio).toBe(a.audio);
    expect(b.qualities).toBe(a.qualities);
  });
});

describe('the clock out of sight', () => {
  const at = (position: number, extra: Partial<Parameters<typeof clockRedrawMs>[0]> = {}) =>
    clockRedrawMs({ quiet: true, live: false, position, duration: 6000, markers: [{ startSeconds: 100, endSeconds: 160 }], ...extra });
  test('a resting chrome over a title draws the clock rarely, except near a skip range or the end', () => {
    expect(at(30)).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(92)).toBe(CLOCK_REDRAW_MS);
    expect(at(130)).toBe(CLOCK_REDRAW_MS);
    expect(at(161)).toBe(CLOCK_REDRAW_MS);
    expect(at(175)).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(5992)).toBe(CLOCK_REDRAW_MS);
  });
  test('faster playback widens the window before the end, so a quiet redraw cannot skip past a card\'s start', () => {
    // At 2x a 10 s quiet redraw covers 20 s of the title: the end window is the longest card lead plus that, plus a second.
    const quiet = QUIET_CLOCK_REDRAW_MS / 1000;
    const window = (rate: number) => UP_NEXT_LEAD_MAX_SECONDS + quiet * Math.max(1, rate) + 1;
    const justOutside = 6000 - window(1) - 4;
    expect(at(justOutside)).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(justOutside, { rate: 2 })).toBe(CLOCK_REDRAW_MS);
    expect(at(6000 - window(2) - 4, { rate: 2 })).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(justOutside, { rate: 0.5 })).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(5992, { rate: 0.5 })).toBe(CLOCK_REDRAW_MS);
  });
  test('a standing chrome or a changing live delay draws every second', () => {
    expect(at(30, { quiet: false })).toBe(CLOCK_REDRAW_MS);
    expect(at(30, { live: true })).toBe(QUIET_CLOCK_REDRAW_MS);
    expect(at(30, { live: true, liveClock: true })).toBe(CLOCK_REDRAW_MS);
  });
});

test('the resting live chrome sees delivery trouble and recovery immediately', () => {
  const live: NonNullable<Snapshot['live']> = {
    delivery: 'available', reconnecting: false, canCatchUp: false,
    driftSeconds: null, edgeSeconds: 20, windowStartSeconds: 0, edgeSource: 'playlist',
  };
  const last = { facts: snapshot({ live }), at: 1000 };
  const due = (change: Partial<typeof live>) => paceSnapshot(last, snapshot({ live: { ...live, ...change } }), 1250, QUIET_CLOCK_REDRAW_MS);
  expect(due({ edgeSeconds: 22 })).toBeNull();
  expect(due({ delivery: 'segment-delayed' })).not.toBeNull();
  expect(due({ reconnecting: true })).not.toBeNull();
  expect(due({ canCatchUp: true })).not.toBeNull();
  const recovering = { facts: snapshot({ live: { ...live, reconnecting: true } }), at: 1000 };
  expect(paceSnapshot(recovering, snapshot({ live }), 1250, QUIET_CLOCK_REDRAW_MS)).not.toBeNull();
});

test('a paused title\'s reports with the clock where it was draw nothing new', () => {
  const drawn = snapshot({ state: 'paused', position: 40, playable: [{ start: 40, end: 70 }] });
  expect(clockMoved(drawn, snapshot({ state: 'paused', position: 40, playable: [{ start: 40, end: 70 }] }))).toBe(false);
  expect(clockMoved(drawn, snapshot({ state: 'paused', position: 40, playable: [{ start: 40, end: 72 }] }))).toBe(true);
  expect(clockMoved(drawn, snapshot({ position: 41, playable: [{ start: 41, end: 70 }] }))).toBe(true);
  expect(clockMoved(null, drawn)).toBe(true);
});

test('the server\'s reason for no adaptive path reads as its own words, a bare code as a plain line', async () => {
  const { adaptiveUnavailableText } = await import('../src/widgets/player/present');
  expect(adaptiveUnavailableText(undefined)).toBe('');
  expect(adaptiveUnavailableText('  ')).toBe('');
  expect(adaptiveUnavailableText('The source has no regular keyframes')).toBe('The source has no regular keyframes');
  expect(adaptiveUnavailableText('keyframe_grid')).toBe("Automatic quality isn't available for this title");
});

test('the localized message comes before the reason code', async () => {
  const { adaptiveUnavailableText } = await import('../src/widgets/player/present');
  expect(adaptiveUnavailableText('keyframe_grid', 'Las calidades automáticas no están disponibles')).toBe('Las calidades automáticas no están disponibles');
});

test('the playing path\'s adaptiveUnavailable (Ether\'s contract: a code and a message on the selected path) reaches the menu', async () => {
  const { adaptiveUnavailableNote } = await import('../src/widgets/player/present');
  const plan = (path: Record<string, unknown>) => ({ selectedPathId: 'primary', paths: [{ id: 'other', adaptiveUnavailable: 'no_compatible_rungs', adaptiveUnavailableMessage: 'Not this one' },
    { id: 'primary', kind: 'remux', transport: 'hls', ...path }] }) as never;
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: 'shared_audio_unavailable', adaptiveUnavailableMessage: 'This title has no audio every quality can share.' })))
    .toBe('This title has no audio every quality can share.');
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: 'transcoding_disabled' }))).toBe("Automatic quality isn't available for this title");
  expect(adaptiveUnavailableNote(plan({ adaptive: true }))).toBe('');
  expect(adaptiveUnavailableNote(null)).toBe('');
});

test('adaptiveUnavailableNote reads the object Ether sends and the older string shape, never throwing', async () => {
  const { adaptiveUnavailableNote } = await import('../src/widgets/player/present');
  const plan = (path: Record<string, unknown>) => ({ selectedPathId: 'p', paths: [{ id: 'p', ...path }] }) as never;
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: { reason: 'original_selected', message: 'The selected original file plays at its source quality.' } })))
    .toBe('The selected original file plays at its source quality.');
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: { reason: 'keyframe_grid' } }))).toBe("Automatic quality isn't available for this title");
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: 'copy_alignment_unverified', adaptiveUnavailableMessage: 'Not yet aligned.' }))).toBe('Not yet aligned.');
  expect(adaptiveUnavailableNote(plan({ adaptiveUnavailable: { reason: 42 } }))).toBe('');
  expect(adaptiveUnavailableNote(plan({}))).toBe('');
});

test('a presented picture can advance through a buffering report and a live timeline jump', () => {
  const previous = snapshot({ position: 10 });
  const moving = snapshot({ state: 'buffering', waiting: true, videoPresented: true, position: 15.25 });
  expect(pictureProgress(previous, moving, -Infinity, 1000)).toBe(1000);
  expect(pictureProgress(moving, { ...moving }, 1000, 1250)).toBe(1000);
  expect(pictureProgress(previous, { ...moving, videoPresented: false }, 1000, 1250)).toBe(-Infinity);
});

test('a different session or an outstanding seek cannot provide startup progress', () => {
  const previous = snapshot({ position: 10 });
  const presented = snapshot({ position: 15, videoPresented: true });
  expect(pictureProgress(previous, { ...presented, sessionId: 'replacement' }, 1000, 1250)).toBe(-Infinity);
  expect(pictureProgress(previous, { ...presented, sourceGeneration: 2 }, 1000, 1250)).toBe(-Infinity);
  expect(pictureProgress(previous, { ...presented, seekGeneration: 2 }, 1000, 1250)).toBe(-Infinity);
  expect(pictureProgress({ ...previous, seekTarget: 15 }, presented, 1000, 1250)).toBe(-Infinity);
  expect(pictureProgress(previous, { ...presented, seekTarget: 15 }, 1000, 1250)).toBe(-Infinity);
});

describe('native transport clock ownership', () => {
  test('playback progress stays native while transport facts stay equal', () => {
    const first = snapshot({ position: 4, duration: 80 });
    expect(nativeClockMoved(first, snapshot({ position: 5, duration: 80, playable: [{ start: 0, end: 18 }] }), undefined)).toBe(false);
    expect(nativeClockMoved(first, snapshot({ position: 5, duration: 81 }), undefined)).toBe(true);
  });

  test('React updates when a skip action enters or leaves its range', () => {
    const markers = [{ kind: 'intro' as const, startSeconds: 10, endSeconds: 20 }];
    expect(nativeClockMoved(snapshot({ position: 9 }), snapshot({ position: 10 }), markers)).toBe(true);
    expect(nativeClockMoved(snapshot({ position: 10 }), snapshot({ position: 15 }), markers)).toBe(false);
    expect(nativeClockMoved(snapshot({ position: 15 }), snapshot({ position: 20 }), markers)).toBe(true);
  });

  test('React can still update an accessory after a paused seek', () => {
    const paused = snapshot({ state: 'paused', position: 15 });
    expect(nativeClockMoved(paused, { ...paused, position: 30 }, undefined)).toBe(true);
    expect(nativeClockMoved(paused, paused, undefined)).toBe(false);
  });

  test('Up Next still appears when playback crosses the fallback threshold', () => {
    const shown = snapshot({ duration: 180, position: 169.5 });
    const next = { ...shown, position: 170 };
    const options = { plan: { sessionId: 's', durationSeconds: 180 }, shown, countdownSeconds: 10 };
    expect(nativeClockMoved(shown, next, undefined, options)).toBe(true);
  });
});

test('native controls drop late events after replacing the source or the watch', () => {
  const plan = { sessionId: 'watch', sourceGeneration: 1 };
  expect(sameNativeControlsSource(plan, { session: 'watch', source: 1 })).toBe(true);
  expect(sameNativeControlsSource(plan, { session: 'watch', source: 0 })).toBe(false);
  expect(sameNativeControlsSource(plan, { session: 'other', source: 1 })).toBe(false);
  expect(sameNativeControlsSource(plan, { session: 'watch' })).toBe(false);
});

test('native controls update the React chapter selection only at a chapter boundary', () => {
  const chapters = [{ startSeconds: 0 }, { startSeconds: 10 }];
  expect(nativeClockMoved(snapshot({ position: 8 }), snapshot({ position: 9 }), undefined, undefined, chapters)).toBe(false);
  expect(nativeClockMoved(snapshot({ position: 9 }), snapshot({ position: 10 }), undefined, undefined, chapters)).toBe(true);
});

test('native live toolbars keep React menu data while only the rewind clock changes', () => {
  const base = {
    state: { NativePlayerControls: () => null },
    view: { position: 10, chapters: [] },
    opened: 'audio',
    live: { live: true, behind: 5, channelId: '3', window: { start: 0, edge: 30, seekable: true } },
  } as unknown as ControlProps;
  const next = { ...base, view: { ...base.view, position: 11 },
    live: { ...base.live, behind: 6, window: { ...base.live.window!, start: 1, edge: 31 } } };
  expect(sameControls(base, next)).toBe(true);
  expect(sameControls(base, { ...next, live: { ...next.live, behind: 0 } })).toBe(false);
  expect(sameControls(base, { ...next, live: { ...next.live, channelId: '4' } })).toBe(false);
});
