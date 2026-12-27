import { STREAMING_LIMITS, type StreamingLimit } from './streaming';
import type { PlaybackPlan } from './wire';

export interface PlaybackDisplay {
  width: number;
  height: number;
  hdrSupported: boolean;
  hdrActive: boolean;
  matchDynamicRange: boolean;
}

const hdrRanges = new Set(['hdr10', 'hdr10+', 'hlg', 'dv']);
const hdrTransfers = new Set(['pq', 'smpte2084', 'hlg', 'arib-std-b67']);
const versionSizes = {
  '4K': { width: 3840, height: 2160 },
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
};

function pixels(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** A decoder fallback for pictures that exceed the 1080p resolution box. */
export function hdResolutionLimit(video: { width?: number; height?: number } | null | undefined): StreamingLimit | undefined {
  const hd = STREAMING_LIMITS['1080p'];
  if (pixels(video?.width) && pixels(video?.height) && (video.width > hd.maxWidth || video.height > hd.maxHeight)) return hd;
}

export function isSDRDisplay(display: PlaybackDisplay | null | undefined): display is PlaybackDisplay {
  return !!display && pixels(display.width) && pixels(display.height) &&
    !display.hdrActive && !(display.hdrSupported && display.matchDynamicRange);
}

/** Cap only automatic playback of a source that would otherwise be tone-mapped on this display. */
export function displayLimit(display: PlaybackDisplay | null | undefined, plan: PlaybackPlan, explicit: boolean): StreamingLimit | null {
  if (explicit || plan.rememberedChoice?.active || !isSDRDisplay(display)) return null;
  const path = plan.paths.find(path => path.id === plan.selectedPathId);
  if (!path) return null;
  const quality = path.qualities.find(rung => rung.id === path.initialRenditionId) ?? path.quality;
  if (quality?.dynamicRange === 'sdr') return null;
  const version = plan.versions?.find(version => version.id === (plan.playingVersionId ?? plan.selectedVersionId));
  const tier = version?.resolution;
  const size = tier === '4K' || tier === '1080p' || tier === '720p' ? versionSizes[tier] : undefined;
  const original = path.originalVideo;
  const nativeSource = path.kind !== 'transcode';
  const transfer = original?.colorTransfer?.toLowerCase();
  const sourceHDR = original?.dvProfile !== undefined || (transfer && transfer !== 'unknown'
    ? hdrTransfers.has(transfer) : hdrRanges.has(version?.dynamicRange ?? ''));
  const hdr = quality?.dynamicRange ? hdrRanges.has(quality.dynamicRange) : nativeSource && sourceHDR;
  const width = quality?.width ?? (nativeSource ? original?.width ?? size?.width : undefined);
  const height = quality?.height ?? (nativeSource ? original?.height ?? size?.height : undefined);
  return hdr ? resolutionLimit(display, { width, height }) : null;
}

/** The resolution box and bitrate budget used to request smaller server renditions. */
export function resolutionLimit(display: { width?: number; height?: number } | null | undefined,
  video: { width?: number; height?: number } | null | undefined): StreamingLimit | null {
  if (!display || !pixels(display.width) || !pixels(display.height) || !video ||
      !pixels(video.width) || !pixels(video.height) ||
      (video.width <= display.width && video.height <= display.height)) return null;
  // The streaming contract couples the resolution box to a bitrate budget. Scale the existing
  // 1080p budget with display pixel count so servers also apply the box to original delivery.
  const hd = STREAMING_LIMITS['1080p'];
  const maxBitrate = Math.max(1000, Math.round(hd.maxBitrate * display.width * display.height / (hd.maxWidth * hd.maxHeight)));
  return { maxWidth: display.width, maxHeight: display.height, maxBitrate };
}
