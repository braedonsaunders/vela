// The Live TV route: the channel guide in the active document's shell. While this screen is the
// focused route the guide holds Live TV open. On touch, a covering route keeps the current
// preview until the viewer leaves the section. A search hand-off (`?ch=&prog=&at=`) opens the
// guide on that programme's day, channel and time.
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Dimensions, Platform, Text, View, type TextStyle } from 'react-native';
import { guideFocus, msg } from '@vela/core';
import { useReturnFocus } from '@vela/skin';
import { TrackedHost } from '@vela/skin/src/host';
import { Guide, useLiveContext, useLiveSurface, type GuideFocus } from '@vela/skin/src/widgets/guide';
import { usePhoneGuidePicture } from '@vela/skin/src/widgets/guide/phone-picture';
import { guidePhoneOrientation, type GuidePhoneOrientation } from '@vela/skin/src/widgets/guide/phone-layout';
import { guideRotationAction } from '@vela/skin/src/widgets/guide/phone-activation';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { isTvFormFactor } from '@vela/skin/src/tv-focus';
import { useVela } from '../../src/vela';
import { router } from '../../src/router';
import { SectionCurrentContext, useSectionFocus } from '../../src/section-focus';

const backToHome = () => router.dismissTo('/');

export type LiveParams = { ch?: string; prog?: string; at?: string; launch?: string };

export default function Live() {
  return <LiveSection params={useLocalSearchParams<LiveParams>()} />;
}

export function LiveSection({ params }: { params?: LiveParams }) {
  const { ch = '', prog = '', at = '', launch } = params ?? {};
  const vela = useVela();
  const interactive = useContext(LaunchInteractive);
  const live = useLiveContext();
  const retain = live?.GuideSurface?.retainWhileCovered === true;
  const acknowledgesReveal = live?.GuideSurface?.acknowledgesReveal === true;
  const host = vela.host('live', 'live');
  const active = useSectionFocus() ?? false;
  const currentSection = useContext(SectionCurrentContext);
  // On a TV the chosen guide takes the remote, rather than the top bar's Live TV keeping it.
  useReturnFocus(active, () => isTvFormFactor() && live?.controller.guideChosen === true);
  const held = useGuideHeld();
  const opened = useRef(false);
  if (active && !held && vela.viewerReady) opened.current = true;
  const retainPreview = host?.primaryInput === 'touch' && currentSection && opened.current && vela.viewerReady && !held;
  const retainListings = (retain || retainPreview) && opened.current && vela.viewerReady && !held;
  useLayoutEffect(() => {
    if (!retainPreview || !live) return;
    live.controller.retainGuidePreview(true);
    return () => live.controller.retainGuidePreview(false);
  }, [live?.controller, retainPreview]);
  useLayoutEffect(() => {
    if (!retainListings) return;
    if (active && acknowledgesReveal) live?.controller.revealGuide();
    else live?.controller.setGuideCovered(!active);
  }, [active, acknowledgesReveal, live?.controller, retainListings]);
  // Fetch listings while the page resolves its skin. Only the ready page owns the preview.
  const listingsActive = active && vela.viewerReady && !held;
  const orientation = guidePhoneOrientation(host?.env, Dimensions.get('screen'));
  const picture = usePhoneGuidePicture();
  const previousOrientation = useRef<GuidePhoneOrientation>(undefined);
  const controller = live?.controller;
  useLayoutEffect(() => {
    const previous = previousOrientation.current;
    previousOrientation.current = listingsActive && interactive ? orientation : undefined;
    if (!listingsActive || !interactive || !controller || !picture) return;
    const tile = controller.view().tile;
    if (guideRotationAction(previous, orientation, controller.guidePreviewEnabled, tile) === 'promote'
      && picture.promote(tile.channelId, true)) {
      controller.watch(tile.channelId, retain, true, 'rotation');
    }
  }, [controller, interactive, listingsActive, orientation, picture, retain]);
  useLiveSurface('guide', listingsActive || retainListings, false);
  useLiveSurface('guide', interactive && !!host && orientation !== 'sideways' && (retainPreview ||
    listingsActive && (host.env.phoneLayout || host.env.landscapePhone !== true)));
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

/** Keep the route's destination available while the guide changes days. */
function useHandOff(channelId: string, programmeId: string, at: string): GuideFocus | undefined {
  const archiveDays = useLiveContext()?.controller.catchUpOffer.maxDays ?? 0;
  return useMemo(() => {
    if (!channelId) return undefined;
    const place = at ? guideFocus(at, Date.now(), undefined, archiveDays) : null;
    if (place && !place.available) return undefined;
    return { channelId, programmeId, minute: place?.minute ?? -1, day: place?.day };
  }, [channelId, programmeId, at, archiveDays]);
}

const VISUALLY_HIDDEN = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' } as TextStyle;
