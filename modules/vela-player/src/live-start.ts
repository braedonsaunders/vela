import type { PlaybackPlan } from '@vela/player-api';

/** An initial live tune lets the playlist choose its own start. The plan's live
 * position can be on the broadcast clock, ahead of the entire playlist window. */
export function usesDefaultLiveStart(plan: Pick<PlaybackPlan,
  'channelId' | 'live' | 'livePolicy' | 'positionSeconds' | 'seekGeneration'>): boolean {
  if ((!plan.live && !plan.channelId) || plan.live?.mode === 'startOver') return false;
  if (plan.seekGeneration === 0) return true;
  return plan.live?.mode === 'low-delay' && plan.livePolicy?.latencyProfile === 'low' &&
    (plan.livePolicy.targetLatencySeconds ?? 0) > 0 && plan.positionSeconds === plan.live.liveEdgeSeconds;
}
