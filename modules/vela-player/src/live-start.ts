import type { PlaybackPlan } from '@vela/player-api';

/** Ether numbers its initial plan 1, before the viewer has issued any seek. */
export function isExplicitLiveStart(seekGeneration: number | undefined, position: number, edge: number | undefined): boolean {
  return (seekGeneration ?? 0) > 1 && Number.isFinite(position) &&
    edge !== undefined && Number.isFinite(edge) && position < edge;
}

/** Default starts let the engine join the current playlist. An edge join can also arrive after Start over. */
export function liveStart(plan: Pick<PlaybackPlan,
  'channelId' | 'live' | 'positionSeconds' | 'seekGeneration'>): 'initial' | 'edge' | undefined {
  if ((!plan.live && !plan.channelId) || plan.live?.mode === 'startOver') return undefined;
  const edge = plan.live?.liveEdgeSeconds;
  if (isExplicitLiveStart(plan.seekGeneration, plan.positionSeconds, edge)) return undefined;
  if (plan.seekGeneration > 1 || (edge !== undefined && Number.isFinite(edge) && plan.positionSeconds >= edge)) return 'edge';
  return 'initial';
}
