import type { LiveEnv } from './vocabulary';
// How React reaches Live TV: the app provides one LiveController and the player view that draws
// the tile's picture; widgets read the controller's view and open their surface while on screen.
import type { VelaPlayerViewProps } from '@vela/player-api';
import {
  createContext,
  useContext,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import { sameGuideChrome, sameGuidePreview, type LiveController, type LiveView, type Surface } from './controller';
import type { NativeGuideSurface } from './native-grid';
import type { GuideRowDrawingProps } from './drawing';

interface LiveContextValue {
  controller: LiveController;
  /** Draws a session's picture; absent until the app has a player view, and then the tile stays off. */
  Player?: ComponentType<VelaPlayerViewProps>;
  /** The ambient player presents its first decoded buffer without waiting for a JS snapshot. */
  nativeFirstPicture?: boolean;
  GuideRow?: ComponentType<GuideRowDrawingProps>;
  GuideSurface?: NativeGuideSurface;
}

const LiveContext = createContext<LiveContextValue | null>(null);
const LivePendingContext = createContext(false);

/** Save-Data, where the platform reports it (the web's Network Information API). */
function saveData(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return connection?.saveData === true;
}

interface ProviderProps {
  /** The signed-in server's controller; null while signed out or where the server has no live TV. */
  controller: LiveController | null;
  /** The controller may still come: whoever would start a channel without it waits. */
  pending?: boolean;
  Player?: ComponentType<VelaPlayerViewProps>;
  nativeFirstPicture?: boolean;
  GuideRow?: ComponentType<GuideRowDrawingProps>;
  GuideSurface?: NativeGuideSurface;
  children: ReactNode;
}

/** Wraps the app (always, so the tree never remounts when a controller arrives). It follows the
 * foreground, reduced motion and Save-Data for the controller it is given. */
export function LiveProvider({ controller, pending = false, Player, nativeFirstPicture, GuideRow, GuideSurface, children }: ProviderProps) {
  useEffect(() => {
    controller?.setCanPreview(Player !== undefined);
  }, [controller, Player]);

  useEffect(() => {
    if (!controller) return;
    controller.setVisible(AppState.currentState !== 'background');
    const sub = AppState.addEventListener('change', state => controller.setVisible(state !== 'background'));
    return () => sub.remove();
  }, [controller]);

  useEffect(() => {
    if (!controller) return;
    let still = false;
    const apply = () => controller.setQuiet(still || saveData());
    AccessibilityInfo.isReduceMotionEnabled().then(on => {
      still = on;
      apply();
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', on => {
      still = on;
      apply();
    });
    apply();
    return () => sub.remove();
  }, [controller]);

  const value = useMemo(() => (controller ? { controller, Player, nativeFirstPicture, GuideRow, GuideSurface } : null),
    [controller, Player, nativeFirstPicture, GuideRow, GuideSurface]);
  return <LivePendingContext.Provider value={pending && !controller}>
    <LiveContext.Provider value={value}>{children}</LiveContext.Provider>
  </LivePendingContext.Provider>;
}

/** Whether this session's live controller is still being made. */
export function useLivePending(): boolean {
  return useContext(LivePendingContext);
}

/** The app's live controller and player, or null where the server has no live TV. */
export function useLiveContext(): LiveContextValue | null {
  return useContext(LiveContext);
}

const IDLE: LiveView = {
  load: 'idle',
  guide: null,
  day: 0,
  clock: '',
  zapping: '',
  tunedId: '',
  rememberedId: '',
  watchZap: '',
  tile: { state: 'off', channelId: '', muted: true, fullscreen: false, plan: null, command: null, failure: null, retrying: null },
};
const none = () => () => {};

export function useGuideCovered(): boolean {
  const live = useLiveContext();
  const controller = live?.controller;
  const canRetain = live?.GuideSurface?.retainWhileCovered === true;
  const read = useCallback(() => !!controller?.guideIsCovered &&
    (canRetain || controller.guidePreviewRetained), [canRetain, controller]);
  return useSyncExternalStore(controller?.subscribe ?? none, read, read);
}

/** Unlike route focus, this also changes when the app or browser tab goes away. */
export function useGuideInForeground(): boolean {
  const controller = useLiveContext()?.controller;
  const read = useCallback(() => controller?.guideInForeground !== false, [controller]);
  return useSyncExternalStore(controller?.subscribe ?? none, read, read);
}

/** The live view, re-rendering on every change; idle where there is no controller. */
export function useLiveView(active = true, chromeOnly = false, retainChrome = false): LiveView {
  const live = useContext(LiveContext);
  const controller = live?.controller;
  const retained = useRef({ controller, view: controller?.view() ?? IDLE });
  // Never keep another connection's data, even while the screen is covered.
  if (retained.current.controller !== controller) retained.current = { controller, view: controller?.view() ?? IDLE };
  const read = useCallback(() => {
    if (active && !(retainChrome && controller?.guideIsCovered)) {
      const next = controller?.view() ?? IDLE;
      if (!chromeOnly || controller?.guideView.filter === 'listed' || !sameGuideChrome(retained.current.view, next, true, !retainChrome)) {
        retained.current.view = next;
      }
    }
    return retained.current.view;
  }, [active, chromeOnly, controller, retainChrome]);
  return useSyncExternalStore(active ? controller?.subscribe ?? none : none, read, read);
}

/** Skin bindings read the monitor's visible state and the guide, without subscribing to playback plans. */
export function useLiveBindings(active = true): LiveEnv['live'] {
  const controller = useLiveContext()?.controller;
  const retained = useRef<{ controller: typeof controller; value: LiveEnv['live'] }>({ controller, value: undefined });
  if (retained.current.controller !== controller) retained.current = { controller, value: undefined };
  const read = useMemo(() => {
    return () => {
      if (!controller) return undefined;
      const previous = retained.current.value;
      if (!active || controller.guideIsCovered) return previous;
      const { load, guide, tunedId, zapping, clock, tile: { state, muted } } = controller.view();
      if (!previous || load !== previous.load || guide !== previous.guide || tunedId !== previous.tunedId
        || zapping !== previous.zapping || clock !== previous.clock || state !== previous.tile.state || muted !== previous.tile.muted) {
        retained.current.value = { load, guide, tunedId, zapping, clock, tile: { state, muted } };
      }
      return retained.current.value;
    };
  }, [controller, active]);
  return useSyncExternalStore(active ? controller?.subscribe ?? none : none, read, read);
}

/** Guide cache/clock changes cannot cause native player prop commits. */
export function useLiveTile(detailed = false, active = true): LiveView['tile'] {
  const live = useContext(LiveContext);
  const read = useMemo(() => {
    let previous = IDLE.tile;
    return () => {
      if (!active) return previous;
      const next = live?.controller.view().tile ?? IDLE.tile;
      const changed = detailed ? !sameGuidePreview(previous, next)
        : next.state !== previous.state || next.channelId !== previous.channelId || next.muted !== previous.muted
          || next.fullscreen !== previous.fullscreen || next.plan !== previous.plan || next.command !== previous.command;
      if (changed) previous = next;
      return previous;
    };
  }, [active, detailed, live?.controller]);
  return useSyncExternalStore(active ? live?.controller.subscribe ?? none : none, read, read);
}

/** Keeps a surface open while `active` (the screen holding it is focused). */
export function useLiveSurface(surface: Surface, active: boolean, preview = true): void {
  const controller = useContext(LiveContext)?.controller;
  useEffect(() => {
    if (!controller || !active) return;
    return controller.open(surface, preview);
  }, [controller, surface, active, preview]);
}
