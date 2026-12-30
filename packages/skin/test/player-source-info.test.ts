import { expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/player-api';
import { jellyfinVersion } from '../../core/src/adapter/jellyfin/media';
import { plexVersion } from '../../core/src/adapter/plex/media';
import { playbackSourceInfo } from '../src/widgets/player/present';

const original: PlaybackPlan['paths'][number] = {
  id: 'direct', kind: 'direct', original: true, transport: 'file', readiness: 'ready',
  mimeType: 'video/x-matroska', url: '', qualities: [], boundaries: [],
};

function plan(overrides: Partial<PlaybackPlan> = {}): PlaybackPlan {
  return {
    sessionId: 'session', revision: 1, sourceGeneration: 0, seekGeneration: 0,
    paths: [original], selectedPathId: original.id, state: 'ready', positionSeconds: 0,
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
    fallback: { state: 'unsupported' }, ...overrides,
  };
}

test('Ether reports the playing release instead of the Auto selection and prefers the active path name', () => {
  const p = plan({
    selectedVersionId: 'auto', playingVersionId: 'release', playingLabel: '4K HDR10+ theatrical',
    versions: [
      { id: 'auto', label: 'Auto', availability: 'instant', recommended: true },
      { id: 'release', label: 'Index row', availability: 'instant', recommended: false,
        releaseName: 'Version release', source: 'WEB-DL', edition: 'Theatrical', resolution: '4K',
        dynamicRange: 'hdr10+', videoCodec: 'hevc', sizeBytes: 8 * 1024 ** 3 },
    ],
    paths: [{ ...original, releaseName: 'Resolved release' }],
  });

  expect(playbackSourceInfo(p)).toEqual({
    label: '4K HDR10+ theatrical', releaseName: 'Resolved release',
    details: 'HEVC · WEB-DL · 8.0 GB', delivery: 'Original file',
  });
  expect(playbackSourceInfo({ ...p, paths: [original] })?.releaseName).toBe('Version release');
  expect(playbackSourceInfo({ ...p, playingVersionId: null, paths: [original] })).toMatchObject({
    label: '4K HDR10+ theatrical', releaseName: '', details: '',
  });
  expect(playbackSourceInfo(plan())).toBeUndefined();
});

test('Ether release names follow the latest selected path across a version switch and failover', () => {
  const previous = { ...original, releaseName: 'First.mkv' };
  const switched = { ...original, id: 'second', releaseName: 'Second.mkv' };
  const failover = { ...original, id: 'recovery', releaseName: 'Failover.mkv' };
  const versions: NonNullable<PlaybackPlan['versions']> = [
    { id: 'first', label: 'First version', releaseName: 'First row', recommended: true, availability: 'instant' },
    { id: 'second', label: 'Second version', releaseName: 'Second row', recommended: false, availability: 'instant' },
    { id: 'backup', label: 'Backup version', releaseName: 'Backup row', recommended: false, availability: 'cached' },
  ];
  const initial = plan({ selectedVersionId: 'first', playingVersionId: 'first', versions, paths: [previous] });
  const next = {
    ...initial, revision: 2, sourceGeneration: 1, selectedVersionId: 'second', playingVersionId: 'second',
    selectedPathId: switched.id, paths: [previous, switched],
  };
  const recovered = {
    ...next, revision: 3, sourceGeneration: 2, playingVersionId: 'backup', selectedPathId: failover.id,
    paths: [switched, failover],
  };

  expect(playbackSourceInfo(initial)?.releaseName).toBe('First.mkv');
  expect(playbackSourceInfo(next, previous)).toMatchObject({ label: 'Second version', releaseName: 'Second.mkv' });
  expect(playbackSourceInfo(recovered, switched)).toMatchObject({ label: 'Backup version', releaseName: 'Failover.mkv' });
  expect(playbackSourceInfo({ ...recovered, paths: [switched, { ...failover, releaseName: undefined }] }, switched)?.releaseName)
    .toBe('Backup row');
});

test('Playback info trims the source origin and shows it alongside the release name', () => {
  const p = plan({ sourceOrigin: '  Network share  ', paths: [{ ...original, releaseName: ' Feature.mkv ' }] });
  expect(playbackSourceInfo(p)).toMatchObject({ sourceOrigin: 'Network share', releaseName: 'Feature.mkv' });
  expect(playbackSourceInfo(plan({ sourceOrigin: 'Local file' }))?.sourceOrigin).toBe('Local file');
});

test('Playback info omits missing, blank and duplicate source origins', () => {
  for (const sourceOrigin of [undefined, '', '  ', ' Feature.mkv ']) {
    const p = plan({ sourceOrigin, paths: [{ ...original, releaseName: 'Feature.mkv' }] });
    const source = playbackSourceInfo(p);
    expect(source?.releaseName).toBe('Feature.mkv');
    expect(source).not.toHaveProperty('sourceOrigin');
  }
});

test('Playback info uses only the latest plan for the source origin', () => {
  const initial = plan({ playingLabel: '1080p', sourceOrigin: 'Cloud storage' });
  const switched = { ...initial, revision: 2, sourceGeneration: 1, sourceOrigin: 'Network share' };
  const failedOver = { ...switched, revision: 3, sourceOrigin: 'Cloud' };
  const replacement = { ...failedOver, revision: 4, sourceGeneration: 2, sourceOrigin: undefined };

  expect(playbackSourceInfo(initial)?.sourceOrigin).toBe('Cloud storage');
  expect(playbackSourceInfo(switched)?.sourceOrigin).toBe('Network share');
  expect(playbackSourceInfo(failedOver)?.sourceOrigin).toBe('Cloud');
  expect(playbackSourceInfo(replacement)?.sourceOrigin).toBeUndefined();
});

test('Plex keeps server directories private and names a remux independently of its source edition', () => {
  const version = plexVersion({
    id: 42, videoResolution: '1080', videoCodec: 'hevc',
    Part: [{ file: 'D:\\Private\\Movies\\Feature.mkv', size: 2 * 1024 ** 3 }],
  }, 0, 'Extended');
  const path = {
    ...original, kind: 'remux' as const, original: false, transport: 'hls' as const,
    quality: { width: 1920, height: 1080, bitrate: 4_000_000, codec: 'hevc' as const },
  };
  const p = plan({ selectedVersionId: version.id, versions: [version], paths: [path] });

  expect(playbackSourceInfo(p)).toEqual({
    label: '1080p HEVC', releaseName: 'Feature.mkv', details: 'Extended · 2.0 GB',
    delivery: 'Remux · 1080p · HEVC · 4 Mbps',
  });
  // A restart at a smaller size can still name the size announced first.
  expect(playbackSourceInfo(p, path, { resolution: '720p', video: 'HEVC' })?.delivery).toBe('Remux · 720p · HEVC · 4 Mbps');
  expect(plexVersion({ Part: [{ file: '/media/Part1.mkv' }, { file: '/media/Part2.mkv' }] }, 0).releaseName)
    .toBeUndefined();
});

test('Jellyfin and Emby keep source HDR distinct from decoded conversion quality', () => {
  const version = jellyfinVersion({
    Id: 'file', Name: 'Cinema', Path: '/library/films/Feature.mkv', Size: 16 * 1024 ** 3,
    MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'hevc', Width: 3840, Height: 1600, ColorTransfer: 'smpte2084' }],
  });
  const path = { ...original, kind: 'transcode' as const, original: false, transport: 'hls' as const };
  const p = plan({ selectedVersionId: 'file', versions: [version!], paths: [path] });

  expect(playbackSourceInfo(p, path, { resolution: '720p', video: 'H.264 · SDR' })).toEqual({
    label: 'Cinema', releaseName: 'Feature.mkv', details: '4K · HEVC · HDR10 · 16.0 GB',
    delivery: 'Transcode · 720p · H.264 · SDR',
  });
  expect(jellyfinVersion({ Id: 'bare' })).toBeUndefined();
  expect(jellyfinVersion({ Id: 'remote', Name: 'Cinema', Path: 'https://example.invalid/file?token=private' })?.releaseName)
    .toBeUndefined();
});
