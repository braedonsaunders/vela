import { shortGuideClock } from '@vela/skin/src/widgets/guide/channel-layout';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, type ComponentType, type RefAttributes, type RefObject } from 'react';
import { guideModelTrace, guideRailAt, localeContext } from '@vela/core';
import type { NativeSyntheticEvent, View } from 'react-native';
import { guideRowDelivery } from '@vela/skin/src/widgets/guide/native-data';
import type { NativeGuideProps, NativeGuideSurface } from '@vela/skin/src/widgets/guide/native-grid';
import register from '@amazon-devices/react-native-kepler/Libraries/Utilities/registerGeneratedViewConfig';
import { config } from './config';
import { vegaGuideFormat, type VegaGuideFormat } from './guide-format';
import { vegaGuideReadWindow } from './guide-window';
import { sendSurfaceCommand, useSurfaceArtwork, type ArtworkRequest } from './surface-artwork';
import { hasVegaSurface } from './surface-availability';

type NativeProps = Pick<NativeGuideProps, 'style' | 'onLayout' | 'onWindow' | 'onProgramme' | 'onExit'> & {
  onVelaArtwork: (event: NativeSyntheticEvent<ArtworkRequest>) => void;
  onDataApplied: (event: NativeSyntheticEvent<{ delivery: number; needsFull?: boolean }>) => void;
  onVisibilityApplied: (event: NativeSyntheticEvent<{ serial: string }>) => void;
  guideActive: boolean;
  guideDiagnostics: boolean;
  focusRequest: number;
  commandJSON: string;
};

const name = 'VelaGuide';
const events = Object.fromEntries([
  ['guideWindow', 'onWindow'],
  ['guideProgramme', 'onProgramme'],
  ['guideExit', 'onExit'],
  ['guideDataApplied', 'onDataApplied'],
  ['guideVisibilityApplied', 'onVisibilityApplied'],
  ['velaArtwork', 'onVelaArtwork'],
].flatMap(([event, prop]) => {
  const registration = { phasedRegistrationNames: { bubbled: prop, captured: prop + 'Capture' } };
  return [[event, registration], ['top' + event[0]!.toUpperCase() + event.slice(1), registration]];
}));

const available = hasVegaSurface('guideAvailable');
if (available) register(name, {
  uiViewClassName: name,
  validAttributes: { guideActive: true, guideDiagnostics: true, focusRequest: true, commandJSON: true },
  bubblingEventTypes: events,
});
const NativeGuide = name as unknown as ComponentType<NativeProps & RefAttributes<View>>;

function useLineup(ref: RefObject<View | null>, channels: NativeGuideProps['channels'],
  rail: NativeGuideProps['railRows'], active: boolean) {
  const lineup = rail ?? channels;
  const sent = useRef<typeof lineup | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => {
    if (!active || lineup === sent.current) return;
    const version = String(++generation.current);
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    const slice = () => {
      const start = performance.now();
      do {
        const end = Math.min(lineup.length, index + 128);
        const rows = [];
        for (let at = index; at < end; at++) {
          const channel = rail ? guideRailAt(rail, at)! : channels[at]!;
          const { id, number, name, group, failing } = channel;
          rows.push({ id, number, name, group, failing, favourite: 'favorite' in channel ? channel.favorite : channel.favourite });
        }
        const chunk = JSON.stringify(rows);
        sendSurfaceCommand(ref, 'lineup', [version, chunk, index === 0 ? '1' : '0', end === lineup.length ? '1' : '0']);
        index = end;
      } while (index < lineup.length && performance.now() - start < 8);
      if (index < lineup.length) { timer = setTimeout(slice, 0); return; }
      sent.current = lineup;
    };
    timer = setTimeout(slice, 0);
    return () => clearTimeout(timer);
  }, [ref, channels, rail, lineup, active]);
}

const VegaGuideSurface: NativeGuideSurface = ({ active, channels, railRows, data, subscribeData, subscribeVisibility, onRevealed, restoreFocusRef, command, onWindow, ...props }: NativeGuideProps) => {
  const ref = useRef<View>(null);
  useImperativeHandle(restoreFocusRef, () => () => sendSurfaceCommand(ref, 'restoreFocus'), []);
  const visibility = useRef(0);
  useLayoutEffect(() => subscribeVisibility?.(visible => {
    sendSurfaceCommand(ref, 'visibility', [visible ? '1' : '0', String(++visibility.current)]);
  }), [subscribeVisibility]);
  const onVisibilityApplied: NativeProps['onVisibilityApplied'] = useCallback(({ nativeEvent }) => {
    if (nativeEvent.serial === String(visibility.current)) onRevealed?.();
  }, [onRevealed]);
  const onArtwork = useSurfaceArtwork(ref, active);
  useLayoutEffect(() => {
    if (active) sendSurfaceCommand(ref, 'artworkReady');
  }, [active]);
  const tracedListings = useRef(false);
  useLineup(ref, channels, railRows, active);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      // This only requests a frame. The native view reads and renders its own clock.
      sendSurfaceCommand(ref, 'clock', []);
      timer = setTimeout(wake, 60_000 - Date.now() % 60_000 + 50);
    };
    timer = setTimeout(wake, 60_000 - Date.now() % 60_000 + 50);
    return () => clearTimeout(timer);
  }, [active]);
  const sender = useMemo(() => guideRowDelivery<NativeGuideProps['data']['rows'][number]>(), []);
  const previous = useRef<readonly unknown[]>([]);
  const [recovery, recover] = useReducer((serial: number) => serial + 1, 0);
  const encode = useCallback((data: NativeGuideProps['data'], format?: VegaGuideFormat) => {
    const started = props.diagnostics ? performance.now() : undefined;
    const { rows, drawings, ticks, ...frame } = data;
    const identity = [railRows ?? channels, data.startsAt, data.scale, data.row, recovery];
    const full = identity.some((value, i) => value !== previous.current[i]);
    previous.current = identity;
    const packet = sender.send(rows, full);
    const changed = new Set(packet.rows.map(row => row.id));
    const sample = drawings[0];
    const json = JSON.stringify({ ...frame, ticks: ticks.map(tick => ({ ...tick, shortLabel: shortGuideClock(tick.label) })), format, delivery: packet.delivery, rowDelta: { base: packet.base, keep: packet.keep },
      rows: packet.rows, drawings: drawings.filter(row => changed.has(row.channelId)),
      drawingStyle: sample && { colours: sample.colours, font: sample.font, titleSize: sample.titleSize, detailSize: sample.detailSize } });
    if (started !== undefined) guideModelTrace('native row encoding', Math.round((performance.now() - started) * 10) / 10, packet.rows.length, rows.length, packet.base);
    if (config.guideDiagnostics && !tracedListings.current && rows.some(row => row.cells.length)) {
      tracedListings.current = true;
      console.info('VelaVega phase guideListingsReady');
    }
    return { json, delivery: packet.delivery };
  }, [channels, railRows, props.diagnostics, recovery, sender]);
  const inFlight = useRef<{ delivery: number; settle(): void } | undefined>(undefined);
  const onDataApplied: NativeProps['onDataApplied'] = useCallback(({ nativeEvent }) => {
    if (sender.acknowledge(nativeEvent.delivery, Boolean(nativeEvent.needsFull))) recover();
    if (inFlight.current?.delivery === nativeEvent.delivery) inFlight.current.settle();
  }, [sender]);
  useLayoutEffect(() => {
    if (!active) return;
    let listening = true;
    let deliveryVersion = 0;
    const deliver = async (value: NativeGuideProps['data']) => {
      const version = ++deliveryVersion;
      const cancelled = () => !listening || version !== deliveryVersion;
      const format = await vegaGuideFormat(localeContext(), value.startsAt, value.minutes, cancelled);
      if (!ref.current || cancelled()) return;
      const { json, delivery } = encode(value, format);
      inFlight.current?.settle();
      return new Promise<void>(resolve => {
        const settle = () => {
          clearTimeout(timeout);
          if (inFlight.current?.delivery === delivery) inFlight.current = undefined;
          resolve();
        };
        const timeout = setTimeout(settle, 250);
        inFlight.current = { delivery, settle };
        sendSurfaceCommand(ref, 'data', [json]);
      });
    };
    const unsubscribe = subscribeData ? subscribeData(deliver) : undefined;
    if (!subscribeData) void deliver(data);
    return () => { listening = false; unsubscribe?.(); inFlight.current?.settle(); };
  }, [active, data, encode, subscribeData]);
  const commandJSON = useMemo(() => JSON.stringify(command), [command]);
  const readWindow: NativeGuideProps['onWindow'] = useCallback(({ nativeEvent }) => {
    onWindow({ nativeEvent: vegaGuideReadWindow(nativeEvent, (railRows ?? channels).length, data.minutes) });
  }, [onWindow, channels.length, railRows?.length, data.minutes]);
  return <NativeGuide
    ref={ref}
    onVelaArtwork={onArtwork}
    onDataApplied={onDataApplied}
    onVisibilityApplied={onVisibilityApplied}
    style={props.style}
    onLayout={props.onLayout}
    onWindow={readWindow}
    onProgramme={props.onProgramme}
    onExit={props.onExit}
    guideActive={!subscribeVisibility && active}
    guideDiagnostics={config.guideDiagnostics || props.diagnostics}
    focusRequest={command.focus ? command.serial : -1}
    commandJSON={commandJSON}
  />;
};
VegaGuideSurface.selfDrawn = true;
VegaGuideSurface.windowLogos = true;
VegaGuideSurface.timePaintGutter = 120;
VegaGuideSurface.rowDeltas = true;
VegaGuideSurface.directRowDelivery = true;
VegaGuideSurface.compactListings = true;
VegaGuideSurface.rowBudgetMs = 8;
VegaGuideSurface.retainWhileCovered = true;
VegaGuideSurface.acknowledgesReveal = true;
export const GuideSurface = available ? VegaGuideSurface : undefined;

export const GuideRowDrawing = undefined;
export const PagePaintSurface = undefined;
export const writeGuideTrace = undefined;
