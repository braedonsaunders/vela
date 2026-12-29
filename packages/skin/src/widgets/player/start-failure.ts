// A refused start in the viewer's words. A channel or live library that cannot start says so
// with the server's reason. An unreleased title and a capacity refusal use dedicated copy.
import { catchUpErrorMessage, msg, unreleasedMessage, type PlaybackState, type StartRefusal } from '@vela/core';
import type { PlaybackPlan } from '@vela/player-api';
import type { ChromeTarget, StartFailure, StartRetrying } from './context';
import { isLiveTarget } from './target';

export const START_WAIT_MS = 15_000;
type StartState = Pick<PlaybackState, 'phase' | 'retryAfterSeconds' | 'error' | 'errorClass' | 'errorCode'>;

/** Explain the outstanding work without declaring the session dead. It can still start on its own. */
export function slowStartMessage(plan: PlaybackPlan | null): string {
  if (!plan) return msg('player.start.waitingForServer');
  const path = plan.paths.find(candidate => candidate.id === plan.selectedPathId);
  if (path?.kind === 'transcode') return msg('player.start.waitingForTranscode');
  if (path?.kind === 'remux') return msg('player.start.waitingForRemux');
  return msg('player.start.waitingForPicture');
}

export function startFailureOf(refusal: Pick<StartRefusal, 'message' | 'errorClass'> & { code?: string }, target: ChromeTarget | undefined): StartFailure {
  const capacity = refusal.errorClass === 'capacity';
  const reason = refusal.message.trim();
  if (refusal.code === 'unsupported_client_build') return { capacity: false, message: '', serverNeedsUpdating: true };
  if (refusal.code === 'playback_interrupted' && !isLiveTarget(target)) return { capacity: false, message: reason };
  const starting = refusal.code !== 'playback_interrupted' && refusal.code !== 'playback_stalled';
  if (refusal.code === 'title_unreleased') return { capacity: false, message: reason, unreleased: true };
  if (refusal.code === 'playback_switch_loop') return { capacity: false, message: reason, switchLoop: true };
  if (refusal.code === 'version_unavailable') return { capacity: false, message: reason, versionUnavailable: true, starting };
  if (refusal.code === 'plex_streaming_cap') return { capacity, message: reason, streamingCap: true };
  // Once retries run out on an in-progress preparation answer, replace the server's
  // "being prepared" copy so it does not contradict the failure heading.
  if (refusal.code === 'preparing' || refusal.code === 'preparation_pending') {
    return { capacity, starting, message: msg('player.start.stillPreparing') };
  }
  // A programme from the archive: the catch-up refusals have the viewer's own words (spec C6).
  if (target?.kind === 'programme') return { capacity, starting, message: catchUpErrorMessage(refusal.code) || reason || msg('catchUp.unavailable') };
  if (!isLiveTarget(target)) return { capacity, message: reason || msg('ui.playbackCouldnTBeStarted'), starting };
  const kind = target?.kind === 'channel' ? 'channel' : 'live';
  return {
    capacity, starting,
    message: reason ? msg(`player.${kind}UnavailableBecause`, { reason }) : msg(`player.${kind}Unavailable`),
  };
}

/** A start core's playback slice could not make, unless it is already asking again on the server's terms. */
export function startFailure(playback: StartState, target: ChromeTarget, airDate?: string): StartFailure | null {
  if (playback.phase !== 'failed' || playback.retryAfterSeconds > 0) return null;
  const message = playback.errorCode === 'title_unreleased' && airDate ? unreleasedMessage(airDate) : playback.error;
  return startFailureOf({ message, errorClass: playback.errorClass, code: playback.errorCode }, target);
}

/**
 * A live channel whose session another owner holds (the guide's tile): the owner's refusal once it
 * gave up, or core giving up on the owner's session after its restarts. The owner still holds that
 * session's plan then, so without the second the viewer would wait on "Starting" for ever.
 */
export function ownedStartFailure(ownerFailure: StartRefusal | null, playback: StartState & Pick<PlaybackState, 'target'>, target: ChromeTarget): StartFailure | null {
  if (ownerFailure) return startFailureOf(ownerFailure, target);
  if (playback.target?.kind !== target.kind || playback.target.id !== target.id) return null;
  return startFailure(playback, target);
}

/** A refused start core asks again for, on the server's terms. */
export function startRetrying(playback: StartState): StartRetrying | null {
  if (playback.phase !== 'failed' || playback.retryAfterSeconds <= 0) return null;
  return { seconds: playback.retryAfterSeconds, message: playback.error, preparing: playback.errorCode === 'preparing' || playback.errorCode === 'preparation_pending' };
}

/**
 * The heading under the spinner while a start is asked again. The server preparing the title is the
 * normal first start, not a failure: a plain "Preparing…" with no countdown. Any other retry says
 * "Retrying…". The server's own words (`message`) are shown by the caller either way.
 */
export function retryingHeading(retrying: StartRetrying): string {
  return msg(retrying.preparing === true ? 'player.version.preparing' : 'player.retrying');
}
