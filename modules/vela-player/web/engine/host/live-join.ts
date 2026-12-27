interface LiveJoin {
  live?: boolean;
  startOver?: boolean;
  liveEdge?: number;
  liveWindowStart?: number;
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
  const atEdge = at >= liveEdge && (sought || (!!session.live && !session.startOver));
  const belowWindow = sought && !session.startOver && liveWindowStart !== undefined && at < liveWindowStart;
  return atEdge || belowWindow ? Math.max(liveWindowStart ?? 0, liveEdge - targetSeconds) : at;
}
