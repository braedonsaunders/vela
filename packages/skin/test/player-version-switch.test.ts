import { expect, test } from 'bun:test';
import { failedVersionSwitch, versionSwitchOrigin } from '../src/widgets/player/version-switch';

const plan = { sessionId: 'watch', sourceGeneration: 3, seekGeneration: 3, positionSeconds: 240,
  selectedVersionId: 'auto', playingVersionId: '1080p-release' };
const playing = { ...plan, seekTarget: null, waiting: false, position: 242, state: 'playing' } as const;

test('a refused switch restarts the actual release at the last position if playback stalls', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  expect(failedVersionSwitch(origin, plan, { ...playing, state: 'buffering', waiting: true })).toEqual({
    kind: 'restart', versionId: '1080p-release', position: 242, paused: false,
  });
});

test('an unavailable replacement preserves an unfinished seek and intentional pause', () => {
  const origin = versionSwitchOrigin(plan, { ...playing, seekTarget: 719, state: 'paused' }, true);
  expect(failedVersionSwitch(origin, { ...plan, sourceGeneration: 4, sourceFailure: 'version_unavailable' },
    { ...playing, state: 'buffering', sourceGeneration: 4, position: 0 })).toEqual({
    kind: 'restart', versionId: '1080p-release', position: 719, paused: true,
  });
});

test('a failed reply does not interrupt confirmed playback or overwrite a newer source', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  expect(failedVersionSwitch(origin, plan, { ...playing, position: 244 }, false, true)).toEqual({ kind: 'keep' });
  expect(failedVersionSwitch(origin, plan, { ...playing, position: 244 })).toMatchObject({ kind: 'restart', position: 244 });
  expect(failedVersionSwitch(origin, { ...plan, sourceGeneration: 4, selectedVersionId: '4k' }, playing)).toEqual({ kind: 'superseded' });
  expect(failedVersionSwitch(origin, { ...plan, sessionId: 'another' }, playing)).toEqual({ kind: 'superseded' });
});
