import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ComponentRef, type ReactNode,
} from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { PlaybackPlan, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
import { playerFocusHost } from '../../tv-focus';
import { useGuideCovered, useLiveContext, useLiveTile } from './live';
import { heldGuidePicture, heldPicturePlayer, keepsGuidePreview, phonePicturePlan, phonePicturePlayer, phonePictureSnapshot } from './phone-picture-plan';

type ViewRef = ComponentRef<typeof View>;
type Frame = { left: number; top: number; width: number; height: number };
/** `scale` is what the page draws the slot at: the picture's chrome and corner follow it. */
type Preview = { frame: Frame; scale: number; geometry: object; radius: number; chrome: ReactNode; shown: boolean; holdWhileHidden?: boolean };
/** `onMenu`: a Menu press on a host that gives Back to the page focus is in, for the page this watch stands for. */
type Watch = { view: VelaPlayerViewProps; chrome: ReactNode; onMenu?(): void; frame: { top: number; right: number; bottom: number; left: number } };

const PictureContext = createContext<{
  measure(anchor: ViewRef, apply: (frame: Frame) => void, transformed?: boolean): void;
  setPreview(value: Preview | null): void;
  setWatch(value: Watch | null): void;
  promote(channel: string, includeHidden?: boolean): boolean;
  lastCommandId(): number;
  lastPreviewSnapshot(plan: PlaybackPlan | null): Snapshot | undefined;
  supportsPreviewPiP: boolean;
  geometry: object;
} | null>(null);

export function usePhoneGuidePicture() { return useContext(PictureContext); }

/** Behind the held picture until the first frame of its own. */
const WAITING = [StyleSheet.absoluteFill, { opacity: 0 }];

/** Notices hang from the top, so on a TV their layer needs no height, and covers nothing (see `layered`). */
const NOTICE_LINE = { position: 'absolute', top: 0, left: 0, right: 0, height: 0, zIndex: 2 } as const;

const HeldPictureContext = createContext(false);

/** The previous channel still stands in the preview, so tuning needs no spinner of its own. */
export function useHeldGuidePicture() { return useContext(HeldPictureContext); }

const AbovePictureContext = createContext<{ picturing: boolean; place(id: string, node: ReactNode): void } | null>(null);

/**
 * The shared picture draws above every route, so a route's own notice would lie under it.
 * While a picture shows, the notice is handed up here and drawn over it, beside any other route
 * notice; the return value is what the route still draws itself.
 */
export function useAbovePicture(node: ReactNode): ReactNode {
  const id = useId();
  const above = useContext(AbovePictureContext);
  const place = above?.picturing ? above.place : undefined;
  useLayoutEffect(() => {
    if (!place || !node) return;
    place(id, node);
    return () => place(id, null);
  }, [place, id, node]);
  return place ? null : node;
}

/** One player parent outside the route stack, with the guide and watch supplying its slots. */
export function PhoneGuidePictureProvider({ children, automaticPreviewPiP, supportsPreviewPiP = false }: {
  children: ReactNode;
  automaticPreviewPiP?: boolean;
  supportsPreviewPiP?: boolean;
}) {
  const live = useLiveContext();
  const tile = useLiveTile(true);
  const covered = useGuideCovered();
  const insets = useContext(SafeAreaInsetsContext);
  const { width, height } = useWindowDimensions();
  const [layout, setLayout] = useState<Frame>();
  const root = useRef<ViewRef>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [pip, setPip] = useState({ active: false, resizes: false });
  const [notices, setNotices] = useState<Readonly<Record<string, ReactNode>>>({});
  const place = useCallback((id: string, node: ReactNode) => setNotices(old => {
    const { [id]: _, ...rest } = old;
    return node ? { ...rest, [id]: node } : rest;
  }), []);
  const pictureInPictureWindow = pip.active && pip.resizes;
  const promoted = useRef<string | null>(null);
  /** The session whose picture already has the screen while the guide and the watch page catch up. */
  const [grown, setGrown] = useState<string | null>(null);
  const lastCommandId = useRef(0);
  const previewSnapshot = useRef<Snapshot | null>(null);
  const slotClear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(slotClear.current), []);
  const drawn = useRef<{ session: string; channel: string; shown: boolean } | null>(null);
  const [context] = useState(() => ({
    setPreview: (next: Preview | null) => {
      clearTimeout(slotClear.current);
      // A fold can move the anchor to the opposite side of the toolbar. Leave its
      // picture attached while the replacement anchor is measured.
      if (!next) slotClear.current = setTimeout(() => setPreview(null), 250);
      else setPreview(next);
    },
    lastCommandId: () => lastCommandId.current,
    lastPreviewSnapshot: (plan: PlaybackPlan | null) => phonePictureSnapshot(plan, previewSnapshot.current),
    setWatch: (next: Watch | null) => {
      if (next?.view.plan) promoted.current = next.view.plan.sessionId;
      if (next?.view.command) lastCommandId.current = Math.max(lastCommandId.current, next.view.command.id);
      setWatch(next);
    },
    measure: (anchor: ViewRef, apply: (frame: Frame) => void, transformed = false) => {
      const parent = root.current;
      if (!parent) return;
      if (transformed) {
        anchor.measureInWindow((x, y, width, height) => parent.measureInWindow((left, top) => {
          if (width > 0 && height > 0) apply({ left: x - left, top: y - top, width, height });
        }));
        return;
      }
      anchor.measureLayout(parent, (left, top, width, height) => {
        if (width > 0 && height > 0) apply({ left, top, width, height });
      }, () => {});
    },
    promote: (channel: string, includeHidden = false) => {
      if (drawn.current?.channel !== channel || !drawn.current.shown && !includeHidden) return false;
      promoted.current = drawn.current.session;
      setGrown(drawn.current.session);
      return true;
    },
  }));

  const retainedSession = useRef<string | undefined>(undefined);
  const watching = !!watch;
  const geometry = useMemo(() => ({}), [layout, width, height, insets?.top, insets?.bottom,
    insets?.left, insets?.right, watching, pip.active, pip.resizes]);
  const previewShown = !!preview?.shown && !covered && !tile.fullscreen;
  const previewPositioned = previewShown && grown !== tile.plan?.sessionId && preview?.geometry === geometry;
  const pipHeld = live?.controller.guidePictureInPictureHeld === true;
  const retainsPresentedSession = live?.controller.guidePreviewRetained === true &&
    retainedSession.current !== undefined && retainedSession.current === tile.plan?.sessionId;
  const plan = phonePicturePlan(tile, promoted.current,
    pipHeld || keepsGuidePreview(preview, covered, tile.muted, retainsPresentedSession), watch?.view.plan);
  const lastPicture = useRef<PlaybackPlan | undefined>(undefined);
  if (previewShown && tile.picturePresented && plan) lastPicture.current = plan;
  const held = heldGuidePicture(tile, lastPicture.current, plan, previewShown && !watch);
  if (!held && lastPicture.current?.sessionId !== plan?.sessionId) lastPicture.current = undefined;
  const previewPip = !tile.fullscreen &&
    (pipHeld || automaticPreviewPiP && previewShown && tile.state === 'playing' && tile.picturePresented);
  const pipCandidate = previewPip ? plan?.sessionId : undefined;
  useLayoutEffect(() => {
    live?.controller.setPreviewPipCandidate(pipCandidate);
    return () => live?.controller.setPreviewPipCandidate(undefined);
  }, [live, pipCandidate]);
  const Player = live?.Player;
  useEffect(() => { if (!plan) setPip(old => old.active ? { active: false, resizes: false } : old); }, [plan]);
  useLayoutEffect(() => {
    if (!watch && previewShown) {
      promoted.current = null;
      retainedSession.current = plan?.sessionId;
    }
    drawn.current = Player && !tile.fullscreen && plan
      ? { channel: tile.channelId, session: plan.sessionId, shown: previewShown } : null;
  }, [Player, plan, previewShown, tile.channelId, tile.fullscreen, watch]);
  useEffect(() => { if (tile.fullscreen) setGrown(null); }, [tile.fullscreen]);
  const watchView = watch?.view;
  const heldWatch = !!plan && (tile.fullscreen || grown === plan.sessionId);
  const previewSurface = !watch && !heldWatch && !tile.fullscreen && !pictureInPictureWindow;
  const retainedFrame = useRef<Preview | null>(null);
  if (preview) retainedFrame.current = preview;
  const previewFrame = preview ?? retainedFrame.current;
  const player = Player && plan && phonePicturePlayer(Player, plan, {
    ...(watchView ?? {
      ambient: true,
      systemMediaControls: false,
      previewPictureInPicture: previewPip,
      sound: { muted: tile.muted },
      onSnapshot: snapshot => {
        if (snapshot.sessionId === plan.sessionId) previewSnapshot.current = snapshot;
        live.controller.tileSnapshot(snapshot, tile.fullscreen ? 'watch' : 'preview');
      },
      onError: () => live.controller.tileFailed(plan.sessionId),
      onSessionRefresh: event => live.controller.tileFailed(event.sessionId, event.refusedRevision),
    }),
    onPictureInPicture: event => {
      setPip({ active: event.active, resizes: event.resizesWindow === true });
      if (watchView) watchView.onPictureInPicture?.(event);
      else live.controller.previewPictureInPicture(plan.sessionId, event.active, event.closed);
    },
    promotePreview: true, style: held ? WAITING : StyleSheet.absoluteFill,
  });
  const heldPlayer = Player && held && heldPicturePlayer(Player, held, StyleSheet.absoluteFill);

  const slots = useMemo(() => ({ ...context, supportsPreviewPiP, geometry }), [context, supportsPreviewPiP, geometry]);
  const picturing = !!watch || !!previewPositioned;
  const above = useMemo(() => ({ picturing, place }), [picturing, place]);
  // tvOS takes a view over a control as covering it, drawn or not, and then refuses it the remote. So this
  // layer stands only while it has something to show, and on a TV a preview's layer is as large as its picture.
  const layered = !!heldPlayer || !!player || !!previewPositioned || !!watch;
  const MenuFrame = playerFocusHost().MenuFrame;
  const Layer: NonNullable<typeof MenuFrame> = MenuFrame ?? View;
  const fitted = Platform.isTV && !watch && !heldWatch && !pictureInPictureWindow ? previewFrame?.frame : undefined;
  const previewAt = (frame: Frame) => fitted ? { ...frame, left: 0, top: 0 } : frame;
  return <PictureContext.Provider value={slots}><AbovePictureContext.Provider value={above}>
    <View ref={root} collapsable={false} style={{ flex: 1 }} onLayout={({ nativeEvent: { layout: box } }) =>
      setLayout(old => old?.left === box.x && old.top === box.y && old.width === box.width && old.height === box.height
        ? old : { left: box.x, top: box.y, width: box.width, height: box.height })}>
      {children}
      {layered && <Layer testID="shared-picture" collapsable={false} {...(MenuFrame && { takesMenu: !!watch, onMenu: () => watch?.onMenu?.() })}
        pointerEvents={Platform.isTV && !watch ? 'none' : 'box-none'}
        style={fitted ? { position: 'absolute', ...fitted, zIndex: 1 } : [StyleSheet.absoluteFill, { zIndex: 1 }]}>
        {/* One flat style: React Native compares lists entry by entry, and the picture that grows would lose the
            edges the preview had unset, and stand at no size at all until the watch page is built. */}
        <View pointerEvents="none" collapsable={false} style={StyleSheet.flatten([
          StyleSheet.absoluteFill,
          !pictureInPictureWindow && watch?.frame,
          previewSurface && previewFrame && { right: undefined, bottom: undefined, ...previewAt(previewFrame.frame), borderRadius: previewFrame.radius * previewFrame.scale },
          { overflow: 'hidden', opacity: previewPositioned || heldWatch || watch || pictureInPictureWindow ? 1 : 0,
            backgroundColor: heldWatch || watch || pictureInPictureWindow ? '#000' : undefined },
        ])}>
          {[heldPlayer, player]}
        </View>
        {previewPositioned && !pictureInPictureWindow && preview && <View pointerEvents="box-none" style={{ position: 'absolute', ...previewAt(preview.frame), ...(preview.scale !== 1 && {
          width: preview.frame.width / preview.scale, height: preview.frame.height / preview.scale,
          transform: [{ scale: preview.scale }], transformOrigin: 'left top',
        }) }}>
          <HeldPictureContext.Provider value={!!held}>{preview.chrome}</HeldPictureContext.Provider>
        </View>}
        {watch && <View pointerEvents={pictureInPictureWindow ? 'none' : 'auto'}
          style={[StyleSheet.absoluteFill, { zIndex: 1, opacity: pictureInPictureWindow ? 0 : 1 }]}>{watch.chrome}</View>}
      </Layer>}
      {pictureInPictureWindow ? null : Object.entries(notices).map(([id, notice]) =>
        <View key={id} pointerEvents="box-none" style={Platform.isTV ? NOTICE_LINE : [StyleSheet.absoluteFill, { zIndex: 2 }]}>{notice}</View>)}
    </View>
  </AbovePictureContext.Provider></PictureContext.Provider>;
}

/** Measure after layout, including rotation. The slot never reads scroll offsets. */
export function PhoneGuidePreviewSlot({ height, radius, shown, chrome, holdWhileHidden, transformed, pageTop, children }: {
  height: number;
  /** Where the page's content starts. Moving it moves the slot without a layout event of the slot's own. */
  pageTop: number;
  radius: number;
  shown: boolean;
  holdWhileHidden?: boolean;
  transformed?: boolean;
  chrome: ReactNode;
  /** What stays in the page under the picture. */
  children?: ReactNode;
}) {
  const picture = usePhoneGuidePicture();
  const anchor = useRef<ViewRef>(null);
  const geometry = picture?.geometry;
  const applyPreview = picture?.setPreview;
  const measureSlot = picture?.measure;
  const [measured, setMeasured] = useState<{ geometry: object; frame: Frame; scale: number }>();
  const currentGeometry = useRef(geometry);
  currentGeometry.current = geometry;
  const measure = useCallback(() => {
    const view = anchor.current;
    if (!view || !geometry) return;
    measureSlot?.(view, next => {
      if (anchor.current !== view || currentGeometry.current !== geometry) return;
      const scale = transformed ? next.height / height : 1;
      setMeasured(old => old?.geometry === geometry && old.scale === scale && old.frame.top === next.top && old.frame.left === next.left &&
        old.frame.width === next.width && old.frame.height === next.height ? old : { geometry, frame: next, scale });
    }, transformed);
  }, [geometry, measureSlot, transformed, height]);
  useLayoutEffect(() => {
    if (!shown) return;
    measure();
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [measure, shown, height, pageTop]);
  useLayoutEffect(() => {
    if (measured) applyPreview?.({ ...measured, radius, chrome, shown, holdWhileHidden });
  }, [applyPreview, measured, radius, chrome, shown, holdWhileHidden]);
  useLayoutEffect(() => () => applyPreview?.(null), [applyPreview]);
  return <View ref={anchor} collapsable={false} onLayout={measure} style={{ height, aspectRatio: 16 / 9 }}>{children}</View>;
}

export function PhoneGuideWatchSlot({ view, chrome, frame, onMenu }: Watch) {
  const setWatch = usePhoneGuidePicture()?.setWatch;
  useLayoutEffect(() => { setWatch?.({ view, chrome, frame, onMenu }); }, [setWatch, view, chrome, frame, onMenu]);
  useLayoutEffect(() => () => setWatch?.(null), [setWatch]);
  return null;
}
