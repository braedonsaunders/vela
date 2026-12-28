import { createNavigatorFactory, StackRouter, useNavigationBuilder } from '@react-navigation/native';
import type { ReactElement, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { retainsVegaRoute, routeVisibility } from './route-path';

export { routeVisibility };

function VegaStack({ children, initialRouteName, screenLayout }: {
  children: ReactNode;
  initialRouteName: string;
  screenLayout?: (props: { route: { name: string }; children: ReactElement }) => ReactElement;
}) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, { children, initialRouteName, screenLayout });

  return (
    <NavigationContent>
      <View style={styles.root}>
        {state.routes.map((route, index) => {
          if (!retainsVegaRoute(state.routes, state.index, index)) return null;
          const visibility = routeVisibility(state.routes, state.index, index);
          return (
            <View
              key={route.key}
              // Keep Fabric's parent for the retained guide when its opacity changes.
              collapsable={route.name !== '/live'}
              pointerEvents={visibility === 'active' ? 'auto' : 'none'}
              importantForAccessibility={visibility === 'active' ? 'auto' : 'no-hide-descendants'}
              style={visibility !== 'hidden' ? styles.screen : route.name === '/live' ? styles.retainedGuide : styles.hidden}
            >
              {descriptors[route.key].render()}
            </View>
          );
        })}
      </View>
    </NavigationContent>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#090b0e' },
  screen: StyleSheet.absoluteFillObject,
  hidden: { display: 'none' },
  retainedGuide: { ...StyleSheet.absoluteFillObject, opacity: 0 },
});

export const createVegaStack = createNavigatorFactory(VegaStack);
