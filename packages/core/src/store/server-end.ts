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
}): 'finished' | 'stopped' | 'owner' {
  const { playerEnded, paused, position, duration, discOwned } = evidence;
  const knownDuration = duration !== undefined && Number.isFinite(duration) && duration > 0;
  if (playerEnded) return 'finished';
  if (target?.kind === 'channel' || target?.kind === 'library-live') return 'stopped';
  if (plan.endReason === 'finished' || plan.endReason === 'completed' || plan.endReason === 'eof') return 'finished';
  // A disc session can end during a VM transition at any point on the title clock.
  if (discOwned) return 'owner';
  if (plan.live) return 'stopped';
  // The audio queue can keep playing buffered media after the server session ends.
  const incomplete = target?.kind === 'title' && target.audio ? 'owner' : 'stopped';
  if (!Number.isFinite(position) || position <= 0) return incomplete;
  const credits = skipMarkers(plan.markers ?? [], duration)?.find(marker => marker.kind === 'credits' && marker.final);
  if (credits && position >= credits.startSeconds) return 'finished';
  return !paused && knownDuration && position >= duration * 0.97 ? 'finished' : incomplete;
}
