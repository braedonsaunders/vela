import type { Ref } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { VelaPlayerProps } from './types';

export * from './types';
export * from './caption-geometry';
export * from './fullscreen';
export * from './media-attachment';

/** React Native styling belongs to the view, not the browser media host. */
export interface VelaPlayerViewProps extends VelaPlayerProps {
  /** A guide view prepared to become the watch view in place. Fixed for the view's lifetime. */
  promotePreview?: boolean;
  /** The playing guide preview can be taken into its host's PiP window. */
  previewPictureInPicture?: boolean;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<PlayerViewHandle>;
}

export interface BufferedSeek {
  id: number;
  afterId: number;
  seconds: number;
  sessionId: string;
  sourceGeneration: number;
  seekGeneration: number;
  pathId: string;
}

export interface PlayerViewHandle {
  /** Optional early delivery of a command that also travels through the command prop. */
  bufferedSeek?(seek: BufferedSeek): void;
}
