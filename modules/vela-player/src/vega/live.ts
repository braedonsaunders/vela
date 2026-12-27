// Pure Live TV / DVR / timeshift state machine for the Vega player adapter.
// Tracks live edge and DVR window bounds (from HLS playlists or Shaka seekRange),
// initial live-edge join vs timeshift start position, DVR seek clamping, local-vs-server
// seek routing, catch-up target selection, and LiveSnapshot building.
import type { PlaybackPlan } from '@vela/player-api';
import type { LiveSnapshot } from '../../web/engine/model';
import type { Playlist, Segment } from '../../web/engine/hls';
import { playlistChanged } from '../../web/engine/hls';
import { behindLive, liveLag } from '../../web/engine/live-behind';

export interface LiveWindowState {
  windowStartSeconds: number | null;
  edgeSeconds: number | null;
  targetDuration: number;
  targetLatencySeconds: number;
  edgeSource: 'playlist' | 'seekable' | 'server' | null;
  lastPlaylistAtMs: number;
  unchangedRefreshes: number;
  reconnecting: boolean;
  upstreamGap: boolean;
  ended: boolean;
  timelineOriginSeconds: number;
  lastSequence: number | null;
  anchorMediaSequence: number | null;
  anchorWindowStartSeconds: number | null;
}

export interface MergedPlaylistResult {
  state: LiveWindowState;
  segments: Segment[];
  newSegments: Segment[];
  changed: boolean;
  reset: boolean;
}

export type PlannedSeek =
  | { kind: 'local'; mediaTime: number; positionSeconds: number }
  | { kind: 'server'; positionSeconds: number };

const MIN_REFRESH_MS = 1_000;
const MAX_REFRESH_MS = 6_000;

export function createLiveWindowState(plan: PlaybackPlan, nowMs = Date.now()): LiveWindowState {
  const path = plan.paths.find(p => p.id === plan.selectedPathId);
  const live = plan.live;
  const targetLatencySeconds =
    plan.livePolicy?.targetLatencySeconds ??
    (live?.mode === 'low-delay' ? 4 : 10);
  const windowStartSeconds =
    live?.windowStartSeconds ??
    path?.timelineOriginSeconds ??
    null;
  const edgeSeconds = serverLiveEdge(plan, nowMs);
  const timelineOriginSeconds =
    path?.timelineOriginSeconds ??
    live?.windowStartSeconds ??
    0;

  return {
    windowStartSeconds,
    edgeSeconds,
    targetDuration: 4,
    targetLatencySeconds,
    edgeSource: edgeSeconds !== null ? 'server' : null,
    lastPlaylistAtMs: 0,
    unchangedRefreshes: 0,
    reconnecting: false,
    upstreamGap: false,
    ended: !live,
    timelineOriginSeconds,
    lastSequence: null,
    anchorMediaSequence: live?.anchor?.mediaSequence ?? null,
    anchorWindowStartSeconds: live?.anchor?.windowStartSeconds ?? null,
  };
}

/** Server-advertised live edge grown forward from `plan.live.edgeAt` when present. */
export function serverLiveEdge(plan: PlaybackPlan, nowMs = Date.now()): number | null {
  const live = plan.live;
  if (!live || !Number.isFinite(live.liveEdgeSeconds)) return null;
  const base = live.liveEdgeSeconds!;
  const edgeAtMs = live.edgeAt ? Date.parse(live.edgeAt) : NaN;
  if (!Number.isFinite(edgeAtMs)) return base;
  const elapsed = Math.max(0, (nowMs - edgeAtMs) / 1000);
  return base + elapsed;
}

/**
 * Initial start time passed to Shaka's `load(url, startTime, mime)`:
 * - For VOD or catch-up archive, returns `Math.max(0, startingPosition - origin)`.
 * - For Live TV at the live edge (no explicit timeshift seek / start-over offset),
 *   returns `null` so Shaka joins directly at the live edge rather than `t = 0`.
 * - For Live TV with an explicit timeshift or start-over offset inside the DVR window,
 *   returns `Math.max(0, startingPosition - origin)`.
 */
export function shakaStartTime(plan: PlaybackPlan, startingPosition: number, origin: number): number | null {
  if (!plan.live) return Math.max(0, startingPosition - origin);
  // The edge is no explicit offset: a plan names it for a viewer who has not watched yet, and after Go live.
  if (plan.live.mode !== 'startOver' && plan.live.liveEdgeSeconds !== undefined && startingPosition >= plan.live.liveEdgeSeconds) return null;
  if (plan.live.mode === 'startOver' || plan.seekGeneration > 0) {
    return Math.max(0, startingPosition - origin);
  }
  if (Number.isFinite(plan.live.behindLiveSeconds) && plan.live.behindLiveSeconds! > 2 && startingPosition > origin) {
    return Math.max(0, startingPosition - origin);
  }
  return null;
}

/** Builds a LiveSnapshot directly from Shaka's live `seekRange()` plus Ether's server plan. */
export function buildLiveSnapshotFromSeekRange(
  plan: PlaybackPlan,
  seekRange: { start: number; end: number } | undefined,
  origin: number,
  positionSeconds: number,
  nowMs: number,
  wasBehind: boolean,
  reconnecting: boolean,
): LiveSnapshot | null {
  if (!plan.live) return null;
  const hasSeekable = Boolean(
    seekRange &&
    Number.isFinite(seekRange.start) &&
    Number.isFinite(seekRange.end) &&
    seekRange.end > seekRange.start,
  );
  const seekStart = hasSeekable ? Math.max(0, seekRange!.start + origin) : null;
  const seekEnd = hasSeekable ? Math.max(0, seekRange!.end + origin) : null;
  const serverEdge = serverLiveEdge(plan, nowMs);
  const edgeSeconds = seekEnd ?? serverEdge;
  const windowStartSeconds = plan.live.windowStartSeconds ?? seekStart;
  const edgeSource: LiveSnapshot['edgeSource'] =
    seekEnd !== null ? 'seekable' : serverEdge !== null ? 'server' : null;
  const targetLatency =
    plan.livePolicy?.targetLatencySeconds ??
    (plan.live.mode === 'low-delay' ? 4 : 10);
  const driftSeconds = liveLag(edgeSeconds, windowStartSeconds, targetLatency, positionSeconds);
  const canCatchUp = Boolean(
    plan.live.timeshift ||
    plan.live.mode === 'startOver' ||
    behindLive(driftSeconds, wasBehind, 4),
  );

  return {
    edgeSeconds,
    windowStartSeconds,
    driftSeconds,
    edgeSource,
    reconnecting,
    delivery: edgeSeconds !== null ? 'available' : 'waiting-for-publication',
    canCatchUp,
  };
}

/** RFC 8216 §6.3.4 live playlist reload cadence, clamped to responsive TV bounds. */
export function playlistRefreshDelayMs(targetDuration: number, unchangedRefreshes: number): number {
  const baseSeconds = Number.isFinite(targetDuration) && targetDuration > 0 ? targetDuration : 4;
  const factor = unchangedRefreshes >= 3 ? 1 : 0.5;
  const raw = Math.round(baseSeconds * 1000 * factor);
  return Math.max(MIN_REFRESH_MS, Math.min(MAX_REFRESH_MS, raw));
}

/**
 * Aligns a freshly parsed HLS media playlist onto the monotonic live timeline and extracts
 * segments that have not yet been seen. Handles sliding windows (advancing MEDIA-SEQUENCE),
 * server LiveAnchor alignment, `#EXT-X-GAP` reporting, and window jumps (`reset: true`).
 */
export function mergeLivePlaylist(
  previousState: LiveWindowState,
  nextPlaylist: Playlist,
  nowMs: number,
  previousSegments?: readonly Segment[],
  previousPlaylist?: Playlist,
): MergedPlaylistResult {
  const changed = previousPlaylist ? playlistChanged(previousPlaylist, nextPlaylist) : true;
  const unchangedRefreshes = changed ? 0 : previousState.unchangedRefreshes + 1;
  const raw = nextPlaylist.segments;
  let offset = previousState.timelineOriginSeconds;
  let reset = false;

  if (previousSegments && previousSegments.length > 0) {
    const bySeq = new Map<number, Segment>();
    for (const seg of previousSegments) bySeq.set(seg.sequence, seg);
    const matched = raw.find(seg => bySeq.has(seg.sequence));
    if (matched) {
      offset = bySeq.get(matched.sequence)!.start - matched.start;
    } else {
      const prevLast = previousSegments[previousSegments.length - 1]!;
      if (raw[0] && raw[0].sequence > prevLast.sequence) {
        offset = prevLast.start + prevLast.duration - raw[0].start;
        reset = true;
      } else {
        reset = true;
      }
    }
  } else if (
    previousState.anchorMediaSequence !== null &&
    previousState.anchorWindowStartSeconds !== null
  ) {
    const anchored = raw.find(seg => seg.sequence === previousState.anchorMediaSequence);
    if (anchored) {
      offset = previousState.anchorWindowStartSeconds - anchored.start;
    } else if (raw[0]) {
      const seqDelta = raw[0].sequence - previousState.anchorMediaSequence;
      offset = previousState.anchorWindowStartSeconds + seqDelta * nextPlaylist.targetDuration - raw[0].start;
    }
  }

  const aligned: Segment[] = raw.map(seg => ({
    ...seg,
    start: offset + seg.start,
  }));

  const first = aligned[0];
  const last = aligned[aligned.length - 1];
  const windowStartSeconds = first ? first.start : previousState.windowStartSeconds;
  const edgeSeconds = last ? last.start + last.duration : previousState.edgeSeconds;
  const newSegments = previousState.lastSequence === null
    ? aligned
    : aligned.filter(seg => seg.sequence > previousState.lastSequence!);
  const nextLastSequence = last
    ? Math.max(previousState.lastSequence ?? last.sequence, last.sequence)
    : previousState.lastSequence;

  const state: LiveWindowState = {
    ...previousState,
    windowStartSeconds,
    edgeSeconds,
    targetDuration: nextPlaylist.targetDuration,
    edgeSource: last ? 'playlist' : previousState.edgeSource,
    lastPlaylistAtMs: nowMs,
    unchangedRefreshes,
    reconnecting: false,
    upstreamGap: aligned.some(seg => seg.gap),
    ended: nextPlaylist.ended,
    lastSequence: nextLastSequence,
  };

  return { state, segments: aligned, newSegments, changed, reset };
}

/** Picks the initial segment index to start appending from for live or VOD playlists. */
export function selectLiveStartIndex(
  segments: readonly Segment[],
  isLive: boolean,
  requestedPositionSeconds: number | null,
  targetLatencySeconds: number,
): number {
  if (!segments.length) return 0;
  const firstUsable = segments.findIndex(s => !s.gap);
  if (firstUsable < 0) return 0;

  if (requestedPositionSeconds !== null && Number.isFinite(requestedPositionSeconds) && requestedPositionSeconds > 0) {
    const first = segments[firstUsable]!;
    const last = segments[segments.length - 1]!;
    const end = last.start + last.duration;
    if (requestedPositionSeconds <= first.start) return firstUsable;
    if (requestedPositionSeconds >= end) {
      for (let i = segments.length - 1; i >= firstUsable; i--) {
        if (!segments[i]!.gap) return i;
      }
      return firstUsable;
    }
    for (let i = firstUsable; i < segments.length; i++) {
      const seg = segments[i]!;
      if (seg.gap) continue;
      if (requestedPositionSeconds < seg.start + seg.duration) return i;
    }
  }

  if (!isLive) return firstUsable;

  let accumulated = 0;
  let picked = segments.length - 1;
  let count = 0;
  for (let i = segments.length - 1; i >= firstUsable; i--) {
    const seg = segments[i]!;
    if (seg.gap) continue;
    picked = i;
    accumulated += seg.duration;
    count += 1;
    if (count >= 2 && accumulated >= targetLatencySeconds) break;
  }
  return picked;
}

/** Target live-edge rejoin position for `catchUp` ("Go Live"). */
export function catchUpTarget(state: LiveWindowState | null): number | null {
  if (!state || state.edgeSeconds === null) return null;
  const target = state.edgeSeconds - Math.min(state.targetLatencySeconds, Math.max(2, state.targetDuration * 2));
  if (state.windowStartSeconds !== null) return Math.max(state.windowStartSeconds, target);
  return Math.max(0, target);
}

/** Builds the shared `Snapshot['live']` payload from the server plan + live playlist window. */
export function buildLiveSnapshot(
  plan: PlaybackPlan,
  state: LiveWindowState | null,
  positionSeconds: number,
  nowMs: number,
  wasBehind: boolean,
): LiveSnapshot | null {
  if (!plan.live) return null;
  const edgeSeconds = state?.edgeSource === 'playlist'
    ? state.edgeSeconds
    : (state?.edgeSeconds ?? serverLiveEdge(plan, nowMs));
  const windowStartSeconds = state?.windowStartSeconds ?? plan.live.windowStartSeconds ?? null;
  const targetLatency = state?.targetLatencySeconds ?? plan.livePolicy?.targetLatencySeconds ?? (plan.live.mode === 'low-delay' ? 4 : 10);
  const targetDuration = state?.targetDuration ?? 4;
  const driftSeconds = liveLag(edgeSeconds, windowStartSeconds, targetLatency, positionSeconds);

  let delivery: LiveSnapshot['delivery'] = 'available';
  if (state?.upstreamGap) {
    delivery = 'upstream-gap';
  } else if (edgeSeconds === null) {
    delivery = 'waiting-for-publication';
  } else if (
    state &&
    !state.ended &&
    state.lastPlaylistAtMs > 0 &&
    nowMs - state.lastPlaylistAtMs > Math.max(12_000, targetDuration * 3000)
  ) {
    delivery = 'segment-delayed';
  }

  const canCatchUp = Boolean(
    plan.live.timeshift ||
    plan.live.mode === 'startOver' ||
    behindLive(driftSeconds, wasBehind, targetDuration),
  );

  return {
    edgeSeconds,
    windowStartSeconds,
    driftSeconds,
    edgeSource: state?.edgeSource ?? (edgeSeconds !== null ? 'server' : null),
    reconnecting: state?.reconnecting ?? false,
    delivery,
    canCatchUp,
  };
}

/** Clamps a requested seek target and routes local vs server-side DVR/timeshift seeks. */
export function planLiveSeek(
  targetSeconds: number,
  state: LiveWindowState | null,
  buffered: readonly { start: number; end: number }[],
  isLive: boolean,
  hasTimeshift: boolean,
): PlannedSeek {
  const origin = state?.timelineOriginSeconds ?? 0;
  let clamped = Number.isFinite(targetSeconds) ? Math.max(0, targetSeconds) : 0;
  if (isLive && state) {
    if (state.windowStartSeconds !== null && clamped < state.windowStartSeconds) {
      clamped = state.windowStartSeconds;
    }
    if (state.edgeSeconds !== null && clamped > state.edgeSeconds) {
      clamped = Math.max(state.windowStartSeconds ?? 0, state.edgeSeconds - 0.5);
    }
  }

  const inBuffer = buffered.some(r => clamped >= r.start - 0.25 && clamped <= r.end + 0.25);
  if (inBuffer) {
    return { kind: 'local', mediaTime: Math.max(0, clamped - origin), positionSeconds: clamped };
  }

  const outsidePlaylistWindow =
    state !== null &&
    ((state.windowStartSeconds !== null && targetSeconds < state.windowStartSeconds) ||
      (state.edgeSeconds !== null && targetSeconds > state.edgeSeconds));

  if (isLive && (hasTimeshift || outsidePlaylistWindow)) {
    return { kind: 'server', positionSeconds: clamped };
  }

  return { kind: 'local', mediaTime: Math.max(0, clamped - origin), positionSeconds: clamped };
}
