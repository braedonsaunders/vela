interface LiveJoin {
  live?: boolean;
  startOver?: boolean;
  liveEdge?: number;
  liveWindowStart?: number;
}

/** Whether a plan's position is the live edge itself: nobody has watched yet, or the viewer went live. */
export function joinsLiveEdge(session: LiveJoin, at: number): boolean {
  return !!session.live && !session.startOver && session.liveEdge !== undefined && at >= session.liveEdge;
}

/**
 * Where a session's media opens. A plan names the live edge for a viewer who has not watched yet, and
 * so does Go live. Nothing is published past it: opened there, the player would drop the newest segment
 * and wait for the next one with nothing in hand. Start the live latency target behind it instead.
 *
 * After a seek (`sought`) a position below the window has slid out of the playlist, so it joins the
 * edge too. Without one, a fresh tune at zero already does: the pipeline picks the start itself.
 */
export function liveJoinPosition(session: LiveJoin, at: number, targetSeconds: number, sought: boolean): number {
  const { liveEdge, liveWindowStart } = session;
  if (liveEdge === undefined) return at;
  const atEdge = joinsLiveEdge(session, at) || (sought && at >= liveEdge);
  const belowWindow = sought && !session.startOver && liveWindowStart !== undefined && at < liveWindowStart;
  return atEdge || belowWindow ? Math.max(liveWindowStart ?? 0, liveEdge - targetSeconds) : at;
}

/**
 * Where Safari's own HLS player is sent when it joins live. A seek past what it can reach may never finish:
 * its clock then stands still while pictures are decoded. Right after a tune nothing is seekable yet, and
 * the few published pieces simply play from the first one (null). With a rewind window it needs the seek,
 * or it can start at the far end of the window.
 */
export function nativeLiveStart(target: number, seekable: Pick<TimeRanges, 'length' | 'start' | 'end'>): number | null {
  const last = seekable.length - 1;
  if (last < 0 || seekable.end(last) <= seekable.start(0)) return null;
  return Math.max(seekable.start(0), Math.min(target, seekable.end(last)));
}
