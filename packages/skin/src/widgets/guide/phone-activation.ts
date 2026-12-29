import { msg } from '@vela/core';
import type { TileView } from './tile';

export interface PhoneGuideActivation {
  /** An empty id means a tap can still tune the preview, but no channel is playing there yet. */
  playing: string;
  preview: string;
  watch: string;
}

import type { GuidePhoneOrientation } from './phone-layout';

export type GuideWatchOrigin = 'rotation' | 'sideways';

export function guideRotationAction(previous: GuidePhoneOrientation, next: GuidePhoneOrientation,
  previewEnabled: boolean, tile: Pick<TileView, 'state' | 'fullscreen'>, origin?: GuideWatchOrigin) {
  if (!previewEnabled) return;
  if (previous === 'upright' && next === 'sideways' && !tile.fullscreen && tile.state === 'playing') return 'promote';
  if (previous === 'sideways' && next === 'upright' && tile.fullscreen && origin === 'rotation') return 'return';
}

export function phoneGuideTap(channelId: string, previewEnabled: boolean, tile: Pick<TileView, 'channelId' | 'state' | 'fullscreen'>, sideways = false) {
  return !sideways && previewEnabled && !tile.fullscreen && (tile.channelId !== channelId || tile.state !== 'playing')
    ? 'preview' : 'watch';
}

export function guideTapAction(activation: PhoneGuideActivation, channelId: string): string {
  return activation.playing === channelId ? activation.watch : activation.preview;
}

export function guideTapLabel(activation: PhoneGuideActivation | undefined, channelId: string, channelName: string) {
  if (!activation) return msg('ui.watchChannel', { channel: channelName });
  return `${channelName}, ${guideTapAction(activation, channelId)}`;
}
