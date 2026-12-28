import type { PlaybackPlan } from '@vela/player-api';

interface LiveStart {
  firstLoad: boolean;
  seekGeneration?: number;
  sourceGeneration?: number;
  recoveryAtMs?: number;
  position: number;
  edge?: number;
}

/** Only an untouched session's first source can carry a stale opening cursor. */
export function liveStartDecision({ firstLoad, seekGeneration, sourceGeneration, recoveryAtMs, position, edge }: LiveStart):
  'initial' | 'edge' | undefined {
  const knownEdge = edge !== undefined && Number.isFinite(edge);
  if (knownEdge && position >= edge) return 'edge';
  const recovering = Number.isFinite(recoveryAtMs);
  if (firstLoad && (seekGeneration ?? 1) <= 1 && (sourceGeneration ?? 1) <= 1 && !recovering) return 'initial';
  if (Number.isFinite(position) && (knownEdge || recovering)) return undefined;
  return 'edge';
}

export function liveStart(plan: Pick<PlaybackPlan,
  'channelId' | 'live' | 'positionSeconds' | 'seekGeneration'> &
  Partial<Pick<PlaybackPlan, 'sourceGeneration'>> & { timeshiftRecoveryAtMs?: number },
  firstLoad = true, position = plan.positionSeconds): 'initial' | 'edge' | undefined {
  if ((!plan.live && !plan.channelId) || plan.live?.mode === 'startOver') return undefined;
  return liveStartDecision({
    firstLoad, position, seekGeneration: plan.seekGeneration, sourceGeneration: plan.sourceGeneration,
    recoveryAtMs: plan.timeshiftRecoveryAtMs, edge: plan.live?.liveEdgeSeconds,
  });
}
