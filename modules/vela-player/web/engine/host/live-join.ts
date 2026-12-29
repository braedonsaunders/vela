import { liveStartDecision } from '../../../src/live-start';

interface LiveJoin {
  live?: boolean;
  startOver?: boolean;
  liveEdge?: number;
  liveWindowStart?: number;
  seekGeneration?: number;
  sourceGeneration?: number;
  timeshiftRecoveryAtMs?: number;
}

/** Whether an opening should use the current playlist rather than the server plan cursor. */
export function usesLivePlaylistStart(session: LiveJoin, at: number, firstLoad = true): boolean {
  return !!session.live && !session.startOver && liveStartDecision({
    firstLoad, position: at, edge: session.liveEdge,
    seekGeneration: session.seekGeneration, sourceGeneration: session.sourceGeneration, recoveryAtMs: session.timeshiftRecoveryAtMs,
  }) !== undefined;
}

/** Estimate the opening for state and telemetry. The media backend joins the actual playlist. */
export function liveJoinPosition(session: LiveJoin, at: number, targetSeconds: number, sought: boolean, firstLoad = true): number {
  const { liveEdge, liveWindowStart } = session;
  const atEdge = usesLivePlaylistStart(session, at, firstLoad);
  if (liveEdge === undefined || !Number.isFinite(liveEdge)) return atEdge ? 0 : at;
  const belowWindow = sought && !session.startOver && liveWindowStart !== undefined && at < liveWindowStart;
  return atEdge || belowWindow ? Math.max(liveWindowStart ?? 0, liveEdge - targetSeconds) : at;
}

/**
 * WebKit can report a live range without an end just after the metadata. A seek there may be ignored, which leaves
 * the player at the far end of the window, so the join then uses the server's live position (`planned`).
 */
export function nativeLiveEdgeStart(seekable: Pick<TimeRanges, 'length' | 'start' | 'end'>, targetSeconds: number, planned?: number): number | null {
  for (let i = seekable.length - 1; i >= 0; i--) {
    const start = seekable.start(i), end = seekable.end(i);
    if (end === Infinity) return planned === undefined || !Number.isFinite(planned) ? null : Math.max(start, planned);
    if (start < end) return nativeLiveStart(end - targetSeconds, seekable);
  }
  return null;
}

/**
 * Where Safari's own HLS player is sent when it joins live. A seek past what it can reach may never finish:
 * its clock then stands still while pictures are decoded. Right after a tune nothing is seekable yet, and
 * the few published pieces simply play from the first one (null). With a rewind window it needs the seek,
 * or it can start at the far end of the window.
 */
export function nativeLiveStart(target: number, seekable: Pick<TimeRanges, 'length' | 'start' | 'end'>): number | null {
  let latest: number | null = null;
  for (let i = 0; i < seekable.length; i++) {
    const start = seekable.start(i), end = seekable.end(i);
    if (start >= end) continue;
    // A hole has no media to seek to. Join the next range towards live.
    if (target <= end) return Math.max(start, target);
    latest = end;
  }
  return latest;
}
