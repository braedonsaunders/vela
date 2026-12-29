import { createElement, type ComponentType } from 'react';
import type { PlaybackPlan, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
import { belongs } from '../player/bar-facts';
import type { TileView } from './tile';

/** Keep the guide's plan attached while the watch route is preparing its props. */
export function phonePicturePlan(
  tile: Pick<TileView, 'plan' | 'fullscreen'>,
  promotedSession: string | null,
  hasPreview: boolean,
  watchPlan?: PlaybackPlan,
): PlaybackPlan | undefined {
  if (watchPlan) return watchPlan;
  if (!tile.plan) return undefined;
  return tile.plan.sessionId === promotedSession || (!tile.fullscreen && hasPreview) ? tile.plan : undefined;
}

/** React retains this view when its role and rectangle change within the same parent. */
export function phonePicturePlayer(Player: ComponentType<VelaPlayerViewProps>, plan: PlaybackPlan, props: VelaPlayerViewProps) {
  return createElement(Player, { ...props, plan, key: plan.sessionId });
}

/** Show the existing picture while Watch is still adopting the guide's plan. */
export function phonePictureSnapshot(plan: PlaybackPlan | null, snapshot: Snapshot | null): Snapshot | undefined {
  return belongs(snapshot, plan) && !snapshot.waiting && (snapshot.state === 'playing' || snapshot.state === 'paused')
    ? snapshot : undefined;
}

/** A cover or temporarily absent slot can retain only the already presented preview. */
export function keepsGuidePreview(preview: { shown: boolean; holdWhileHidden?: boolean } | null,
  covered: boolean, muted: boolean, retainsPresentedSession = false): boolean {
  return retainsPresentedSession || !!preview && !covered && (preview.shown || preview.holdWhileHidden === true || !muted);
}
