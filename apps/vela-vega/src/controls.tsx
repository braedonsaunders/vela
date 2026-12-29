import {
  createContext, forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle,
  useLayoutEffect, useMemo, useRef, type ComponentType, type RefAttributes,
} from 'react';
import { I18nManager, type View } from 'react-native';
import register from '@amazon-devices/react-native-kepler/Libraries/Utilities/registerGeneratedViewConfig';
import type {
  ControlsButtonView, NativeControlsButtonProps, NativeControlsLayerProps, NativeControlsVolumeProps, NativePlayerControlsProps,
} from '@vela/skin/src/widgets/player/native-controls-contract';
import { subscribeVegaControlsClock } from '../../../modules/vela-player/src/vega/controls-clock';
import { sendSurfaceCommand } from './surface-artwork';
import { hasVegaSurface } from './surface-availability';
import { config } from './config';

type Common = { controlsRtl: boolean; controlsPreferred?: boolean; controlsEnabled?: boolean; controlsDiagnostics?: boolean };
type TimelineWire = Omit<NativePlayerControlsProps, 'model' | 'preferred' | 'enabled' | 'diagnostics' | 'nextUp' | 'preview'> &
  Common & { controlsModel: string; controlsPreview: string; nextFocusUp?: number };
type ButtonWire = Omit<NativeControlsButtonProps, 'model' | 'preferred' | 'diagnostics' | 'nextForward'> &
  Common & { controlsModel: string; nextFocusForward?: number };
type VolumeWire = Omit<NativeControlsVolumeProps, 'level' | 'label' | 'track' | 'knob' | 'trackColor' | 'ink'> &
  Common & { controlsModel: string };
type LayerWire = Omit<NativeControlsLayerProps, 'shown' | 'armed' | 'still' | 'diagnostics' | 'onControlMove'> &
  { controlsShown: boolean };

const available = hasVegaSurface('controlsAvailable');

function surface<P extends object>(name: string, attributes: string[], names: [string, string][] = []) {
  if (!available) return undefined;
  const bubblingEventTypes = Object.fromEntries(names.flatMap(([event, prop]) => {
    const registration = { phasedRegistrationNames: { bubbled: prop, captured: prop + 'Capture' } };
    return [[event, registration], ['top' + event[0]!.toUpperCase() + event.slice(1), registration]];
  }));
  register(name, {
    uiViewClassName: name,
    validAttributes: Object.fromEntries(attributes.map(key => [key, true])),
    bubblingEventTypes,
  });
  return name as unknown as ComponentType<P & RefAttributes<View>>;
}

const common = ['controlsModel', 'controlsRtl', 'controlsEnabled', 'controlsPreferred', 'controlsDiagnostics'];
const Timeline = surface<TimelineWire>('VelaTimeline', [...common, 'controlsPreview', 'nextFocusUp'], [
  ['controlsCommit', 'onCommit'], ['controlsPreview', 'onPreview'], ['controlsFocus', 'onTimelineFocus'],
]);
const Button = surface<ButtonWire>('VelaControlButton', [...common, 'nextFocusForward'], [
  ['controlsFocus', 'onControlFocus'], ['controlsPress', 'onControlPress'],
]);
const Volume = surface<VolumeWire>('VelaControlVolume', common, [['controlsVolume', 'onVolume']]);
const Layer = surface<LayerWire>('VelaControlsLayer', ['controlsShown']);

const FocusLayer = createContext<{
  shown: boolean;
  note?: (id: string, focused: boolean) => void;
} | null>(null);

type Action = { nativeEvent: { actionName: string } };
function adjust(ref: React.RefObject<View | null>, event: Action) {
  if (event.nativeEvent.actionName === 'increment') sendSurfaceCommand(ref, 'increment');
  else if (event.nativeEvent.actionName === 'decrement') sendSurfaceCommand(ref, 'decrement');
}

export const NativePlayerControls = Timeline && forwardRef<View, NativePlayerControlsProps>(function NativeTimeline({
  model, preferred, enabled, preview, nextUp, diagnostics, onTimelineFocus, onAccessibilityAction, ...props
}, forwarded) {
  const ref = useRef<View>(null);
  useImperativeHandle(forwarded, () => Object.assign(ref.current!, {
    requestTVFocus: () => sendSurfaceCommand(ref, 'focus'),
  }), []);
  const layer = useContext(FocusLayer);
  const payload = useMemo(() => JSON.stringify(model), [model]);
  useLayoutEffect(() => subscribeVegaControlsClock(model.session, model.source, sample => {
    try {
      const clock = sample ?? { session: model.session, source: model.source, unavailable: true };
      sendSurfaceCommand(ref, 'clock', [JSON.stringify(clock)]);
    } catch {
      // A Fabric node can disappear during a route change. The player stays independent.
    }
  }), [model.session, model.source]);
  if (!Timeline) return null;
  const shown = layer?.shown !== false;
  return <Timeline {...props} ref={ref}
    controlsModel={payload} controlsRtl={I18nManager.isRTL} controlsPreview={preview ?? ''}
    controlsDiagnostics={config.guideDiagnostics || diagnostics}
    controlsPreferred={preferred && shown} controlsEnabled={enabled && shown}
    nextFocusUp={nextUp} focusable={enabled && shown} accessible={shown} accessibilityRole="adjustable"
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={onAccessibilityAction ?? (event => adjust(ref, event))}
    onTimelineFocus={event => {
      if (layer?.note) layer.note(props.testID ?? 'player-scrub', event.nativeEvent.focused);
      else onTimelineFocus(event);
    }} />;
});

type ButtonHandle = View & { focusControl(): void };
const VegaButton = Button &&
  forwardRef<ButtonHandle, NativeControlsButtonProps>(function NativeButton({
    model, preferred, nextForward, diagnostics, onControlFocus, onAccessibilityTap, ...props
  }, forwarded) {
    const ref = useRef<View>(null);
    const layer = useContext(FocusLayer);
    const payload = useMemo(() => JSON.stringify(model), [model]);
    useImperativeHandle(forwarded, () => Object.assign(ref.current!, {
      focusControl: () => sendSurfaceCommand(ref, 'focus'),
    }), []);
    if (!Button) return null;
    const shown = layer?.shown !== false;
    return <Button {...props} ref={ref} controlsRtl={I18nManager.isRTL}
      controlsDiagnostics={config.guideDiagnostics || diagnostics}
      controlsModel={payload} controlsPreferred={preferred && shown} controlsEnabled={!model.disabled && shown}
      nextFocusForward={nextForward} accessible={shown} focusable={!model.disabled && shown} accessibilityRole="button"
      accessibilityState={{ disabled: model.disabled, selected: model.selected }}
      onAccessibilityTap={onAccessibilityTap ?? (() => sendSurfaceCommand(ref, 'activate'))}
      onControlFocus={event => {
        if (layer?.note) layer.note(model.id, event.nativeEvent.focused);
        else onControlFocus(event);
      }} />;
  });

// The Vega host ref and the shared React Native ref expose the same View handle at runtime.
export const NativeControlsButton = VegaButton as unknown as ControlsButtonView | undefined;

export const NativeControlsVolume = Volume && Object.assign(memo(function NativeVolume({
  level, label, track, knob, trackColor, ink, onAccessibilityAction, ...props
}: NativeControlsVolumeProps) {
  const ref = useRef<View>(null);
  const shown = useContext(FocusLayer)?.shown !== false;
  const payload = useMemo(() => JSON.stringify({ level, label, track, knob, trackColor, ink }), [level, label, track, knob, trackColor, ink]);
  if (!Volume) return null;
  return <Volume {...props} ref={ref} controlsRtl={I18nManager.isRTL} controlsModel={payload}
    controlsDiagnostics={config.guideDiagnostics}
    controlsEnabled={shown} accessible={shown} focusable={shown} accessibilityRole="adjustable"
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={onAccessibilityAction ?? (event => adjust(ref, event))} />;
}), { remoteAdjustable: true as const });

export const NativeControlsLayer: ComponentType<NativeControlsLayerProps> | undefined = Layer && memo(function NativeLayer({
  shown, onControlMove, children, armed: _armed, still: _still, diagnostics: _diagnostics, ...props
}: NativeControlsLayerProps) {
  const pending = useRef<string | undefined>(undefined);
  const reported = useRef<string | undefined>(undefined);
  const scheduled = useRef<number | undefined>(undefined);
  const deliver = useRef(onControlMove);
  deliver.current = onControlMove;
  useEffect(() => () => {
    if (scheduled.current !== undefined) cancelAnimationFrame(scheduled.current);
  }, []);
  const note = useCallback((id: string, focused: boolean) => {
    if (focused) pending.current = id;
    else if (pending.current === id) pending.current = undefined;
    else return;
    if (scheduled.current !== undefined) return;
    scheduled.current = requestAnimationFrame(() => {
      scheduled.current = undefined;
      const previous = reported.current, next = pending.current;
      if (previous === next) return;
      reported.current = next;
      deliver.current?.({ nativeEvent: { id: next, previous } });
    });
  }, []);
  const context = useMemo(() => ({ shown, note: onControlMove ? note : undefined }), [shown, note, !!onControlMove]);
  if (!Layer) return null;
  return <FocusLayer.Provider value={context}>
    <Layer {...props} controlsShown={shown} pointerEvents={shown ? 'box-none' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}>{children}</Layer>
  </FocusLayer.Provider>;
});
