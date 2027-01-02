import type { ComponentType, ReactNode } from 'react';
import { View } from 'react-native';
import type { NativeControlsLayerProps } from './native-controls-contract';

type LayerProps = Pick<NativeControlsLayerProps, 'shown' | 'armed' | 'quietKeys' | 'still' | 'diagnostics' | 'onControlMove'>;

export function PlayerControlsLayer({ Layer, backdrop, children, ...props }: LayerProps & {
  Layer: ComponentType<NativeControlsLayerProps>;
  backdrop: ReactNode;
  children: ReactNode;
}) {
  // The native layer owns visibility and focus. Keep its content in one real layout view so
  // a native relayout cannot position the controls beside their full-width backdrop.
  return <Layer {...props}>
    <View collapsable={false} pointerEvents="box-none">
      {backdrop}{children}
    </View>
  </Layer>;
}
