import { expect, test } from 'bun:test';
import { present } from '../src/widgets/player/present';
import { failedVersionSwitch, selectedRecoveryVersion, versionCanRecoverInSDR, versionRecoveryStage, versionStillLoading, versionSwitchOrigin, versionSwitchOutcome } from '../src/widgets/player/version-switch';

const plan = { sessionId: 'watch', sourceGeneration: 3, seekGeneration: 3, positionSeconds: 240,
  selectedVersionId: 'auto', playingVersionId: '1080p-release' };
const playing = { ...plan, seekTarget: null, waiting: false, position: 242, state: 'playing' } as const;

test('a pending version can hand its first-frame HDR refusal to recovery only after its source was admitted', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  const replacement = { ...plan, selectedVersionId: '4k', sourceGeneration: 4, seekGeneration: 4 };
  expect(versionCanRecoverInSDR(origin, replacement, '4k')).toBe(true);
  expect(versionCanRecoverInSDR(origin, plan, '4k')).toBe(false);
  expect(versionCanRecoverInSDR(origin, { ...replacement, sourceGeneration: 3 }, '4k')).toBe(false);
  expect(versionCanRecoverInSDR(origin, { ...replacement, sessionId: 'another' }, '4k')).toBe(false);
  expect(versionCanRecoverInSDR(origin, { ...replacement, sourceFailure: 'version_unavailable' }, '4k')).toBe(false);
});

test('an accepted request settles only after the selected release is ready on the current generations', () => {
  const replacement = { ...plan, selectedVersionId: '4k', sourceGeneration: 4, seekGeneration: 4 };
  const ready = { ...playing, sourceGeneration: 4, seekGeneration: 4 };
  expect(versionSwitchOutcome(replacement, playing, '4k', true).kind).toBe('waiting');
  expect(versionSwitchOutcome(replacement, { ...ready, videoPresented: false }, '4k', true).kind).toBe('waiting');
  expect(versionSwitchOutcome(replacement, ready, '4k', false).kind).toBe('waiting');
  expect(versionSwitchOutcome(replacement, { ...ready, videoPresented: true }, '4k', true).kind).toBe('ready');
  expect(versionSwitchOutcome(replacement, { ...ready, state: 'paused' }, '4k', true).kind).toBe('ready');
});

test('a picked version the server plays keeps loading past the limit; one it refused, lost or failed does not', () => {
  const picked = { ...plan, selectedVersionId: '4k', playingVersionId: '4k', sourceGeneration: 4, seekGeneration: 4 };
  const loading = { ...playing, sourceGeneration: 4, seekGeneration: 4, state: 'buffering', waiting: true, videoPresented: false } as const;
  expect(versionStillLoading(picked, loading, '4k', true)).toBe(true);
  // The player has not reported on the new source yet.
  expect(versionStillLoading(picked, playing, '4k', true)).toBe(true);
  expect(versionStillLoading(picked, null, '4k', true)).toBe(true);
  // No answer to the request, another release, a missing file, a decoder that gave up, an ended session, or a picture.
  expect(versionStillLoading(picked, loading, '4k', false)).toBe(false);
  expect(versionStillLoading(plan, playing, '4k', true)).toBe(false);
  expect(versionStillLoading({ ...picked, sourceFailure: 'version_unavailable' }, loading, '4k', true)).toBe(false);
  expect(versionStillLoading(picked, { ...loading, state: 'failed' }, '4k', true)).toBe(false);
  expect(versionStillLoading({ ...picked, state: 'ended' }, loading, '4k', true)).toBe(false);
  expect(versionStillLoading(picked, { ...loading, state: 'playing', waiting: false, videoPresented: true }, '4k', true)).toBe(false);
});

test('an acknowledged switch returning the old release is visible without restarting a healthy player', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  expect(versionSwitchOutcome(plan, playing, '4k', false).kind).toBe('waiting');
  expect(versionSwitchOutcome(plan, playing, '4k', true).kind).toBe('different');
  expect(failedVersionSwitch(origin, plan, playing, false, 'different_release', '4k')).toEqual({ kind: 'keep' });
});

test('an unavailable outgoing release can still be replaced', () => {
  const unavailable = { ...plan, sourceFailure: 'version_unavailable' } as const;
  expect(versionSwitchOutcome(unavailable, playing, '4k', false).kind).toBe('waiting');
  expect(versionSwitchOutcome({ ...unavailable, selectedVersionId: '4k' }, playing, '4k', true).kind).toBe('unavailable');
});

test('a failed replacement restores the outgoing seek and pause, ignoring the new source clock', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  const replacement = { ...plan, selectedVersionId: '4k', playingVersionId: '4k', sourceGeneration: 4, seekGeneration: 5 };
  const failure = { kind: 'decoder', message: 'Decoder unavailable', recoverable: false } as const;
  const failed = { ...playing, state: 'failed', failure, position: 0, sourceGeneration: 4, seekGeneration: 5 } as const;
  expect(versionSwitchOutcome(replacement, failed, '4k', true)).toEqual({ kind: 'failed', failure });
  expect(failedVersionSwitch(origin, replacement, failed, true, undefined, '4k', { ...playing, seekTarget: 300 })).toEqual({
    kind: 'restart', position: 300, versionId: '1080p-release', paused: true,
  });
});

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
  expect(failedVersionSwitch(origin, plan, { ...playing, position: 244 }, false, 'feature_unavailable')).toEqual({ kind: 'keep' });
  expect(failedVersionSwitch(origin, plan, { ...playing, position: 244 })).toMatchObject({ kind: 'restart', position: 244 });
  expect(failedVersionSwitch(origin, { ...plan, sourceGeneration: 4, selectedVersionId: '4k' }, playing)).toEqual({ kind: 'superseded' });
  expect(failedVersionSwitch(origin, { ...plan, sessionId: 'another' }, playing)).toEqual({ kind: 'superseded' });
});

test('a strict refusal keeps a release still advancing and restores a stalled one', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  expect(failedVersionSwitch(origin, plan, { ...playing, position: 244 }, false, 'version_unavailable')).toEqual({ kind: 'keep' });
  expect(failedVersionSwitch(origin, plan, playing, false, 'version_unavailable')).toMatchObject({ kind: 'restart', position: 242 });
});

test('an unknown origin keeps an advancing stream even if the switch times out', () => {
  const auto = { id: 'auto', label: 'Auto · now 1080p', recommended: true, availability: 'instant' } as const;
  const missing = { ...plan, playingVersionId: null, versions: [auto] };
  const origin = versionSwitchOrigin(missing, playing, false);
  expect(origin.versionId).toBeUndefined();
  expect(failedVersionSwitch(origin, missing, { ...playing, position: 244 })).toEqual({ kind: 'keep' });
  expect(versionSwitchOrigin({ ...missing, playingVersionId: auto.id }, playing, false).versionId).toBeUndefined();
});

test('an unknown origin restarts on Auto at the held clock when the outgoing stream stalls', () => {
  const missing = { ...plan, playingVersionId: null };
  const origin = versionSwitchOrigin(missing, playing, false);
  expect(failedVersionSwitch(origin, missing, { ...playing, state: 'buffering', waiting: true, position: 243 }))
    .toEqual({ kind: 'restart', versionId: null, position: 243, paused: false });
});

test('an unknown origin preserves an in-flight seek and pause when the replacement fails at zero', () => {
  const missing = { ...plan, playingVersionId: null };
  const origin = versionSwitchOrigin(missing, { ...playing, seekTarget: 300, state: 'paused' }, true);
  const refused = { ...missing, sourceGeneration: 4, sourceFailure: 'version_unavailable' } as const;
  expect(failedVersionSwitch(origin, refused, { ...playing, sourceGeneration: 4, position: 0, state: 'buffering' }))
    .toEqual({ kind: 'restart', versionId: null, position: 300, paused: true });
});
test('an exact handle needs no picker row, and a legacy explicit row can still be reopened', () => {
  const row = { id: 'explicit', label: 'HDR10 Blu-ray', recommended: false, availability: 'cached' } as const;
  expect(versionSwitchOrigin({ ...plan, versions: [] }, playing, false).versionId).toBe('1080p-release');
  expect(versionSwitchOrigin({ ...plan, selectedVersionId: row.id, playingVersionId: undefined, versions: [row] }, playing, false).versionId)
    .toBe(row.id);
  expect(versionSwitchOrigin({ ...plan, selectedVersionId: row.id, playingVersionId: null, versions: [row] }, playing, false).versionId)
    .toBeUndefined();
});

test('the player clock keeps the rollback cursor before a replacement plan arrives', () => {
  expect(present(null, null, undefined, { position: 242, duration: 960 }))
    .toMatchObject({ position: 242, duration: 960 });
});

test('a refused switch preserves a deliberate pause on the outgoing frame', () => {
  const paused = { ...playing, state: 'paused', videoPresented: true } as const;
  const origin = versionSwitchOrigin(plan, paused, true);
  expect(failedVersionSwitch(origin, plan, paused, true, 'version_unavailable', '4k')).toEqual({ kind: 'keep' });
  expect(failedVersionSwitch(origin, plan, { ...paused, seekTarget: 300 }, true, 'version_unavailable', '4k'))
    .toMatchObject({ kind: 'restart', position: 300, paused: true });
});

test('a stale advancing snapshot cannot keep an ended, unpresented, or replaced release', () => {
  const origin = versionSwitchOrigin(plan, playing, false);
  const advancing = { ...playing, position: 244 };
  expect(failedVersionSwitch(origin, { ...plan, state: 'ended' }, advancing, false, 'version_unavailable', '4k').kind).toBe('restart');
  expect(failedVersionSwitch(origin, plan, { ...advancing, videoPresented: false }, false, 'version_unavailable', '4k').kind).toBe('restart');
  expect(failedVersionSwitch(origin, { ...plan, playingVersionId: 'other' }, advancing, false, 'version_unavailable', '4k'))
    .toMatchObject({ kind: 'restart', position: 242, versionId: '1080p-release' });
});


test('recovery offers Auto only for an explicit selection', () => {
  const versions = [
    { id: 'opaque-auto', label: 'Auto · now 1080p', recommended: true, availability: 'instant' },
    { id: 'pinned', label: '4K Blu-ray', recommended: false, availability: 'cached' },
  ] as const;
  const selected = { selectedVersionId: 'pinned', versions: [...versions] };
  expect(selectedRecoveryVersion(selected)).toBe('pinned');
  expect(selectedRecoveryVersion(selected, { versionId: null })).toBeUndefined();
  expect(selectedRecoveryVersion({ ...selected, selectedVersionId: 'opaque-auto' })).toBeUndefined();
  expect(selectedRecoveryVersion(null, { versionId: 'pinned' })).toBe('pinned');
});

test('server preparation pauses version recovery and an arriving plan starts a fresh picture budget', () => {
  const request = versionRecoveryStage('starting', 0, '');
  expect(request).not.toBeNull();
  expect(versionRecoveryStage('preparing', 0, '')).toBeNull();
  expect(versionRecoveryStage('failed', 1, '')).toBeNull();
  expect(versionRecoveryStage('failed', 12, 'old')).toBeNull();
  const picture = versionRecoveryStage('playing', 0, 'replacement');
  expect(picture).not.toBeNull();
  expect(picture).not.toBe(request);
  expect(versionRecoveryStage('playing', 0, 'another-replacement')).not.toBe(picture);
});

test('a switch to Auto settles when Ether reports the resolved release as selected', () => {
  const resolved = {
    ...plan, selectedVersionId: '1080p-release',
    versions: [
      { id: 'auto', label: 'Auto · now 1080p WEB-DL', availability: 'instant', recommended: true },
      { id: '1080p-release', label: '1080p WEB-DL', availability: 'instant', recommended: false },
    ],
  } as const;
  const active = { ...resolved, versions: [...resolved.versions] };
  expect(versionSwitchOutcome(active, playing, 'auto', true).kind).toBe('ready');
  expect(versionSwitchOutcome(active, playing, '1080p-release', true).kind).toBe('different');
  expect(versionSwitchOrigin(active, playing, false).versionId).toBe('1080p-release');
});
