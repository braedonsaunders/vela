import { createElement, type ComponentType } from 'react';
import type { Command, PlaybackPlan, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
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

/**
 * The channel last seen in the preview stands still under the next one until that has a picture of
 * its own. `last` is the plan that presented; its session has ended, so it is only ever kept, never reopened.
 */
export function heldGuidePicture(tile: Pick<TileView, 'state' | 'fullscreen'>, last: PlaybackPlan | undefined,
  plan: PlaybackPlan | undefined, shown: boolean): PlaybackPlan | undefined {
  return shown && !tile.fullscreen && tile.state === 'connecting' && last?.sessionId !== plan?.sessionId ? last : undefined;
}

/** React retains this view when its role and rectangle change within the same parent. */
export function phonePicturePlayer(Player: ComponentType<VelaPlayerViewProps>, plan: PlaybackPlan, props: VelaPlayerViewProps) {
  return createElement(Player, { ...props, plan, key: plan.sessionId });
}

const freeze: Command = { id: Number.MAX_SAFE_INTEGER, type: 'pause' };

/** The same mounted view, silent and stopped on its last frame. */
export function heldPicturePlayer(Player: ComponentType<VelaPlayerViewProps>, plan: PlaybackPlan, style: VelaPlayerViewProps['style']) {
  return phonePicturePlayer(Player, plan, {
    ambient: true, systemMediaControls: false, sound: { muted: true }, command: freeze, promotePreview: true, style,
  });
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
