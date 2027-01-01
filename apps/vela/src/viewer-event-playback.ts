interface SessionPlan { sessionId: string; state?: string }
interface ViewerPlayback { plan?: SessionPlan | null; handoffFrom?: string }
interface ViewerTile { plan?: SessionPlan | null; next?: SessionPlan | null }

/** A promoted preview and its watch route can describe the same playback session. */
export function viewerEventsPlaybackBusy(playback: ViewerPlayback, preview?: SessionPlan | null,
  tiles?: readonly ViewerTile[]): boolean {
  const first = playback.plan?.state === 'ended' ? '' : playback.plan?.sessionId ?? '';
  let session = first || playback.handoffFrom || '';
  if (playback.handoffFrom && session !== playback.handoffFrom) return true;
  const another = (plan?: SessionPlan | null) => {
    if (!plan?.sessionId || plan.state === 'ended') return false;
    if (session && session !== plan.sessionId) return true;
    session = plan.sessionId;
    return false;
  };
  return another(preview) || (tiles?.some(tile => another(tile.plan) || another(tile.next)) ?? false);
}

/** Release the browser connection as soon as the host reports higher-priority playback. */
export function foregroundViewerStream(follow: () => () => void, neededDuringPlayback = false) {
  let visible = false, playbackBusy = false;
  let stop: (() => void) | undefined;
  const sync = () => {
    if (visible && (!playbackBusy || neededDuringPlayback)) stop ??= follow();
    else { stop?.(); stop = undefined; }
  };
  return {
    setVisible(value: boolean) { visible = value; sync(); },
    setPlaybackBusy(value: boolean) { playbackBusy = value; sync(); },
  };
}
