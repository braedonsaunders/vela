// The Live TV route: the channel guide in the active document's shell. While this screen is the
// focused route the guide holds Live TV open (clock, listings and the one preview tile); pushing
// full watch over it or leaving releases the tile. A search hand-off (`?ch=&prog=&at=`) opens
// the guide on that programme's day, channel and time.
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Platform, Text, View, type TextStyle } from 'react-native';
import { guideFocus, msg } from '@vela/core';
import { useReturnFocus } from '@vela/skin';
import { TrackedHost } from '@vela/skin/src/host';
import { Guide, useLiveContext, useLiveSurface, useLiveView, type GuideFocus } from '@vela/skin/src/widgets/guide';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { useVela } from '../../src/vela';
import { router } from '../../src/router';
import { useSectionFocus } from '../../src/section-focus';

const backToHome = () => router.dismissTo('/');

export default function Live() {
  const { ch = '', prog = '', at = '', launch } = useLocalSearchParams<{ ch?: string; prog?: string; at?: string; launch?: string }>();
  const vela = useVela();
  const interactive = useContext(LaunchInteractive);
  const live = useLiveContext();
  const retain = live?.GuideSurface?.retainWhileCovered === true;
  const acknowledgesReveal = live?.GuideSurface?.acknowledgesReveal === true;
  const host = vela.host('live', 'live');
  const active = useSectionFocus() ?? false;
  useReturnFocus(active);
  const held = useGuideHeld();
  const opened = useRef(false);
  if (active && !held && vela.viewerReady) opened.current = true;
  const retainListings = retain && opened.current && vela.viewerReady && !held;
  useLayoutEffect(() => {
    if (!retainListings) return;
    if (active && acknowledgesReveal) live?.controller.revealGuide();
    else live?.controller.setGuideCovered(!active);
  }, [active, acknowledgesReveal, live?.controller, retainListings]);
  // Fetch listings while the page resolves its skin. Only the ready page owns the preview.
  const listingsActive = active && vela.viewerReady && !held;
  useLiveSurface('guide', listingsActive || retainListings, false);
  useLiveSurface('guide', listingsActive && interactive && !!host && host.env.landscapePhone !== true);
  const focus = useHandOff(ch, prog, at);
  if (!host || held) return <View style={{ flex: 1 }} />;
  // The page's own heading: the guide's programme titles are the headings below it.
  const guide = <Guide focus={focus} active={active || retainListings} onGridBack={launch === '1' ? backToHome : undefined} />;
  return <View style={{ flex: 1 }}>
    {Platform.OS === 'web' && <Text accessibilityRole="header" {...{ 'aria-level': 1 }} style={VISUALLY_HIDDEN}>{msg('ui.live')}</Text>}
    {retain ? <TrackedHost host={host}>{guide}</TrackedHost> : guide}
  </View>;
}

/** The page stays empty while a channel is about to cover it (LiveController.holdGuide). */
function useGuideHeld(): boolean {
  const controller = useLiveContext()?.controller;
  const subscribe = useCallback((changed: () => void) => controller?.subscribe(changed) ?? (() => {}), [controller]);
  const read = () => controller?.guideHeld === true;
  return useSyncExternalStore(subscribe, read, read);
}

/** A hand-off's channel and minute, once its day is the one the guide shows. */
function useHandOff(channelId: string, programmeId: string, at: string): GuideFocus | undefined {
  const live = useLiveContext();
  const { day } = useLiveView(Boolean(at));
  const archiveDays = live?.controller.catchUpOffer.maxDays ?? 0;
  const place = useMemo(() => (at ? guideFocus(at, Date.now(), undefined, archiveDays) : null), [at, archiveDays, channelId, programmeId]);
  const applied = useRef<{ controller: NonNullable<typeof live>['controller']; place: typeof place }>(undefined);
  useEffect(() => {
    if (!live || !place?.available) { applied.current = undefined; return; }
    if (applied.current?.controller === live.controller && applied.current.place === place) return;
    applied.current = { controller: live.controller, place };
    live.controller.chooseDay(place.day);
  }, [live, place]);
  if (!channelId) return undefined;
  if (place && (!place.available || place.day !== day)) return undefined;
  return { channelId, programmeId, minute: place ? place.minute : -1 };
}

const VISUALLY_HIDDEN = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' } as TextStyle;
