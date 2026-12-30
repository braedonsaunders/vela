import { knownPlaybackDuration } from '../discovery/models';
import { skipMarkers } from '../protocol/markers';
import type { PlaybackPlan } from '../wire';
import type { PlaybackTarget } from './playback';

/** Ether can use `stopped` for EOF as well as interruptions. */
export function serverEnd(target: PlaybackTarget | null, plan: PlaybackPlan, evidence: {
  presented: boolean;
  playerEnded: boolean;
  viewerSeekToEnd?: boolean;
  replacementPending?: boolean;
  paused: boolean;
  position: number;
  engineDuration?: number;
  audioHandover?: boolean;
  discOwned?: boolean;
}): 'start-failed' | 'finished' | 'stopped' | 'owner' {
  if (evidence.viewerSeekToEnd && target?.kind === 'title' && !target.audio && plan.media !== 'audio'
      && !plan.live && !plan.extraId && plan.purpose !== 'preview' && !evidence.discOwned
      && !plan.sourceFailure && !serverEndMessage(plan)) return 'finished';
  if (!evidence.presented) return 'start-failed';
  if (evidence.replacementPending) return 'stopped';
  const { playerEnded, paused, position, engineDuration, audioHandover, discOwned } = evidence;
  const planned = knownPlaybackDuration(plan.durationSeconds);
  const decoded = knownPlaybackDuration(engineDuration);
  // A title's engine can see only one part or a growing transcode. An extra has its own clock.
  const duration = plan.extraId || target?.kind === 'extra' ? decoded ?? planned : planned ?? decoded;
  const hasPosition = Number.isFinite(position) && position > 0;
  const nearEnd = hasPosition && duration !== undefined && position >= duration * 0.97;
  if (plan.endReason === 'finished' || plan.endReason === 'completed' || plan.endReason === 'eof') return 'finished';
  if (target?.kind === 'channel' || target?.kind === 'library-live' || plan.live) return 'stopped';
  if (playerEnded && Number.isFinite(position) && position >= 0 && (duration === undefined || nearEnd)) return 'finished';
  if (discOwned) return 'stopped';
  if (audioHandover) return 'owner';
  if (!hasPosition || (paused && !playerEnded)) return 'stopped';
  const credits = skipMarkers(plan.markers ?? [], duration)?.find(marker => marker.kind === 'credits' && marker.final);
  return nearEnd || (credits && position >= credits.startSeconds) ? 'finished' : 'stopped';
}

/** A terminal plan may contain a viewer-facing reason or only the server's terminal status. */
export function serverEndMessage(plan?: PlaybackPlan): string {
  const reason = typeof plan?.endReason === 'string' ? plan.endReason.trim() : '';
  return /^(stopped|ended|finished|completed|eof)$/i.test(reason) ? '' : reason;
}
