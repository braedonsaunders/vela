import { Stack } from 'expo-router';
import { useMemo } from 'react';
import { KeyboardFrameProvider, KeyboardViewport } from '@vela/skin/src/keyboard-viewport';
import { StatusBar } from 'expo-status-bar';
import { Platform, processColor, View } from 'react-native';
import { useSideInsets, useVela, VelaProvider } from '../src/vela';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { systemBarStyle } from '../src/system-bar-style';
import { AudioDock } from '../src/media/audio';
import { ReminderRouteLayer, SurfaceProvider, SurfaceToastLayer } from '../src/surfaces';
import { VisualizerProvider } from '../src/visualizer/host';
import { appRenderTier } from '../src/render-tier';
import { useInstalledWebInput } from '../src/installed-web-input';
import { navigatorPadsSystemBars } from '../src/screen-insets';
import { PhoneGuidePictureProvider } from '@vela/skin/src/widgets/guide/phone-picture';
import { PlaybackActivity } from '../src/playback-activity';
import { useAutomaticPreviewPictureInPicture } from '../src/automatic-picture-in-picture-preference';
import { AndroidUpdatesProvider } from '../src/android-updates';
import { captureNativePointer, noteNativeTouch } from '../src/data/platform';

// The render tier is a device constant the renderer reads from its first style on (device-tier.ts).
appRenderTier();

export default function Layout() {
  const automaticPreviewPiP = useAutomaticPreviewPictureInPicture();
  const viewport = (
    <KeyboardViewport style={{ backgroundColor: '#090b0e' }}>
      <VelaProvider>
        <SurfaceProvider>
          <VisualizerProvider>
            <SystemBar />
            <AudioDock>
              <AndroidUpdatesProvider><PhoneGuidePictureProvider automaticPreviewPiP={automaticPreviewPiP === true} supportsPreviewPiP={automaticPreviewPiP !== null}><Screens /></PhoneGuidePictureProvider></AndroidUpdatesProvider>
            </AudioDock>
          </VisualizerProvider>
        </SurfaceProvider>
      </VelaProvider>
    </KeyboardViewport>
  );
  return (
    <KeyboardFrameProvider>
      {captureNativePointer
        ? <View pointerEvents="box-none" style={{ flex: 1 }} onTouchStartCapture={noteNativeTouch} onPointerDownCapture={captureNativePointer}>{viewport}</View>
        : viewport}
    </KeyboardFrameProvider>
  );
}

const isIPad = Platform.OS === 'ios' && Platform.isPad;

function usePageStatusBarStyle() {
  const block = useVela().doc?.document.ui;
  const colour = useMemo(() => processColor(resolveUi(block).page), [block]);
  return systemBarStyle(typeof colour === 'number' ? colour : undefined);
}

function SystemBar() {
  const style = usePageStatusBarStyle();
  return isIPad ? null : <StatusBar style={Platform.OS === 'android' ? style : 'light'} />;
}

const sides0 = { paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 };

const playbackPresentation = {
  presentation: Platform.isTV ? 'containedModal' as const
    : Platform.OS === 'ios' || Platform.OS === 'android' ? 'fullScreenModal' as const : 'card' as const,
  ...(!Platform.isTV && (Platform.OS === 'ios' || Platform.OS === 'android') ? { statusBarHidden: true } : {}),
  ...(Platform.OS === 'android' ? { navigationBarHidden: true } : {}),
  contentStyle: { ...sides0, backgroundColor: '#000' },
};

function Screens() {
  useInstalledWebInput();
  // Content screens keep clear of system bars; playback owns a full-display surface.
  const sides = useSideInsets();
  const barStyle = usePageStatusBarStyle();
  const insets = useVela().safeArea;
  const bars = navigatorPadsSystemBars
    ? { paddingTop: insets.top, paddingBottom: insets.bottom } : {};
  const authWindow = {
    contentStyle: { paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, backgroundColor: '#090b0e' },
  };
  // With controller-based status bars, the current native screen sets iPad's icon colour.
  return (
    <Stack screenLayout={({ route, children }) => <ReminderRouteLayer>
      {route.name === '(sections)' || route.name === 'search' ? children
        : <PlaybackActivity route={route.name}><SurfaceToastLayer>{children}</SurfaceToastLayer></PlaybackActivity>}
    </ReminderRouteLayer>}
      screenOptions={{ headerShown: false, contentStyle: { ...sides, ...bars }, animation: 'fade',
      ...(isIPad ? { statusBarStyle: barStyle } : {}) }}>
      {navigatorPadsSystemBars && <Stack.Screen name="(sections)" options={{ contentStyle: { ...sides, ...bars, paddingTop: 0 } }} />}
      <Stack.Screen name="(auth)/sign-in" options={authWindow} />
      <Stack.Screen name="(auth)/connect" options={authWindow} />
      <Stack.Screen name="(auth)/sign-in-preview" options={authWindow} />
      <Stack.Screen
        name="title/[id]"
        // On a TV the title page is presented within the app's root view: react-native-tvos finds
        // the root view to move focus (a route's first focus, a preferred control), and a page
        // presented in a view controller of its own is outside it, so no focus request lands.
        options={{
          presentation: Platform.isTV ? 'containedTransparentModal' : 'transparentModal',
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
      {/* Playback must present above title/person modals. A card is pushed beneath their
          native controller on iOS and Android, hiding the playing film and its controls. */}
      <Stack.Screen name="watch/[id]" options={({ route }) =>
        (route.params as { guidePicture?: string } | undefined)?.guidePicture === '1'
          ? { ...playbackPresentation, presentation: 'card', animation: 'none' }
          : playbackPresentation} />
      <Stack.Screen name="play/app/[id]" options={playbackPresentation} />
      <Stack.Screen name="disc/[id]" options={playbackPresentation} />
      {/* The reader grows out of the book's cover over the page it opened from, so that page stays
          drawn beneath it (blocks/read/reader.tsx). Like playback it presents above the title modal, and
          it keeps clear of the system bars itself, so its paper runs beneath them. */}
      <Stack.Screen name="downloads" options={{ presentation: Platform.OS === 'ios' ? 'fullScreenModal' : 'card', contentStyle: sides0 }} />
      {/* Settings keeps clear of the system bars itself, as Downloads does. It presents as See all does, which can open it
          from its own profile menu: a card would be pushed beneath that modal. */}
      <Stack.Screen name="settings" options={{ presentation: Platform.isTV ? 'containedModal' : Platform.OS === 'ios' ? 'fullScreenModal' : 'card', contentStyle: sides0 }} />
      <Stack.Screen name="multiview" options={{ presentation: Platform.isTV ? 'containedModal' : Platform.OS === 'ios' || Platform.OS === 'android' ? 'fullScreenModal' : 'card', ...(Platform.OS === 'android' ? { statusBarHidden: true, navigationBarHidden: true } : {}), contentStyle: { paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, backgroundColor: '#000' } }} />
      <Stack.Screen name="read/[id]" options={{ presentation: Platform.isTV ? 'containedModal' : 'transparentModal', contentStyle: { ...sides0, backgroundColor: 'transparent' } }} />
      <Stack.Screen name="search" options={{ presentation: Platform.isTV ? 'containedModal' : 'card' }} />
      <Stack.Screen name="row/[id]" options={{ presentation: Platform.isTV ? 'containedModal' : Platform.OS === 'ios' ? 'fullScreenModal' : 'card' }} />
      {/* A game's page (Sports) opens over its section like a title page. */}
      <Stack.Screen
        name="game/[id]"
        options={{
          presentation: Platform.isTV ? 'containedTransparentModal' : 'transparentModal',
          contentStyle: { ...bars, backgroundColor: 'transparent' },
        }}
      />
      {/* A plugin screen's page (presentation: page) opens over its section like a title page. */}
      <Stack.Screen
        name="screen/[id]/[page]"
        options={{
          presentation: Platform.isTV ? 'containedTransparentModal' : 'transparentModal',
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
      <Stack.Screen name="person" options={{ presentation: Platform.isTV ? 'containedTransparentModal' : 'transparentModal', contentStyle: { backgroundColor: 'transparent' } }} />
    </Stack>
  );
}
