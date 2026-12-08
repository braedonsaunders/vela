import type { PlaybackPlan } from '@vela/protocol/types';
import type { Snapshot } from '@vela/player-api';
import { isAutomaticVersion } from '../versions';

type Plan = Pick<PlaybackPlan, 'sessionId' | 'sourceGeneration' | 'seekGeneration' | 'selectedVersionId' | 'playingVersionId' | 'sourceFailure' | 'positionSeconds' | 'versions'> & Partial<Pick<PlaybackPlan, 'state'>>;
type Sample = Pick<Snapshot, 'sessionId' | 'sourceGeneration' | 'seekGeneration' | 'seekTarget' | 'position' | 'state' | 'waiting' | 'videoPresented'>
  & Partial<Pick<Snapshot, 'failure'>>;

function currentSample(plan: Plan, sample: Sample | null): Sample | null {
  return sample?.sessionId === plan.sessionId && sample.sourceGeneration === plan.sourceGeneration
    && sample.seekGeneration === plan.seekGeneration ? sample : null;
}

export function versionPictureReady(plan: Plan | null, sample: Sample | null): boolean {
  if (!plan || plan.sourceFailure || plan.state === 'ended') return false;
  const current = currentSample(plan, sample);
  return !!current && !current.waiting
    && !current.failure && current.videoPresented !== false
    && (current.state === 'playing' || current.state === 'paused');
}

export function selectedRecoveryVersion(plan: Pick<Plan, 'selectedVersionId' | 'versions'> | null,
  restore?: { versionId: string | null }): string | undefined {
  const selected = restore ? restore.versionId : plan?.selectedVersionId;
  const version = plan?.versions?.find(item => item.id === selected);
  return selected && !(version && isAutomaticVersion(version)) ? selected : undefined;
}

/** Preparing suspends the clock. Each replacement session gets a fresh first-picture budget. */
export function versionRecoveryStage(phase: string, retryAfterSeconds: number, sessionId: string): string | null {
  if (phase === 'preparing' || retryAfterSeconds > 0) return null;
  return sessionId ? `picture:${sessionId}` : 'request';
}

export function versionSwitchOrigin(plan: Plan, sample: Sample | null, viewerPaused: boolean) {
  const current = currentSample(plan, sample);
  const selected = plan.versions?.find(version => version.id === plan.selectedVersionId);
  const playing = plan.versions?.find(version => version.id === plan.playingVersionId);
  // A selected Auto handle can resolve to any release. Older servers that omit
  // the playing field can only restore a selection they identify as explicit.
  const versionId = plan.playingVersionId && !(playing && isAutomaticVersion(playing)) ? plan.playingVersionId
    : plan.playingVersionId === undefined && selected && !isAutomaticVersion(selected) ? selected.id : undefined;
  return {
    sessionId: plan.sessionId,
    sourceGeneration: plan.sourceGeneration,
    seekGeneration: plan.seekGeneration,
    selectedVersionId: plan.selectedVersionId,
    playingVersionId: plan.playingVersionId,
    versionId,
    position: current?.seekTarget ?? current?.position ?? plan.positionSeconds ?? 0,
    paused: viewerPaused || current?.state === 'paused',
  };
}

type Origin = ReturnType<typeof versionSwitchOrigin>;

/** A command acknowledgement is insufficient until the requested selection is ready in the engine. */
export function versionSwitchOutcome(plan: Plan, sample: Sample | null, requestedId: string, acknowledged: boolean) {
  if (plan.sourceFailure && (acknowledged || plan.selectedVersionId === requestedId)) return { kind: 'unavailable' } as const;
  if (plan.selectedVersionId !== requestedId) return { kind: acknowledged ? 'different' : 'waiting' } as const;
  const current = currentSample(plan, sample);
  if (current?.state === 'failed') return { kind: 'failed', failure: current.failure } as const;
  if (acknowledged && versionPictureReady(plan, sample)) return { kind: 'ready' } as const;
  return { kind: 'waiting' } as const;
}

/** Reopen the release we were watching if its stream stopped advancing during the switch. */
export function failedVersionSwitch(origin: Origin, plan: Plan | null, sample: Sample | null, viewerPaused = origin.paused, refusalCode?: string,
  requestedId?: string, outgoingSample?: Sample | null) {
  if (!plan || plan.sessionId !== origin.sessionId ||
      (!plan.sourceFailure && requestedId === undefined
        && (plan.sourceGeneration !== origin.sourceGeneration || plan.selectedVersionId !== origin.selectedVersionId))) {
    return { kind: 'superseded' } as const;
  }

  const current = currentSample(plan, sample);
  const restored = requestedId !== undefined && plan.selectedVersionId !== requestedId
    && origin.versionId !== undefined && plan.playingVersionId === origin.versionId;
  const keptPlaying = (!origin.versionId || refusalCode === 'version_unavailable' || refusalCode === 'different_release')
    && !viewerPaused && current && current.seekTarget == null && current.position > origin.position;
  const original = restored || (plan.sourceGeneration === origin.sourceGeneration && plan.selectedVersionId === origin.selectedVersionId
    && plan.playingVersionId === origin.playingVersionId);
  const keptPause = refusalCode === 'version_unavailable' && viewerPaused && current?.seekTarget == null;
  if (original && (refusalCode === 'feature_unavailable' || refusalCode === 'different_release' || keptPlaying || keptPause)
      && versionPictureReady(plan, current) && current?.state === (viewerPaused ? 'paused' : 'playing')) {
    return { kind: 'keep' } as const;
  }

  // An error from a failed replacement can report a new source at zero. Only the
  // outgoing source can improve on the cursor captured before sending the request.
  const outgoing = (original ? current : null) ?? outgoingSample;
  const moved = outgoing && (outgoing.seekGeneration !== origin.seekGeneration || outgoing.position >= origin.position);
  const position = outgoing?.seekTarget ?? (moved ? outgoing.position : origin.position);
  return { kind: 'restart', position, versionId: origin.versionId ?? null, paused: viewerPaused } as const;
}
