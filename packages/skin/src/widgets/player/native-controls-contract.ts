import type { View, ViewProps } from 'react-native';
import type { SeekReason } from '@vela/protocol/types';

export interface ControlsTimeline {
  session: string;
  source: number;
  label: string;
  back: number;
  forward: number;
  marks: readonly number[];
  segments: readonly (readonly [number, number, string])[];
  live: boolean;
  liveLabel: string;
  livePrefix: string;
  endsAt: string;
  liveColor: string;
  wallOffset: number;
  barThickness: number;
  focusThickness: number;
  halo: string;
  previewWidth: number;
  popover: string;
  font?: string;
  fontSize: number;
  trackHeight: number;
  labelHeight: number;
  thumbRadius: number;
  strong: string;
  track: string;
  ink: string;
  secondary: string;
  accent: string;
  page: string;
}

export interface NativePlayerControlsProps extends ViewProps {
  model: ControlsTimeline;
  enabled: boolean;
  /** Whether the clock moves: also under a menu, which takes `enabled` away. */
  ticking: boolean;
  preferred: boolean;
  diagnostics: boolean;
  nextUp?: number;
  preview?: string;
  onCommit(event: { nativeEvent: { seconds: number; session: string; source: number; handled: boolean; reason?: SeekReason } }): void;
  onPreview(event: { nativeEvent: { request: number; session?: string; source?: number; seconds?: number } }): void;
  onTimelineFocus(event: { nativeEvent: { focused: boolean } }): void;
}

export interface ControlsButtonLook {
  ink: string;
  accent: string;
  hover: string;
  popover: string;
  tooltip: boolean;
  tooltipFont?: string;
  tooltipSize: number;
  radius: number;
  face: number;
  outlineWidth: number;
  outlineOffset: number;
  filled: boolean;
  selected: boolean;
  disabled: boolean;
  tv: boolean;
  still: boolean;
  label: string;
  id: string;
  toggle?: { session: string; source: number };
  /** A card: it fills its whole box, keeps its contents as they are and wears the outline inside its edge. */
  card?: { fill: string; focus: string };
}

export interface NativeControlsButtonProps extends ViewProps {
  model: ControlsButtonLook;
  preferred: boolean;
  nextForward?: number;
  nextDown?: number;
  diagnostics: boolean;
  onControlFocus(event: { nativeEvent: { focused: boolean } }): void;
  onControlPress(event: { nativeEvent: { id: string; paused?: boolean } }): void;
}

export type ControlsButtonView = React.ComponentType<NativeControlsButtonProps &
  React.RefAttributes<React.ComponentRef<typeof View> & { focusControl(): void }>>;

export interface NativeControlsLayerProps extends ViewProps {
  onControlMove?(event: { nativeEvent: { id?: string; previous?: string } }): void;
  shown: boolean;
  armed: boolean;
  /** Presses that open something else from the bare picture, so the layer stays away for them. */
  quietKeys?: readonly ('left' | 'right')[];
  still: boolean;
  diagnostics: boolean;
}

export interface NativeControlsVolumeProps extends ViewProps {
  level: number;
  label: string;
  track: number;
  knob: number;
  trackColor: string;
  ink: string;
  onVolume(event: { nativeEvent: { value: number; phase: 'begin' | 'move' | 'end' | 'cancel' } }): void;
}

/** A late view event cannot apply to a replacement source, even inside the same watch. */
export function sameNativeControlsSource(plan: { sessionId: string; sourceGeneration: number },
  event: { session?: string; source?: number }): boolean {
  return event.session === plan.sessionId && event.source === plan.sourceGeneration;
}
