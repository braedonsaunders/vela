import { createNavigationContainerRef, StackActions, useNavigation, useNavigationState, useRoute } from '@react-navigation/native';
import { createElement, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import Calendar from '../../vela/app/(sections)/calendar';
import Live from '../../vela/app/(sections)/live';
import PluginScreen from '../../vela/app/(sections)/screen/[id]';
import { formatVegaPathname, resolveVegaHref, sectionNavigationState, vegaRoutes, vegaRouteSegments, type VegaHref, type VegaRouteParams } from './route-path';

export { useFocusEffect, useIsFocused, useNavigation, usePreventRemove } from '@react-navigation/native';
export { formatVegaPathname, resolveVegaHref, useRoute };

export type Href = VegaHref;
export const navigation = createNavigationContainerRef<Record<string, VegaRouteParams | undefined>>();
export const routes = vegaRoutes;

/** The shared Expo Router hook refers to the container mounted by App. */
// Expo Router's container also dispatches synchronously; this one always does.
const container = Object.assign(navigation, {
  dispatchSync: (action: Parameters<typeof navigation.dispatch>[0]) => navigation.dispatch(action),
});
export function useNavigationContainerRef() {
  return container;
}

function dispatch(action: 'push' | 'replace' | 'popTo', href: Href) {
  const { name, params } = resolveVegaHref(href);
  if (!navigation.isReady() || !routes.some(route => route === name)) return;
  if (action === 'popTo') {
    const state = navigation.getRootState();
    const exists = state?.routes.some(route => route.name === name);
    if (!exists) {
      navigation.dispatch(StackActions.replace(name, params));
      return;
    }
  }
  navigation.dispatch(StackActions[action](name, params));
}

export const router = {
  push: (href: Href) => dispatch('push', href),
  navigate: (href: Href) => {
    const { name, params } = resolveVegaHref(href);
    if (navigation.isReady() && routes.some(route => route === name)) navigation.navigate(name, params);
  },
  replace: (href: Href) => dispatch('replace', href),
  dismissTo: (href: Href) => dispatch('popTo', href),
  dismiss: () => { if (navigation.canGoBack()) navigation.goBack(); },
  dismissAll: () => { if (navigation.isReady()) navigation.dispatch(StackActions.popToTop()); },
  back: () => { if (navigation.canGoBack()) navigation.goBack(); },
  canGoBack: () => navigation.isReady() && navigation.canGoBack(),
  canDismiss: () => navigation.isReady() && navigation.canGoBack(),
  setParams: (params: VegaRouteParams) => { if (navigation.isReady()) navigation.setParams(params); },
};

export function usePathname() {
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!navigation.isReady()) return '/sign-in';
      const route = navigation.getCurrentRoute();
      if (!route) return '/sign-in';
      return formatVegaPathname(route.name, route.params as VegaRouteParams | undefined);
    },
  );
}

export function useSegments() {
  const name = useSyncExternalStore(subscribe, () =>
    (navigation.isReady() && navigation.getCurrentRoute()?.name) || '/sign-in');
  return useMemo(() => vegaRouteSegments(name), [name]);
}

function subscribe(update: () => void) {
  const ready = navigation.addListener('ready', update);
  const state = navigation.addListener('state', update);
  return () => { ready(); state(); };
}

function rootState() {
  return navigation.isReady() ? navigation.getRootState() : undefined;
}

export function useRootNavigationState() {
  const [state, setState] = useState(rootState);
  useLayoutEffect(() => {
    const update = () => setState(rootState());
    const unsubscribe = subscribe(update);
    update();
    return unsubscribe;
  }, []);
  return state;
}

export function useLocalSearchParams<T>() {
  return (useRoute().params ?? {}) as T;
}

export function Redirect({ href }: { href: Href }) {
  useEffect(() => {
    if (navigation.isReady()) router.replace(href);
    else return navigation.addListener('ready', () => router.replace(href));
  }, [href]);
  return null;
}

const sectionScreens: Record<string, ComponentType> = {
  '/live': Live,
  '/calendar': Calendar,
  '/screen/[id]': PluginScreen,
};

export const Navigator = Object.assign(({ children }: { children: ReactNode }) => children, {
  useContext() {
    const route = useRoute();
    const nav = useNavigation();
    const stack = useNavigationState(state => state);
    return useMemo(() => {
      const Screen = sectionScreens[route.name];
      return {
        state: sectionNavigationState(stack, route),
        navigation: { dispatchSync: nav.dispatch },
        descriptors: Screen
          ? { [route.key]: { render: () => createElement(Screen) } }
          : {},
      };
    }, [route, nav, stack]);
  },
});
