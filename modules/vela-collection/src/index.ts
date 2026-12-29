import { Platform, type ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import type { NativeCollectionProps, NativeCollections } from './contract';

export type { NativeCollectionProps, NativeCollections } from './contract';

const supported = (Platform.OS === 'android' || Platform.OS === 'ios')
  && requireOptionalNativeModule<{ homeScroll?: boolean }>('VelaCollection');
const view = supported ? requireNativeViewManager<NativeCollectionProps>('VelaCollection', 'VelaCollectionView') : undefined;
const HomeScroll = supported && supported.homeScroll
  ? requireNativeViewManager<ViewProps & { reduceMotion?: boolean; headerBottom?: number }>('VelaCollection', 'VelaHomeScroll')
  : undefined;
const HomeFocusScope = supported && supported.homeScroll
  ? requireNativeViewManager<ViewProps>('VelaCollection', 'VelaHomeFocusScope')
  : undefined;
export const nativeCollections: NativeCollections | undefined = view ? { NativeRows: view, NativeGrid: view, HomeScroll, HomeFocusScope } : undefined;
