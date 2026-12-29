import { BaseNavigationContainer, DarkTheme } from '@react-navigation/native';
import { createVegaStack } from './stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { VelaProvider } from '../../vela/src/vela';
import { SurfaceProvider, SurfaceToastLayer } from '../../vela/src/surfaces';
import { appRenderTier } from '../../vela/src/render-tier';
import SignIn from '../../vela/app/(auth)/sign-in';
import Connect from '../../vela/app/(auth)/connect';
import Sections from '../../vela/app/(sections)/_layout';
import { config } from './config';
import { reportMediaProbe } from './media-probe';
import { loadPreferences, loadSecrets } from './storage';
import { holdBack } from '@vela/skin/src/menu-key';
import { navigation, router } from './router';
import { isSectionScreen } from './route-path';

const Stack = createVegaStack();
appRenderTier();

let bundleReadyAt = 0;
export function markBundleReady() {
  bundleReadyAt = Date.now();
}

function RuntimeInteractive() {
  const homeReady = useVelaState(state => state.home.value !== undefined);
  useEffect(() => {
    if (!homeReady) return;
    const runtime = globalThis as typeof globalThis & { HermesInternal?: { ttiReached?(): void } };
    runtime.HermesInternal?.ttiReached?.();
  }, [homeReady]);
  return null;
}

export function App() {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const sectionReached = useRef(false);
  const storageTiming = useRef<{ began: number; ready: number }>(undefined);
  const traceSection = () => {
    if (!config.guideDiagnostics || sectionReached.current) return;
    const route = navigation.getCurrentRoute();
    if (!route || !isSectionScreen(route.name)) return;
    sectionReached.current = true;
    const timing = storageTiming.current;
    console.info(`VelaVega phase signedInSection bundle_at_ms=${bundleReadyAt} storage_at_ms=${timing?.began ?? 0} ready_at_ms=${timing?.ready ?? 0} section_at_ms=${Date.now()}`);
  };
  // BaseNavigationContainer leaves the remote to the shared Back dispatcher.
  // Consume Back even if navigation has no history, to suppress the OS default exit.
  useEffect(() => holdBack(() => {
    router.back();
    return true;
  }, { unhandled: true }), []);
  useEffect(() => {
    const storageStartedAt = config.guideDiagnostics ? Date.now() : 0;
    if (config.probeMedia) void reportMediaProbe().catch(() => console.info('Vela Vega media probe unavailable'));
    void Promise.all([loadPreferences(config.skin), loadSecrets()])
      .then(() => {
        if (config.guideDiagnostics) {
          const ready = Date.now();
          storageTiming.current = { began: storageStartedAt, ready };
          console.info(`VelaVega phase storageReady bundle_at_ms=${bundleReadyAt} storage_at_ms=${storageStartedAt} ready_at_ms=${ready}`);
        }
        setState('ready');
      }, () => setState('error'));
  }, []);
  if (state !== 'ready') return <View style={{ flex: 1, backgroundColor: '#111' }}>
    {state === 'error' && <Text style={{ color: '#fff' }}>Vela could not read device storage.</Text>}
  </View>;
  return (
    <SafeAreaProvider>
      <BaseNavigationContainer ref={navigation} theme={DarkTheme} onReady={traceSection} onStateChange={traceSection}>
        <VelaProvider>
          <RuntimeInteractive />
          <SurfaceProvider>
            <Stack.Navigator initialRouteName="/sign-in" screenLayout={({ route, children }: { route: { name: string }; children: ReactNode }) => isSectionScreen(route.name)
              ? children
              : <SurfaceToastLayer>{children}</SurfaceToastLayer>}>
              <Stack.Screen name="/sign-in" component={SignIn} initialParams={{ returnTo: config.returnTo }} />
              <Stack.Screen name="/connect" component={Connect} />
              <Stack.Screen name="/" component={Sections} />
              <Stack.Screen name="/calendar" component={Sections} />
              <Stack.Screen name="/live" component={Sections} />
              <Stack.Screen name="/library/[id]" component={Sections} />
              <Stack.Screen name="/screen/[id]" component={Sections} />
              <Stack.Screen name="/title/[id]" getComponent={() => require('../../vela/app/title/[id]').default} />
              <Stack.Screen name="/disc/[id]" getComponent={() => require('../../vela/app/disc/[id]').default} />
              <Stack.Screen name="/watch/[id]" getComponent={() => require('../../vela/app/watch/[id]').default} />
              <Stack.Screen name="/search" getComponent={() => require('../../vela/app/search').default} />
              <Stack.Screen name="/row/[id]" getComponent={() => require('../../vela/app/row/[id]').default} />
              <Stack.Screen name="/person" getComponent={() => require('../../vela/app/person').default} />
              <Stack.Screen name="/collection/[id]" getComponent={() => require('../../vela/app/collection/[id]').default} />
              <Stack.Screen name="/screen/[id]/[page]" getComponent={() => require('../../vela/app/screen/[id]/[page]').default} />
              <Stack.Screen name="/game/[id]" getComponent={() => require('../../vela/app/game/[id]').default} />
              <Stack.Screen name="/playlists" getComponent={() => require('../../vela/app/playlists').default} />
              <Stack.Screen name="/libraries" getComponent={() => require('../../vela/app/libraries').default} />
              <Stack.Screen name="/settings" getComponent={() => require('../../vela/app/settings').default} />
              <Stack.Screen name="/multiview" getComponent={() => require('../../vela/app/multiview').default} />
            </Stack.Navigator>
          </SurfaceProvider>
        </VelaProvider>
      </BaseNavigationContainer>
    </SafeAreaProvider>
  );
}
