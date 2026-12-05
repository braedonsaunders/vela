import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createVegaStack } from './stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { VelaProvider } from '../../vela/src/vela';
import { SurfaceProvider, SurfaceToasts } from '../../vela/src/surfaces';
import { appRenderTier } from '../../vela/src/render-tier';
import SignIn from '../../vela/app/(auth)/sign-in';
import Connect from '../../vela/app/(auth)/connect';
import Sections from '../../vela/app/(sections)/_layout';
import Title from '../../vela/app/title/[id]';
import Disc from '../../vela/app/disc/[id]';
import Watch from '../../vela/app/watch/[id]';
import Search from '../../vela/app/search';
import Row from '../../vela/app/row/[id]';
import Person from '../../vela/app/person';
import Collection from '../../vela/app/collection/[id]';
import PluginPage from '../../vela/app/screen/[id]/[page]';
import Game from '../../vela/app/game/[id]';
import Playlists from '../../vela/app/playlists';
import Libraries from '../../vela/app/libraries';
import Settings from '../../vela/app/settings';
import Multiview from '../../vela/app/multiview';
import { config } from './config';
import { reportMediaProbe } from './media-probe';
import { loadPreferences, loadSecrets } from './storage';
import { navigation } from './router';

const Stack = createVegaStack();
appRenderTier();

export function App() {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (config.probeMedia) void reportMediaProbe().catch(() => console.info('Vela Vega media probe unavailable'));
    void Promise.all([loadPreferences(config.skin), loadSecrets()])
      .then(() => setState('ready'), () => setState('error'));
  }, []);
  if (state !== 'ready') return <View style={{ flex: 1, backgroundColor: '#111' }}>
    {state === 'error' && <Text style={{ color: '#fff' }}>Vela could not read device storage.</Text>}
  </View>;
  return (
    <SafeAreaProvider>
      <NavigationContainer ref={navigation} theme={DarkTheme}>
        <VelaProvider>
          <SurfaceProvider>
            <Stack.Navigator initialRouteName="/sign-in">
              <Stack.Screen name="/sign-in" component={SignIn} initialParams={{ returnTo: config.returnTo }} />
              <Stack.Screen name="/connect" component={Connect} />
              <Stack.Screen name="/" component={Sections} />
              <Stack.Screen name="/calendar" component={Sections} />
              <Stack.Screen name="/live" component={Sections} />
              <Stack.Screen name="/library/[id]" component={Sections} />
              <Stack.Screen name="/screen/[id]" component={Sections} />
              <Stack.Screen name="/title/[id]" component={Title} />
              <Stack.Screen name="/disc/[id]" component={Disc} />
              <Stack.Screen name="/watch/[id]" component={Watch} />
              <Stack.Screen name="/search" component={Search} />
              <Stack.Screen name="/row/[id]" component={Row} />
              <Stack.Screen name="/person" component={Person} />
              <Stack.Screen name="/collection/[id]" component={Collection} />
              <Stack.Screen name="/screen/[id]/[page]" component={PluginPage} />
              <Stack.Screen name="/game/[id]" component={Game} />
              <Stack.Screen name="/playlists" component={Playlists} />
              <Stack.Screen name="/libraries" component={Libraries} />
              <Stack.Screen name="/settings" component={Settings} />
              <Stack.Screen name="/multiview" component={Multiview} />
            </Stack.Navigator>
            <SurfaceToasts />
          </SurfaceProvider>
        </VelaProvider>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
