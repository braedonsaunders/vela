import type { PlaybackPlan } from '@vela/player-api';

/** The broadcast clock can point beyond the playlist. An edge join always uses
 * the playlist default, while a fresh tune without an edge does so on first load. */
export function liveStart(plan: Pick<PlaybackPlan,
  'channelId' | 'live' | 'positionSeconds' | 'seekGeneration'> & { timeshiftRecoveryAtMs?: number }): 'initial' | 'edge' | undefined {
  if ((!plan.live && !plan.channelId) || plan.live?.mode === 'startOver' ||
    Number.isFinite(plan.timeshiftRecoveryAtMs)) return undefined;
  const edge = plan.live?.liveEdgeSeconds;
  if (edge !== undefined && Number.isFinite(edge) && plan.positionSeconds === edge) return 'edge';
  // Ether starts at generation 1. Local adapters start at 0.
  if (plan.seekGeneration <= 1) return 'initial';
}
