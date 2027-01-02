import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { createElement, forwardRef, useRef, type ComponentRef, type RefAttributes } from 'react';
import { Platform, processColor, type View } from 'react-native';
import type {
  ControlsButtonView, NativeControlsButtonProps, NativeControlsLayerProps, NativeControlsVolumeProps, NativePlayerControlsProps,
} from '@vela/skin/src/widgets/player/native-controls-contract';

const available = (Platform.OS === 'android' || Platform.OS === 'ios') && !!requireOptionalNativeModule('VelaControls');

function usePayload(body: string): string {
  const previous = useRef({ body: '', generation: 0, payload: '' });
  if (previous.current.body !== body) {
    const generation = previous.current.generation + 1;
    previous.current = { body, generation, payload: JSON.stringify({ generation, body }) };
  }
  return previous.current.payload;
}

type ViewHandle = ComponentRef<typeof View>;
type TimelineWire = Omit<NativePlayerControlsProps, 'model'> & { payload: string };
const Timeline = available
  ? requireNativeViewManager<TimelineWire & RefAttributes<ViewHandle>>('VelaControls', 'NativePlayerControls')
  : undefined;

export const NativePlayerControls = Timeline ? forwardRef<ViewHandle, NativePlayerControlsProps>(
  function NativePlayerControls({ model, ...props }, ref) {
    const { strong, track, ink, secondary, accent, page, liveColor, halo, popover, segments, ...data } = model;
    const payload = usePayload(JSON.stringify({
      ...data, strong: processColor(strong), track: processColor(track), ink: processColor(ink),
      secondary: processColor(secondary), accent: processColor(accent), page: processColor(page),
      liveColor: processColor(liveColor), halo: processColor(halo), popover: processColor(popover),
      segments: segments.map(([start, end, color]) => [start, end, processColor(color)]),
    }));
    return createElement(Timeline, { ...props, ref, payload });
  },
) : undefined;

type ButtonWire = Omit<NativeControlsButtonProps, 'model'> & { payload: string };
type ButtonHandle = ViewHandle & { focusControl(): void };
const Button = available
  ? requireNativeViewManager<ButtonWire & RefAttributes<ButtonHandle>>('VelaControls', 'NativeControlsButton')
  : undefined;

export const NativeControlsButton: ControlsButtonView | undefined = Button
  ? forwardRef<ButtonHandle, NativeControlsButtonProps>(function NativeControlsButton({ model, ...props }, ref) {
    const { ink, accent, hover, popover, card, ...data } = model;
    const payload = usePayload(JSON.stringify({
      ...data, ink: processColor(ink), accent: processColor(accent), hover: processColor(hover), popover: processColor(popover),
      card: card && { fill: processColor(card.fill), focus: processColor(card.focus) },
    }));
    return createElement(Button, { ...props, ref, payload });
  }) : undefined;

export const NativeControlsLayer = available
  ? requireNativeViewManager<NativeControlsLayerProps>('VelaControls', 'NativeControlsLayer')
  : undefined;

type VolumeWire = Omit<NativeControlsVolumeProps, 'trackColor' | 'ink'> & { trackColor: number; ink: number };
const Volume = available ? requireNativeViewManager<VolumeWire>('VelaControls', 'NativeControlsVolume') : undefined;

export const NativeControlsVolume = Volume ? function NativeControlsVolume({ trackColor, ink, ...props }: NativeControlsVolumeProps) {
  return createElement(Volume, { ...props, trackColor: Number(processColor(trackColor)), ink: Number(processColor(ink)) });
} : undefined;
