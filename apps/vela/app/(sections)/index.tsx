import { useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { focusElement, useHost, useLiveSurface } from '@vela/skin';
import { router } from 'expo-router';
import type { AndroidUpdater } from '@vela/core';
import { HostContext } from '@vela/skin/src/host';
import { AndroidUpdateNotice } from '@vela/skin/src/widgets/android-update';
import { useLiveTile } from '@vela/skin/src/widgets/guide/live';
import { useLook } from '@vela/skin/src/widgets/common/look';
import { Glyph } from '@vela/skin/src/widgets/guide/parts';
import Animated from 'react-native-reanimated';
import { declaredPageTop, useMeasuredPageTop } from '@vela/skin/src/page-header';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { DocumentScreen } from '../../src/screen';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { useVela } from '../../src/vela';
import { useSectionFocus } from '../../src/section-focus';
import { useAndroidUpdates } from '../../src/android-updates';
import { watchViewerVisibility } from '../../src/data/viewer-visibility';

export default function Home() {
  const vela = useVela();
  const interactive = useContext(LaunchInteractive);
  const focused = useSectionFocus() ?? false;
  const { store } = vela;
  const compatibilityError = useVelaState(state => state.home.code === 'unsupported_client_build' ? state.home.error : '');
  const announcement = useVelaState(state => state.appearance.value?.announcement ?? '');
  // The same element while the text is unchanged, so the route keeps its memo and its scroll.
  const lead = useMemo(() => announcement ? <Announcement text={announcement} /> : null, [announcement]);
  // Focus names the surface for the next ambient lifecycle event.
  useEffect(() => focused ? store.ambient.show({ kind: 'home' }) : undefined, [focused, store]);
  // A live home (`live.home`) holds the preview tile and listings only while home is the
  // visible route without a query.
  const env = vela.host('home', 'home')?.env;
  useLiveSurface('home', focused && interactive && vela.viewerReady && env?.canLive === true && !!vela.doc?.document.live?.home && env.query === '');
  const { updater, state: update } = useAndroidUpdates();
  return <DocumentScreen route="home" entry="home" sharedShell wrap={compatibilityError ? (_content, host) => {
    const ui = resolveUi(host.doc.document.ui);
    return <View accessibilityRole="alert" style={{ flex: 1, justifyContent: 'center', padding: 32, backgroundColor: ui.page }}>
      <Text style={{ color: ui.ink, fontSize: 24, textAlign: 'center' }}>{compatibilityError}</Text>
    </View>;
  } : updater ? (content, host, active) => <>
    {update?.phase === 'available' && active && interactive && vela.viewerReady && host.env.load === 'ready' && !host.env.query &&
      <HostContext.Provider value={host}>
        <HomeUpdateSlot key={update.update.version} updater={updater} version={update.update.version} />
      </HostContext.Provider>}
    {content}
  </> : undefined} lead={lead} />;
}

/** The owner's note, first in Home's own scroll so it moves away with the page: a small glass
 * capsule in the middle, as wide as its words, so it needs no skin's side margin and covers little
 * of the artwork. It takes no focus, so a TV remote moves straight to the rows. A skin's hero may
 * draw its artwork over the top of the page, so the note is raised above it. */
function Announcement({ text }: { text: string }) {
  const host = useHost();
  const look = useLook();
  const pageTop = useMeasuredPageTop(host);
  if (pageTop === null) return null;
  const padding = look.box({ padding: '14px 18px 6px' });
  const declaredTop = declaredPageTop(host);
  const topPadding = typeof padding.paddingTop === 'number' ? padding.paddingTop : 0;
  // Keep the skin's spacing wherever the capsule already clears the measured bar.
  const marginTop = declaredTop + topPadding >= pageTop ? declaredTop : pageTop;
  const capsule = look.layer({ 'max-width': '760px', padding: '9px 20px 9px 12px', 'border-radius': '22px', 'background-color': '$ui.glass',
    border: '1px solid $ui.glassEdge', 'backdrop-filter': 'blur(24px)', 'flex-direction': 'row', 'align-items': 'flex-start', gap: '11px' });
  return <Animated.View accessibilityRole="summary" pointerEvents="none" style={[{ zIndex: 1, alignItems: 'center' },
    padding, { marginTop }, look.motion('velaEnter0')]}>
    <View testID="home-announcement" style={[capsule.style, { overflow: 'hidden', flexShrink: 1 }]}>
      <View style={look.box({ 'flex-shrink': '0', width: '26px', height: '26px', 'border-radius': '999px', 'align-items': 'center', 'justify-content': 'center', 'background-color': '$ui.glassEdge' })}>
        <Glyph name="bell" size={look.px(14)} color={look.ui.accent} />
      </View>
      <Text style={[look.text({ 'font-size': '15px', 'line-height': '1.4', 'font-weight': '500' }), look.box({ 'padding-top': '2.5px' }), { flexShrink: 1 }]}>{text}</Text>
    </View>
  </Animated.View>;
}

function HomeUpdateSlot({ updater, version }: { updater: AndroidUpdater; version: string }) {
  const [away, setAway] = useState(true);
  useEffect(() => watchViewerVisibility(setAway), []);
  const busy = useVelaState(state => {
    const playback = state.playback.phase;
    const audio = state.audio.phase;
    return playback === 'starting' || playback === 'preparing' || playback === 'playing' ||
      audio === 'loading' || audio === 'buffering' || audio === 'playing' ||
      state.disc.status === 'starting' || state.disc.status === 'active' || !!state.previews.url ||
      (!state.downloads.hydrated && state.downloads.supported) ||
      state.downloads.items.some(item => item.status === 'downloading' || item.status === 'queued');
  });
  const tile = useLiveTile();
  const host = useHost();
  const pageTop = useMeasuredPageTop(host);
  if (pageTop === null || away || busy || tile.state === 'connecting' || tile.state === 'playing' || !!tile.plan) return null;
  return <UpdateNoticeOnce updater={updater} version={version} pageTop={pageTop} />;
}

function UpdateNoticeOnce({ updater, version, pageTop }: { updater: AndroidUpdater; version: string; pageTop: number }) {
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    if (updater.markNotice(version, true)) setShown(true);
  }, [updater, version]);
  if (!shown) return null;
  return <View style={{ marginTop: pageTop }}>
    <AndroidUpdateNotice version={version} update={() => {
      router.push('/settings');
      updater.act();
    }} dismiss={() => {
      focusElement('profile-menu-trigger');
      setShown(false);
    }} />
  </View>;
}
