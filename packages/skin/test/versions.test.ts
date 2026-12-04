import { expect, test } from 'bun:test';
import type { VersionItem } from '@vela/core';
import { convertedFrom, playingElsewhere, preparingRetry, selectedVersion, titleVersionArg, versionAvailability, versionBadge, versionChips, versionLabel, versionMenuChips, versionMenuGroups, versionRowStatus, versionSheetEntry, versionSheetFacts, versionSummary } from '../src/widgets/versions';

const version: VersionItem = {
  id: 'v1', label: '4K Dolby Vision Remux', recommended: true, remembered: true, pinned: true,
  resolution: '4K', dynamicRange: 'dv', videoCodec: 'hevc',
  audio: { codec: 'truehd', channels: '7.1', atmos: true }, source: 'Remux', edition: 'Director’s Cut',
  languages: ['English'], sizeBytes: 67_800_000_000, availability: 'fetch',
};

test('version presentation applies badge priority and tidy, de-duplicated chips', () => {
  expect(versionBadge(version)).toBe('Your choice');
  expect(versionBadge({ ...version, remembered: undefined })).toBe('Pinned by owner');
  expect(versionBadge({ ...version, remembered: undefined, pinned: undefined })).toBe('Recommended');
  expect(versionChips(version)).toEqual(['4K', 'Dolby Vision', 'HEVC', 'Dolby Atmos', 'TrueHD', '7.1', 'Remux', 'Director’s Cut', 'English', '63.1 GB']);
  expect(versionMenuChips(version)).toEqual(['Your choice', '4K', 'Dolby Vision', 'Dolby Atmos', '63.1 GB']);
  expect(versionAvailability(version)).toBe('May take a moment to prepare');
});

test('quality menu groups originals before converted options', () => {
  const groups = versionMenuGroups([version], [{ id: '720p' }, { id: '480p' }]);
  expect(groups.versions.map(item => item.id)).toEqual(['v1']);
  expect(groups.converted.map(item => item.id)).toEqual(['720p', '480p']);
});

test('version preparation gives the server one retry inside the total time budget', () => {
  expect(preparingRetry('version_preparing', { afterSeconds: 2, maxAttempts: 3 }, 1, 5_000)).toBe(2);
  expect(preparingRetry('version_preparing', { afterSeconds: 2 }, 2, 5_000)).toBeNull();
  expect(preparingRetry('version_preparing', { afterSeconds: 2 }, 1, 2_999)).toBeNull();
  expect(preparingRetry('version_preparing', { allowed: false }, 1, 8_000)).toBeNull();
  expect(preparingRetry('version_unavailable', { afterSeconds: 2 }, 1, 8_000)).toBeNull();
});

const auto: VersionItem = { id: 'auto-id', label: 'Auto', recommended: true, availability: 'instant' };
const top: VersionItem = { ...version, id: 'v4k', label: '4K Dolby Vision Remux · TrueHD Atmos 7.1', availability: 'instant' };
const web: VersionItem = { id: 'v1080', label: '1080p WEB-DL · DD+ 5.1', recommended: false, availability: 'cached' };

test('Versions opens on the current usable row or falls back to Auto', () => {
  const unavailable = { ...top, availability: 'unavailable' } as const;
  expect(versionSheetEntry([auto, top, web], web.id)).toBe(web.id);
  expect(versionSheetEntry([auto, top], undefined)).toBe(auto.id);
  expect(versionSheetEntry([auto, unavailable], unavailable.id)).toBe(auto.id);
  expect(versionSheetEntry([unavailable], unavailable.id)).toBeUndefined();
});

test('title action summaries use short quality facts and fall back to the version label', () => {
  expect(versionSummary(top)).toBe('4K DV');
  expect(versionSummary(auto)).toBe('Auto');
  expect(versionSummary({ ...top, resolution: undefined, dynamicRange: undefined })).toBe('4K Dolby Vision Remux');
});

test('a server naming Auto as playing selects the Auto row, and conversions are from the current version', () => {
  const versions = [auto, top, web];
  expect(selectedVersion(versions, 'auto-id')?.label).toBe('Auto');
  expect(convertedFrom(versions, 'auto-id')).toBe('');
  expect(convertedFrom(versions, 'v1080')).toBe('1080p WEB-DL');
  // The top release sent as its own row beside Auto stays a row of its own and can be named.
  expect(versionMenuGroups(versions, []).versions.map(item => item.id)).toEqual(['auto-id', 'v4k', 'v1080']);
  expect(convertedFrom(versions, 'v4k')).toBe('4K Dolby Vision Remux');
  expect(selectedVersion(versions, 'gone')).toBeUndefined();
  expect(convertedFrom(versions, undefined)).toBe('');
});

test('the release playing is marked on its row, also when Auto is the choice', () => {
  expect(versionRowStatus(top, 'v4k')).toBe('Playing now');
  expect(versionRowStatus(auto, 'v4k')).toBe('Source available');
  expect(versionRowStatus(web, undefined)).toBe('Source cached');
  expect(versionAvailability({ ...top, availability: 'unavailable', note: 'This device cannot play this version.' })).toBe('This device cannot play this version.');
  expect(versionAvailability({ ...web, sourceAvailability: 'cached', availability: 'fetch', deliveryEligibility: 'unknown' }))
    .toBe('Source cached · Playback unverified on this device');
  expect(versionAvailability({ ...top, deliveryEligibility: 'eligible' })).toBe('Ready');
  expect(versionAvailability({ ...top, availability: 'unavailable', deliveryEligibility: 'ineligible', unavailableReason: 'no_compatible_path' }))
    .toBe('This server has no way to play this version on this device.');
});

test('a playing release the menu does not list is named under the rows', () => {
  const versions = [auto, top, web];
  expect(playingElsewhere(versions, 'v4k', top.label)).toBe('');
  expect(playingElsewhere(versions, null, '720p HDTV · AAC 2.0')).toBe('Playing 720p HDTV · AAC 2.0');
  expect(playingElsewhere(versions, 'gone', '720p HDTV')).toBe('Playing 720p HDTV');
  expect(playingElsewhere(versions, undefined, '')).toBe('');
});

test('conversions are named from the release actually playing, Auto\'s pick included', () => {
  expect(convertedFrom([auto, top, web], 'auto-id', '1080p WEB-DL · DD+ 5.1 · 4.2 GB')).toBe('1080p WEB-DL');
  expect(convertedFrom([auto, top, web], 'v4k', '1080p WEB-DL · DD+ 5.1')).toBe('1080p WEB-DL');
  expect(convertedFrom([auto, top, web], 'v4k', '')).toBe('4K Dolby Vision Remux');
});

test('a version size chip counts as the server label does, so it never contradicts the title', () => {
  const base = { id: 'v', label: '', kind: 'original', resolution: '1080p', availability: 'fetch' } as unknown as Parameters<typeof versionChips>[0];
  // Ether's labels read "7.3 GB" and "11.7 GB" for these files.
  expect(versionChips({ ...base, sizeBytes: 7_838_000_000 } as never)).toContain('7.3 GB');
  expect(versionChips({ ...base, sizeBytes: 12_560_000_000 } as never)).toContain('11.7 GB');
  expect(versionChips({ ...base, sizeBytes: 150 * 1024 ** 3 } as never)).toContain('150 GB');
});

test('the Versions sheet preserves the server label with each size fact shown once', () => {
  expect(versionLabel({ ...top, label: 'SD · 9.4 GB · AndreMor · 9.4 GB' })).toBe('SD · 9.4 GB · AndreMor');
  expect(versionLabel({ ...top, label: '4K · 10 GB · 1080p · 2 GB · 10.0 gb' })).toBe('4K · 10 GB · 1080p · 2 GB');
  expect(versionLabel(top)).toBe(top.label);
});

test('same-quality version slots show published technical facts in both pickers', () => {
  const placeholder = { ...version, label: 'Same-quality version 1' };
  expect(versionLabel(placeholder)).toBe('4K Dolby Vision Remux · TrueHD 7.1');
  expect(versionSheetFacts(placeholder).name).toBe('4K Dolby Vision Remux · TrueHD 7.1');
  expect(versionLabel({ ...placeholder, dynamicRange: undefined, audio: undefined, source: undefined }))
    .toBe('4K · Alternative 1');
});

test('title rows keep version labels and fill in missing technical facts and release names', () => {
  const dvd = { ...top, label: 'DVD · SD · 9.4 GB · 9.4 GB', resolution: 'SD' as const, source: 'DVD' as const };
  expect(versionSheetFacts({ ...dvd, releaseName: 'Shrek.2.DVD' })).toEqual({
    name: 'DVD · SD · 9.4 GB', facts: '', release: 'Shrek.2.DVD',
  });
  expect(versionSheetFacts({ ...top, label: 'Collector’s Edition' })).toEqual({
    name: 'Collector’s Edition', facts: 'Remux · 4K · 63.1 GB', release: '',
  });
  expect(versionSheetFacts(auto)).toEqual({ name: 'Auto', facts: '', release: '' });
});

test('a title choice is carried into Play, Restart and Disc menu without touching explicit requests', () => {
  expect(titleVersionArg('title-1', top, 'play', 'title-1')).toBe('title-1||||v4k');
  expect(titleVersionArg('title-1', top, 'play', 'title-1||audio|0')).toBe('title-1||audio|0|v4k');
  expect(titleVersionArg('title-1', auto, 'play', 'title-1')).toBe('title-1');
  expect(titleVersionArg('title-1', { ...auto, label: 'Auto · 1080p Blu-ray' }, 'play', 'title-1||audio|0')).toBe('title-1||audio|0');
  expect(titleVersionArg('title-1', { ...top, recommended: true }, 'play', 'title-1')).toBe('title-1||||v4k');
  const disc = { ...top, disc: { format: 'bluray', menus: 'scene' } } as const;
  expect(titleVersionArg('title-1', disc, 'openDiscMenu', 'title-1')).toBe('title-1|v4k');
  expect(titleVersionArg('title-1', auto, 'openDiscMenu', 'title-1')).toBe('title-1');
  expect(titleVersionArg('title-1', { ...disc, disc: { ...disc.disc, menus: 'none' } }, 'openDiscMenu', 'title-1')).toBe('title-1');
  expect(titleVersionArg('title-1', top, 'openDiscMenu', 'title-1|other')).toBe('title-1|other');
  expect(titleVersionArg('title-1', top, 'play', 'title-1||||other')).toBe('title-1||||other');
  expect(titleVersionArg('title-1', top, 'play', 'episode-1')).toBe('episode-1');
  expect(titleVersionArg('title-1', undefined, 'play', 'title-1')).toBe('title-1');
});
