import { skipMarkers } from '../protocol/markers';
import type { PlaybackPlan } from '../wire';
import type { PlaybackTarget } from './playback';

/** Ether uses `stopped` for both ordinary stops and EOF. Its clock or the player's evidence distinguishes them. */
export function serverEnd(target: PlaybackTarget | null, plan: PlaybackPlan, evidence: {
  playerEnded: boolean;
  paused: boolean;
  position: number;
  duration?: number;
  discOwned?: boolean;
}): 'finished' | 'stopped' {
  const { playerEnded, paused, position, duration, discOwned } = evidence;
  const knownDuration = duration !== undefined && Number.isFinite(duration) && duration > 0;
  if (playerEnded && (!knownDuration || position >= duration - 2 || plan.live || discOwned)) return 'finished';
  if (discOwned || target?.kind === 'channel' || target?.kind === 'library-live' || plan.live) return 'stopped';
  if (plan.endReason === 'finished' || plan.endReason === 'completed' || plan.endReason === 'eof') return 'finished';
  if (paused || !Number.isFinite(position) || position <= 0) return 'stopped';
  const credits = skipMarkers(plan.markers ?? [], duration)?.find(marker => marker.kind === 'credits' && marker.final);
  if (credits && position >= credits.startSeconds && position <= credits.endSeconds) return 'finished';
  return knownDuration && position >= duration * 0.97 ? 'finished' : 'stopped';
}
