import { expect, test } from 'bun:test';
import type { PlaybackPlan, Snapshot } from '@vela/player-api';
import { barFacts, fitBarFacts } from '../src/widgets/player/bar-facts';
import { present } from '../src/widgets/player/present';

const identity = { sessionId: 'session', sourceGeneration: 2, seekGeneration: 3 };
const plan: PlaybackPlan = {
  ...identity, revision: 1, titleId: 'film', state: 'ready', positionSeconds: 0, durationSeconds: 180,
  selectedPathId: 'direct', paths: [], audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null,
  chapters: [], fallback: { state: 'unsupported' },
};
const snapshot = (facts: Partial<Snapshot> = {}): Snapshot => ({
  ...identity, state: 'playing', sourceId: 'direct', strategy: 'direct', video: null,
  capabilities: { pip: false, fullscreen: false, audioSwitch: false }, ...facts,
} as Snapshot);

test('delivery uses the matching snapshot strategy', () => {
  for (const [kind, label] of [['direct', 'Direct Play'], ['remux', 'Remux'], ['transcode', 'Transcode']] as const) {
    expect(barFacts(plan, snapshot({ strategy: kind }))).toEqual({ delivery: { kind, label }, output: [] });
  }
  expect(barFacts(plan, snapshot({ strategy: null }))).toEqual({ output: [] });
});

test('nothing is reported before a snapshot for this session, source and seek', () => {
  const empty = { output: [] };
  expect(barFacts(plan, null)).toEqual(empty);
  expect(barFacts(null, snapshot())).toEqual(empty);
  expect(barFacts(plan, snapshot({ sessionId: 'other' }))).toEqual(empty);
  expect(barFacts(plan, snapshot({ sourceGeneration: 1 }))).toEqual(empty);
  expect(barFacts(plan, snapshot({ seekGeneration: 2 }))).toEqual(empty);
});

test('an unavailable source reports no facts from the last snapshot', () => {
  const failed: PlaybackPlan = { ...plan, sourceFailure: 'version_unavailable' };
  const full = snapshot({
    video: { width: 1280, height: 720, codec: 'hevc', dynamicRange: 'hdr10' },
    format: {
      video: null, videoOut: { range: 'hdr10' }, audio: null, audioOut: { delivery: 'passthrough', immersive: 'atmos' },
    },
  } as Partial<Snapshot>);
  expect(barFacts(plan, full).output).toHaveLength(3);
  expect(barFacts(failed, full)).toEqual({ output: [] });
});

test('decoded size ignores orientation and preserves intermediate rasters', () => {
  for (const [width, height, label] of [
    [1440, 1080, '1080p'], [1280, 1080, '1080p'], [1400, 1050, '1080p'], [960, 720, '720p'],
    [3840, 2160, '4K'], [2560, 1440, '1440p'], [1920, 1080, '1080p'], [1280, 720, '720p'],
    [3840, 1600, '4K'], [2560, 1080, '1440p'], [1920, 800, '1080p'], [1280, 540, '720p'],
    [2880, 2160, '4K'], [1920, 1440, '1440p'],
    [852, 362, '480p'], [854, 480, '480p'], [720, 480, '480p'], [720, 576, '576p'],
    [1024, 576, '576p'], [960, 540, '540p'], [640, 360, '360p'], [640, 480, '480p'],
    [362, 852, '480p'], [480, 640, '480p'], [576, 720, '576p'], [360, 640, '360p'],
    [1080, 1920, '1080p'], [1600, 900, '900p'], [1280, 960, '960p'], [1920, 1200, '1200p'], [2560, 1600, '1600p'],
  ] as const) {
    expect(barFacts(plan, snapshot({ video: { width, height, codec: 'h264', dynamicRange: null } })).output)
      .toEqual([{ kind: 'resolution', label }]);
  }
  expect(barFacts(plan, snapshot({ video: { width: 0, height: 0, codec: '', dynamicRange: null } })).output)
    .toEqual([]);
});

test('Playback info and bar facts agree on reported scope, ultrawide, 4:3, portrait and intermediate sizes', () => {
  for (const [width, height, label] of [
    [852, 362, '480p'], [1920, 800, '1080p'], [3840, 1600, '4K'], [2560, 1080, '1440p'],
    [1440, 1080, '1080p'], [1400, 1050, '1080p'], [960, 720, '720p'],
    [1080, 1920, '1080p'], [900, 1600, '900p'],
    [1600, 900, '900p'], [1280, 960, '960p'], [1920, 1200, '1200p'], [2560, 1600, '1600p'],
  ] as const) {
    const view = present(plan, snapshot({ video: { width, height, codec: 'h264', dynamicRange: null } }));
    expect(view.stats.resolution).toBe(label);
    expect(view.facts.output).toEqual([{ kind: 'resolution', label }]);
  }
});

test('a source range and display-mode size do not stand in for delivered format', () => {
  const video = { width: 1280, height: 720, codec: 'hevc', dynamicRange: 'hdr10' } as const;
  const format = { video: { codec: 'hevc', range: 'dv' }, videoOut: null, audio: null, audioOut: null } as const;
  expect(barFacts(plan, snapshot({ video, format })).output).toEqual([{ kind: 'resolution', label: '720p' }]);
  expect(barFacts(plan, snapshot({
    format: { ...format, videoOut: { range: 'sdr', width: 3840, height: 2160, toneMapped: true } },
  })).output).toEqual([]);
  expect(barFacts(plan, snapshot({
    video, format: { ...format, videoOut: { range: 'hdr10', dvConversion: 'base-layer' } },
  })).output).toEqual([{ kind: 'resolution', label: '720p' }, { kind: 'range', label: 'HDR10' }]);
});

test('immersive badges require reported immersive output', () => {
  const format = {
    video: null, videoOut: null, audio: { codec: 'truehd', immersive: 'atmos' }, audioOut: { delivery: 'decoded' },
  } as const;
  expect(barFacts(plan, snapshot({ format })).output).toEqual([]);
  expect(barFacts(plan, snapshot({ format: { ...format, audioOut: { delivery: 'passthrough', immersive: 'atmos' } } })).output)
    .toEqual([{ kind: 'audio', label: 'Dolby Atmos' }]);
  expect(barFacts(plan, snapshot({ format: { ...format, audioOut: { delivery: 'passthrough', immersive: 'dtsx' } } })).output)
    .toEqual([{ kind: 'audio', label: 'DTS:X' }]);
});

test('whole chips fit in priority order with the delivery tag always retained', () => {
  const widths = [60, 32, 44, 22];
  expect(fitBarFacts(widths, 176, 6)).toBe(4);
  expect(fitBarFacts(widths, 175, 6)).toBe(3);
  expect(fitBarFacts(widths, 147, 6)).toBe(2);
  expect(fitBarFacts(widths, 98, 6)).toBe(2);
  expect(fitBarFacts(widths, 97, 6)).toBe(1);
  expect(fitBarFacts(widths, 0, 6)).toBe(1);
  expect(fitBarFacts([], 100, 6)).toBe(0);
});

test('four short-title chips fit the measured phone and desktop lanes', () => {
  // The 400px bar reserves two 16px gutters, Back and Info (46px and 44px), and two 14px gaps.
  // The 1440px bar has 40px gutters and 20px gaps. The chip widths include their padding.
  const widths = [73, 37, 45, 79];
  expect(fitBarFacts(widths, 250, 5)).toBe(4);
  expect(fitBarFacts(widths, 1230, 5)).toBe(4);
  expect(fitBarFacts(widths, 90, 5)).toBe(1);
});

test('without delivery the first output chip must also fit', () => {
  expect(fitBarFacts([55, 23], 54, 5, false)).toBe(0);
  expect(fitBarFacts([55, 23], 55, 5, false)).toBe(1);
  expect(fitBarFacts([55, 23], 83, 5, false)).toBe(2);
});

test('clock ticks and repeated native reports preserve bar facts until an output changes', () => {
  const video = { width: 1280, height: 720, codec: 'h264', dynamicRange: null };
  const first = present(plan, snapshot({ position: 1, video }));
  const second = present(plan, snapshot({ position: 2, video: { ...video } }));
  expect(second.facts).toBe(first.facts);
  expect(present(plan, snapshot({ video: { ...video, height: 480, width: 854 } })).facts).not.toBe(first.facts);
});
