import { Platform, processColor as convertColor, useWindowDimensions } from 'react-native';
import Animated, { useEvent } from 'react-native-reanimated';
import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';
import { Image, type ImageRef } from 'expo-image';
import { guideModelTrace } from '@vela/core';
import { createElement, memo, useCallback, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentType } from 'react';
import type { GuideRowDrawingProps, RowDrawing } from '@vela/skin/src/widgets/guide/drawing';

import type { PagePaintSurface as PagePaintComponent } from '@vela/skin/src/page-paint';
import type { ViewProps } from 'react-native';
import { retainedImage } from './retained-image';

// A day of listings names a few dozen colours tens of thousands of times, and React Native's own cache
// re-inserts the colour on every hit.
const convertedColors = new Map<string, ReturnType<typeof convertColor>>();
function processColor(value: string): ReturnType<typeof convertColor> {
  let color = convertedColors.get(value);
  if (color === undefined && !convertedColors.has(value)) {
    if (convertedColors.size >= 512) convertedColors.clear();
    convertedColors.set(value, color = convertColor(value));
  }
  return color;
}

export const writeGuideTrace = Platform.OS === 'ios' && process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1'
  ? requireNativeModule<{ writeGuideTrace(line: string): void }>('VelaGuide').writeGuideTrace
  : undefined;

const AndroidPagePaint = Platform.OS === 'android' && Platform.isTV
  ? requireNativeViewManager<ViewProps & { paint: string; image: ImageRef | null }>('VelaGuide', 'VelaPagePaintView') : undefined;

export const PagePaintSurface: PagePaintComponent | undefined = AndroidPagePaint && memo(function PagePaintSurface(props) {
  return createElement(PagePaintImage, { ...props, key: props.composition.uri });
});

function PagePaintImage({ composition, ...view }: React.ComponentProps<PagePaintComponent>) {
  const [owner] = useState(() => retainedImage(() => Image.loadAsync(composition.uri, { maxWidth: 1600, maxHeight: 900 })));
  const [image, setImage] = useState<ImageRef | null>(null);
  // Activity disconnects passive/layout effects, but keeps insertion effects
  // and host props until the keyed view is removed.
  useInsertionEffect(() => () => owner.dispose(), [owner]);
  useLayoutEffect(() => owner.connect(setImage), [owner]);
  const paint = useMemo(() => JSON.stringify({
    fill: processColor(composition.fill),
    layers: composition.layers.map(layer => 'colors' in layer
      ? { ...layer, colors: layer.colors.map(color => processColor(color)) }
      : layer),
  }), [composition]);
  return createElement(AndroidPagePaint!, { ...view, paint, image });
}

type NativeDrawing = Omit<RowDrawing, 'colours' | 'cells'> & {
  colours: Record<string, ReturnType<typeof processColor>>;
  cells: (Omit<RowDrawing['cells'][number], 'tone'> & { tone: ReturnType<typeof processColor> })[];
};
const Native = Platform.OS === 'ios' && Platform.isTV
  ? requireNativeViewManager<Omit<GuideRowDrawingProps, 'drawing'> & { drawing: NativeDrawing }>('VelaGuide') : undefined;

const AppleRow = memo(function AppleRow(props: GuideRowDrawingProps) {
  const drawing = useMemo(() => ({ ...props.drawing,
    colours: Object.fromEntries(Object.entries(props.drawing.colours).map(([key, value]) => [key, processColor(value)])),
    cells: props.drawing.cells.map(cell => ({ ...cell, tone: processColor(cell.tone || 'transparent') })),
  }), [props.drawing]);
  return Native ? createElement(Native, { ...props, drawing }) : null;
});

/** Drawing only. The host keeps all guide data, navigation and focus in shared TypeScript. */
export const GuideRowDrawing: ComponentType<GuideRowDrawingProps> | undefined = Native ? AppleRow : undefined;

import { guideRowDelivery } from '@vela/skin/src/widgets/guide/native-data';
import type { NativeGuideGroupStripProps, NativeGuideProps, NativeGuideSurface } from '@vela/skin/src/widgets/guide/native-grid';
type WireProps = Omit<NativeGuideProps, 'channels' | 'data' | 'groups' | 'foldProgress' | 'subscribeData'> & { lineup: string; data: string };
type GuideDeliveryEvent = { nativeEvent: { delivery: number; needsFull?: boolean } };
type GuideDeliveryView = { deliverData(json: string): Promise<void> };
const AndroidSurface = Platform.OS === 'android' && Platform.isTV
  ? requireNativeViewManager<Omit<WireProps, 'data'> & { ref?: React.Ref<GuideDeliveryView>; onDataApplied(event: GuideDeliveryEvent): void }>('VelaGuide') : undefined;
const AndroidTouchSurface = Platform.OS === 'android' && !Platform.isTV
  ? Animated.createAnimatedComponent(requireNativeViewManager<Omit<WireProps, 'onExit'> & {
    ref?: React.Ref<GuideDeliveryView>;
    groups?: string;
    onFoldProgress?: (event: { nativeEvent: { progress: number } }) => void;
    onDataApplied(event: GuideDeliveryEvent): void;
  }>('VelaGuide', 'VelaGuideTouchView')) : undefined;
const AndroidGroupStrip = AndroidTouchSurface
  ? requireNativeViewManager<{ tabs: string; selected: string; style: NativeGuideProps['style'];
    onPick(event: { nativeEvent: { id: string } }): void }>('VelaGuide', 'GuideTouchGroupStrip') : undefined;
const AppleSurface = Platform.OS === 'ios'
  ? requireNativeViewManager<WireProps & { onDataApplied?(event: GuideDeliveryEvent): void }>('VelaGuide', 'VelaGuideCollectionView') : undefined;
const appleRowDeltas = Platform.OS === 'ios' &&
  requireNativeModule<{ supportsGuideRowDeltas?: boolean }>('VelaGuide').supportsGuideRowDeltas === true;

function colours(palette: Record<string, string>) {
  return Object.fromEntries(Object.entries(palette).map(([key, value]) => [key, processColor(value)]));
}

function drawings(rows: NativeGuideProps['data']['drawings']) {
  return rows.map(drawing => ({ ...drawing, colours: colours(drawing.colours),
    cells: drawing.cells.map(cell => ({ ...cell, tone: processColor(cell.tone || 'transparent') })),
  }));
}

function useNativeGuideEncoder(props: NativeGuideProps, lineup?: number) {
  const sender = useMemo(() => guideRowDelivery<NativeGuideProps['data']['rows'][number]>(), []);
  const scope = useRef<readonly unknown[]>([]);
  const [recovery, recover] = useReducer((n: number) => n + 1, 0);
  const encode = useCallback((data: NativeGuideProps['data'], direct = false) => {
    const { rows, drawings: paint, chrome, android, touch, channelFailures, ...frame } = data;
    const started = Platform.OS === 'android' && frame.androidClock && process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? performance.now() : undefined;
    const identity = [props.channels, props.active, frame.startsAt, frame.scale, frame.row, touch?.nowList, Boolean(frame.androidClock), recovery];
    const full = identity.some((value, i) => value !== scope.current[i]);
    scope.current = identity;
    if (frame.androidClock && sender.repeats(rows, JSON.stringify({ ...frame, chrome, android, touch, channelFailures })) && !full && direct) return undefined;
    const packet = sender.send(rows, full || !frame.androidClock);
    const changed = new Set(packet.rows.map(row => row.id));
    const sample = paint[0];
    const failures = channelFailures && Object.fromEntries(Object.entries(channelFailures).map(([key, status]) =>
      [key, { ...status, fill: processColor(status.fill), ink: processColor(status.ink),
        railInk: processColor(status.railInk), railOnInk: processColor(status.railOnInk) }]));
    const json = JSON.stringify({ ...frame, channelFailures: failures, delivery: packet.delivery,
      ...(lineup !== undefined && { generation: packet.delivery, lineup }),
      ...(frame.androidClock && { rowDelta: { base: packet.base, keep: packet.keep } }),
      touch: touch && { ...touch, colours: colours(touch.colours) },
      chrome: colours(chrome), rows: packet.rows, drawings: drawings(paint.filter(row => changed.has(row.channelId))),
      drawingStyle: sample && { reminderIcon: sample.reminderIcon, reminderLabel: sample.reminderLabel, colours: colours(sample.colours), font: sample.font, titleSize: sample.titleSize, detailSize: sample.detailSize },
      android: android && { ...android, colours: colours(android.colours) },
    });
    if (started !== undefined) guideModelTrace('android row encoding', Math.round((performance.now() - started) * 10) / 10, packet.rows.length, rows.length, packet.base);
    return json;
  }, [props.channels, props.active, lineup, recovery, sender]);
  const onDataApplied = useCallback(({ nativeEvent }: GuideDeliveryEvent) => {
    if (sender.acknowledge(nativeEvent.delivery, Boolean(nativeEvent.needsFull))) recover();
  }, [sender]);
  return { encode, onDataApplied, lost: sender.lost };
}

function useNativeGuideData(props: NativeGuideProps, lineup?: number) {
  const { encode, onDataApplied } = useNativeGuideEncoder(props, lineup);
  return { data: useMemo(() => encode(props.data)!, [encode, props.data]), onDataApplied };
}

const AndroidGuide = AndroidSurface && Object.assign(memo(function AndroidGuide(props: NativeGuideProps) {
  const lineup = useMemo(() => {
    const generation = ++nextLineup;
    return { generation, json: encodeTvLineup(generation, props.channels) };
  }, [props.channels]);
  const { encode, onDataApplied, lost } = useNativeGuideEncoder(props, lineup.generation);
  const view = useRef<GuideDeliveryView>(null);
  const { channels: _channels, data, subscribeData, foldProgress: _fold, groups: _groups, ...surface } = props;
  useLayoutEffect(() => {
    const deliver = (value: NativeGuideProps['data']) => {
      const target = view.current;
      const json = target && encode(value, true);
      if (json) void target!.deliverData(json).catch(lost);
    };
    if (subscribeData) return subscribeData(deliver);
    deliver(data);
  }, [data, encode, subscribeData]);
  return createElement(AndroidSurface, { ...surface, lineup: lineup.json, ref: view, onDataApplied });
}), { selfDrawn: true, rowDeltas: true, directRowDelivery: true, retainWhileCovered: true });

// Native generations advance as the viewer switches groups. Reuse the unchanged rail payload.
const encodedTvChannels = new WeakMap<NativeGuideProps['channels'], { id: number; content: string }>();
let nextRail = 0;
function encodeTvLineup(generation: number, channels: NativeGuideProps['channels']) {
  let encoded = encodedTvChannels.get(channels);
  if (!encoded) {
    encoded = { id: ++nextRail, content: JSON.stringify(channels) };
    encodedTvChannels.set(channels, encoded);
  }
  return `${generation}:${encoded.id}:${encoded.content}`;
}

let nextLineup = 0;
const GroupStrip = AndroidGroupStrip && memo(function GroupStrip(props: NativeGuideGroupStripProps) {
  const { choices, label, look, side, small } = props;
  const { fontScale } = useWindowDimensions();
  const tabs = useMemo(() => JSON.stringify({ choices, label, role: 'tab',
    ink: processColor(look.ink), quiet: processColor(look.inkQuiet), accent: processColor(look.accent),
    font: look.font(550).fontFamily ?? '', bold: look.font(650).fontFamily ?? '',
    side: side + (small ? 0 : 6), gap: small ? 18 : 24,
  }), [choices, label, look, side, small]);
  return createElement(AndroidGroupStrip, { tabs, selected: props.selected,
    style: { height: 44 + Math.max(0, fontScale - 1) * 20, marginBottom: small ? 8 : 10 },
    onPick: ({ nativeEvent }) => props.onPick(nativeEvent.id) });
});

const AndroidTouchGuide = AndroidTouchSurface && Object.assign(memo(function AndroidTouchGuide(props: NativeGuideProps) {
  const { channels, data, subscribeData, foldProgress, groups, panelOpen: _panel, holdBack: _back, holdBackOutside: _outside, onExit: _exit, ...surface } = props;
  const groupsJson = useMemo(() => groups && JSON.stringify(groups), [groups]);
  const lineup = useMemo(() => {
    const generation = ++nextLineup;
    return { generation, json: JSON.stringify({ generation, channels }) };
  }, [channels]);
  const { encode, onDataApplied, lost } = useNativeGuideEncoder(props, lineup.generation);
  const view = useRef<GuideDeliveryView>(null);
  // Mount and switch presentation with a frame in the same native prop transaction as the lineup.
  // Subsequent row updates still use direct delivery and do not re-render the native wrapper.
  const nowList = data.touch?.nowList;
  const opening = useMemo(() => ({ frame: data, json: encode(data)! }), [lineup, nowList]);
  useLayoutEffect(() => {
    const deliver = (value: NativeGuideProps['data']) => {
      if (value === opening.frame) return;
      const target = view.current;
      const json = target && encode(value, true);
      if (json) void target!.deliverData(json).catch(lost);
    };
    if (subscribeData) return subscribeData(deliver);
    deliver(data);
  }, [data, encode, opening, subscribeData]);
  const fold = useEvent<{ progress: number }>(event => {
    'worklet';
    if (foldProgress) foldProgress.value = event.progress;
  }, ['onFoldProgress'], true);
  return createElement(AndroidTouchSurface, { ...surface, ref: view, lineup: lineup.json, data: opening.json, onDataApplied, groups: groupsJson, onFoldProgress: fold as never });
}), { selfDrawn: true, touch: true, settledTouchRowRunway: true, rowDeltas: true, directRowDelivery: true, nativeFold: true, nativeGroups: true, GroupStrip });

const AppleGuide = AppleSurface && Object.assign(memo(function AppleGuide(props: NativeGuideProps) {
  const lineup = useMemo(() => {
    const generation = ++nextLineup;
    return { generation, json: Platform.isTV
      ? encodeTvLineup(generation, props.channels)
      : JSON.stringify({ generation, channels: props.channels }) };
  }, [props.channels]);
  const { data, onDataApplied } = useNativeGuideData(props, lineup.generation);
  const { channels: _channels, foldProgress: _fold, groups: _groups, subscribeData: _subscribe, holdBack: _back, holdBackOutside: _outside, panelOpen, ...surface } = props;
  return createElement(AppleSurface, { ...surface, ...(Platform.isTV && { panelOpen }), lineup: lineup.json, data,
    ...(appleRowDeltas && { onDataApplied }) });
}), { touch: !Platform.isTV, settledTouchRowRunway: !Platform.isTV, rowDeltas: appleRowDeltas });

export const GuideSurface: NativeGuideSurface | undefined = AndroidGuide ?? AndroidTouchGuide ?? AppleGuide;
