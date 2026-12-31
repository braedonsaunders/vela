// Plugin surfaces in the app frame (docs/plugin-screens.md: Surfaces): what their presses do here
// (the screen actions, and `watch`: tune a channel, or the primary target of an event the surface
// shows), the remote's play/pause for a visible toast, and the focused page's alert layer.
import { useIsFocused, usePathname } from 'expo-router';
import { router } from './router';
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useVela as useCore, useVelaState } from '@vela/core/react';
import { View } from 'react-native';
import { useBackHolding } from '@vela/skin/src/menu-key';
import { HostContext, useHost } from '@vela/skin/src/host';
import { usePlayerLook } from '@vela/skin/src/widgets/player/look';
import { SurfaceAppContext, type SurfaceApp } from '@vela/skin/src/surfaces/view';
import { useAbovePicture } from '@vela/skin/src/widgets/guide/phone-picture';
import { ReminderNoticeLayer, ReminderNoticeProvider, useReminderRemote } from '@vela/skin/src/surfaces/reminder-notice';
import { AppToasts, SurfaceAlertFeed } from '@vela/skin/src/surfaces/toasts';
import { HomeRowSurface, PluginSlotSurfaces, TitlePanels } from '@vela/skin/src/surfaces/slots';
import { SurfaceSlots, type SurfaceSlotViews } from '@vela/skin/src/render';
import { claimPlayPause } from '@vela/player';
import { useAppScreenActions } from './screen-actions';
import { useVela } from './vela';
import { surfaceToastPlacement } from './surface-toast-placement';

interface ToastChrome {
  title?: { path: string; controls: Record<string, number> };
  photosFullscreen: number;
}
const ToastChromeState = createContext<ToastChrome>({ photosFullscreen: 0 });
const SetToastChrome = createContext<React.Dispatch<React.SetStateAction<ToastChrome>> | null>(null);

export function useTitleToastChrome(active: boolean) {
  const path = usePathname();
  const set = useContext(SetToastChrome);
  useLayoutEffect(() => {
    if (!active) return;
    return () => set?.(current => current.title?.path === path ? { ...current, title: undefined } : current);
  }, [active, path, set]);
  return useCallback((control: string, bottom: number) => {
    if (!active || !(bottom > 0)) return;
    set?.(current => {
      const controls = current.title?.path === path ? current.title.controls : {};
      return controls[control] === bottom ? current : { ...current, title: { path, controls: { ...controls, [control]: bottom } } };
    });
  }, [active, path, set]);
}

export function useFullscreenPhotoToastDeferral(active: boolean) {
  const set = useContext(SetToastChrome);
  useLayoutEffect(() => {
    if (!active || !set) return;
    set(current => ({ ...current, photosFullscreen: current.photosFullscreen + 1 }));
    return () => set(current => ({ ...current, photosFullscreen: current.photosFullscreen - 1 }));
  }, [active, set]);
}

/** A record key's id (`channel:ch-1` -> `ch-1`). */
const bare = (value: string) => value.replace(/^(channel|event):/, '');
const NOOP = () => {};

export function SurfaceProvider({ children }: { children: ReactNode }) {
  const [chrome, setChrome] = useState<ToastChrome>({ photosFullscreen: 0 });
  const vela = useVela();
  const core = useCore();
  const host = vela.host('home', '');
  const screen = useAppScreenActions({ host, back: NOOP, setParams: NOOP });
  // Watch: the channel named, else the event's primary target (its record is in the pool: the
  // surface that offers Watch draws it).
  const watch = useCallback((args: Record<string, string>) => {
    const event = args.event ? core.screens.records.get(args.event.startsWith('event:') ? args.event : `event:${args.event}`)?.value : undefined;
    const primary = (event as { watch?: { primary?: { channelId?: string } } } | undefined)?.watch?.primary?.channelId;
    const channel = args.channel ? bare(args.channel) : primary ?? '';
    if (channel) router.navigate({ pathname: '/watch/[id]', params: { id: channel, kind: 'channel' } });
  }, [core]);
  const reminderWatch = useCallback(async (channelId: string) => {
    const reminderStart = await core.playback.stageReminderChannel(channelId);
    if (!reminderStart) throw new Error('Reminder tune unavailable');
    router.push({ pathname: '/watch/[id]', params: { id: channelId, kind: 'channel', reminderStart } });
  }, [core]);
  const value = useMemo<SurfaceApp>(() => ({ actions: { ...screen, watch }, claimPlayPause }), [screen, watch]);
  return (
    <SurfaceAppContext.Provider value={value}>
      <SurfaceAlertFeed />
      <SetToastChrome.Provider value={setChrome}>
        <ToastChromeState.Provider value={chrome}>
          <SurfaceSlots.Provider value={SLOTS}><ReminderNoticeProvider watch={reminderWatch}>{children}</ReminderNoticeProvider></SurfaceSlots.Provider>
        </ToastChromeState.Provider>
      </SetToastChrome.Provider>
    </SurfaceAppContext.Provider>
  );
}

/** Home rows, title panels and the published slots of built-in pages that plugins fill, drawn in their places. */
const SLOTS: SurfaceSlotViews = { row: HomeRowSurface, titlePanels: TitlePanels, slot: PluginSlotSurfaces };

const SIGNED_OUT = ['/sign-in', '/connect'];

/** Place one alert layer inside the focused native screen. In sections, the shell
 * wraps this layer so its menus still paint over the alerts. */
export function SurfaceToastLayer({ children, active }: { children: ReactNode; active?: boolean }) {
  const focused = useIsFocused();
  const shown = active ?? focused;
  return <View style={{ flex: 1 }}>
    {children}
    {useAbovePicture(useMemo(() => shown && <SurfaceToasts />, [shown]))}
  </View>;
}

/** The reminder is above the active route's chrome and picture, including taking its own native playback window. */
export function ReminderRouteLayer({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  const app = useVela();
  const pathname = usePathname();
  const origin = useVelaState(state => state.servers.list.find(server => server.id === state.auth.serverId)?.origin);
  const watching = pathname.startsWith('/watch/');
  const host = focused ? app.host(watching ? 'watch' : 'home', '') : null;
  const notice = useMemo(() => host &&
    <HostContext.Provider value={host}><ReminderNoticeLayer origin={origin} overPlayer={watching} /></HostContext.Provider>, [host, origin, watching]);
  return <View style={{ flex: 1 }}>
    {children}
    {useAbovePicture(notice)}
  </View>;
}

function SurfaceToasts() {
  const vela = useVela();
  const pathname = usePathname();
  const signedIn = !SIGNED_OUT.some(path => pathname.startsWith(path));
  const host = vela.host('home', '');
  if (!host || !signedIn) return null;
  return (
    <HostContext.Provider value={host}>
      <Placed pathname={pathname} />
    </HostContext.Provider>
  );
}

function Placed({ pathname }: { pathname: string }) {
  const look = usePlayerLook();
  const chrome = useContext(ToastChromeState);
  // Only a control open now blocks the keys: a Back a moment ago (from a library card to its tab)
  // does not, so Play/Pause right after it still reaches a playable alert.
  const menuHoldingBack = useBackHolding();
  const host = useHost();
  const { viewport } = host;
  const safeTop = viewport.insets.top;
  const placement = surfaceToastPlacement({
    pathname,
    sectionTop: safeTop + (look.small ? 64 : look.size(100)),
    titleFallbackBottom: safeTop + (look.small ? 124 : Math.max(viewport.height * 0.04, look.size(100)) + look.size(74)),
    titleControlsBottoms: chrome.title?.path === pathname ? Object.values(chrome.title.controls) : undefined,
    clearance: Math.max(12, look.size(14)),
    photoFullscreen: chrome.photosFullscreen > 0,
  });
  const right = (viewport.sides?.right ?? viewport.insets.right) + look.gutter;
  const keysBlocked = menuHoldingBack || host.env.flags.some(flag => flag === 'menu' || flag === 'more');
  const { bottom } = useReminderRemote();
  return <AppToasts look={look} {...placement} top={Math.max(placement.top, bottom && bottom + look.size(10))} right={right} keysBlocked={keysBlocked} />;
}
