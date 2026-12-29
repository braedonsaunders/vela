import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ComponentRef, type ReactNode,
} from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import type { PlaybackPlan, Snapshot, VelaPlayerViewProps } from '@vela/player-api';
import { useGuideCovered, useLiveContext, useLiveTile } from './live';
import { keepsGuidePreview, phonePicturePlan, phonePicturePlayer, phonePictureSnapshot } from './phone-picture-plan';

type ViewRef = ComponentRef<typeof View>;
type Frame = { left: number; top: number; width: number; height: number };
type Preview = { frame: Frame; radius: number; chrome: ReactNode; shown: boolean; holdWhileHidden?: boolean };
type Watch = { view: VelaPlayerViewProps; chrome: ReactNode; frame: { top: number; right: number; bottom: number; left: number } };

const PictureContext = createContext<{
  measure(anchor: ViewRef, apply: (frame: Frame) => void): void;
  setPreview(value: Preview | null): void;
  setWatch(value: Watch | null): void;
  promote(channel: string): boolean;
  lastCommandId(): number;
  lastPreviewSnapshot(plan: PlaybackPlan | null): Snapshot | undefined;
  supportsPreviewPiP: boolean;
} | null>(null);

export function usePhoneGuidePicture() { return useContext(PictureContext); }

/** One player parent outside the route stack, with the guide and watch supplying its slots. */
export function PhoneGuidePictureProvider({ children, automaticPreviewPiP, supportsPreviewPiP = false }: {
  children: ReactNode;
  automaticPreviewPiP?: boolean;
  supportsPreviewPiP?: boolean;
}) {
  const live = useLiveContext();
  const tile = useLiveTile(true);
  const covered = useGuideCovered();
  const root = useRef<ViewRef>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [pictureInPictureWindow, setPictureInPictureWindow] = useState(false);
  const promoted = useRef<string | null>(null);
  const lastCommandId = useRef(0);
  const previewSnapshot = useRef<Snapshot | null>(null);
  const slotClear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(slotClear.current), []);
  const drawn = useRef<{ session: string; channel: string } | null>(null);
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
    measure: (anchor: ViewRef, apply: (frame: Frame) => void) => {
      anchor.measureInWindow((x, y, width, height) => {
        root.current?.measureInWindow((left, top) => {
          if (width > 0 && height > 0) apply({ left: x - left, top: y - top, width, height });
        });
      });
    },
    promote: (channel: string) => {
      if (drawn.current?.channel !== channel) return false;
      promoted.current = drawn.current.session;
      return true;
    },
  }));

  const retainedSession = useRef<string | undefined>(undefined);
  const previewShown = !!preview?.shown && !covered && !tile.fullscreen;
  const pipHeld = live?.controller.guidePictureInPictureHeld === true;
  const retainsPresentedSession = live?.controller.guidePreviewRetained === true &&
    retainedSession.current !== undefined && retainedSession.current === tile.plan?.sessionId;
  const plan = phonePicturePlan(tile, promoted.current,
    pipHeld || keepsGuidePreview(preview, covered, tile.muted, retainsPresentedSession), watch?.view.plan);
  const previewPip = !tile.fullscreen &&
    (pipHeld || automaticPreviewPiP && previewShown && tile.state === 'playing' && tile.picturePresented);
  const pipCandidate = previewPip ? plan?.sessionId : undefined;
  useLayoutEffect(() => {
    live?.controller.setPreviewPipCandidate(pipCandidate);
    return () => live?.controller.setPreviewPipCandidate(undefined);
  }, [live, pipCandidate]);
  const Player = live?.Player;
  useEffect(() => { if (!plan) setPictureInPictureWindow(false); }, [plan]);
  useLayoutEffect(() => {
    if (!watch && previewShown) {
      promoted.current = null;
      retainedSession.current = plan?.sessionId;
    }
    drawn.current = Player && previewShown && plan ? { channel: tile.channelId, session: plan.sessionId } : null;
  }, [Player, plan, previewShown, tile.channelId, watch]);
  const watchView = watch?.view;
  const previewSurface = !watch && !tile.fullscreen && !pictureInPictureWindow;
  const heldWatch = tile.fullscreen && !!plan;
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
      setPictureInPictureWindow(event.active && event.resizesWindow === true);
      if (watchView) watchView.onPictureInPicture?.(event);
      else live.controller.previewPictureInPicture(plan.sessionId, event.active, event.closed);
    },
    promotePreview: true, style: StyleSheet.absoluteFill,
  });

  const slots = useMemo(() => ({ ...context, supportsPreviewPiP }), [context, supportsPreviewPiP]);
  return <PictureContext.Provider value={slots}>
    <View ref={root} collapsable={false} style={{ flex: 1 }}>
      {children}
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 1 }]}>
        <View pointerEvents="none" collapsable={false} style={[
          StyleSheet.absoluteFill,
          !pictureInPictureWindow && watch?.frame,
          previewSurface && previewFrame && { right: undefined, bottom: undefined, ...previewFrame.frame, borderRadius: previewFrame.radius },
          { overflow: 'hidden', opacity: previewShown || heldWatch || watch || pictureInPictureWindow ? 1 : 0,
            backgroundColor: heldWatch || watch || pictureInPictureWindow ? '#000' : undefined },
        ]}>
          {player}
        </View>
        {previewShown && !pictureInPictureWindow && preview && <View pointerEvents="box-none" style={{ position: 'absolute', ...preview.frame }}>
          {preview.chrome}
        </View>}
        {watch && <View pointerEvents={pictureInPictureWindow ? 'none' : 'auto'}
          style={[StyleSheet.absoluteFill, { zIndex: 1, opacity: pictureInPictureWindow ? 0 : 1 }]}>{watch.chrome}</View>}
      </View>
    </View>
  </PictureContext.Provider>;
}

/** Measure after layout, including rotation. The slot never reads scroll offsets. */
export function PhoneGuidePreviewSlot({ height, radius, shown, chrome, holdWhileHidden }: {
  height: number;
  radius: number;
  shown: boolean;
  holdWhileHidden?: boolean;
  chrome: ReactNode;
}) {
  const picture = usePhoneGuidePicture();
  const anchor = useRef<ViewRef>(null);
  const [frame, setFrame] = useState<Frame>();
  const { width, height: windowHeight } = useWindowDimensions();
  const measure = useCallback(() => {
    if (anchor.current) picture?.measure(anchor.current, next => setFrame(old =>
      old && old.top === next.top && old.left === next.left && old.width === next.width && old.height === next.height ? old : next));
  }, [picture]);
  useLayoutEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [measure, shown, height, width, windowHeight]);
  useLayoutEffect(() => {
    if (frame) picture?.setPreview({ frame, radius, chrome, shown, holdWhileHidden });
  }, [picture, frame, radius, chrome, shown, holdWhileHidden]);
  useLayoutEffect(() => () => picture?.setPreview(null), [picture]);
  return <View ref={anchor} collapsable={false} onLayout={measure} style={{ height, aspectRatio: 16 / 9 }} />;
}

export function PhoneGuideWatchSlot({ view, chrome, frame }: Watch) {
  const picture = usePhoneGuidePicture();
  useLayoutEffect(() => { picture?.setWatch({ view, chrome, frame }); }, [picture, view, chrome, frame]);
  useLayoutEffect(() => () => picture?.setWatch(null), [picture]);
  return null;
}
