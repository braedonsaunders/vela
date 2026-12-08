import { knownPlaybackDuration } from '../discovery/models';
import { skipMarkers } from '../protocol/markers';
import type { PlaybackPlan } from '../wire';
import type { PlaybackTarget } from './playback';

/** Ether can use `stopped` for EOF as well as interruptions. */
export function serverEnd(target: PlaybackTarget | null, plan: PlaybackPlan, evidence: {
  playerEnded: boolean;
  paused: boolean;
  position: number;
  engineDuration?: number;
  audioHandover?: boolean;
  discOwned?: boolean;
  discTransition?: boolean;
}): 'finished' | 'stopped' | 'owner' {
  const { playerEnded, paused, position, engineDuration, audioHandover, discOwned, discTransition } = evidence;
  const planned = knownPlaybackDuration(plan.durationSeconds);
  const decoded = knownPlaybackDuration(engineDuration);
  // A title's engine can see only one part or a growing transcode. An extra has its own clock.
  const duration = plan.extraId || target?.kind === 'extra' ? decoded ?? planned : planned ?? decoded;
  const hasPosition = Number.isFinite(position) && position > 0;
  const nearEnd = hasPosition && duration !== undefined && position >= duration * 0.97;
  if (playerEnded && Number.isFinite(position) && position >= 0 && (duration === undefined || nearEnd)) return 'finished';
  if (target?.kind === 'channel' || target?.kind === 'library-live') return 'stopped';
  if (plan.endReason === 'finished' || plan.endReason === 'completed' || plan.endReason === 'eof') return 'finished';
  if (discOwned) return discTransition ? 'owner' : 'stopped';
  if (audioHandover) return 'owner';
  if (playerEnded || paused || plan.live || !hasPosition) return 'stopped';
  const credits = skipMarkers(plan.markers ?? [], duration)?.find(marker => marker.kind === 'credits' && marker.final);
  return nearEnd || (credits && position >= credits.startSeconds) ? 'finished' : 'stopped';
}
