import { Image } from 'expo-image';
import { useState, type ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { backdropTreatment } from '../../backdrop';
import { useHost } from '../../host';
import { useLook } from './look';

/** Give enlarged artwork a light veil under the skin's own text gradients. */
export function BackdropImage({ blurRadius, onLoad, ...props }: ComponentProps<typeof Image>) {
  const { env } = useHost();
  const { ui } = useLook();
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [source, setSource] = useState({ width: 0, height: 0 });
  const treatment = backdropTreatment(source, frame);

  return <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={({ nativeEvent: { layout } }) => {
    setFrame(previous => previous.width === layout.width && previous.height === layout.height ? previous : layout);
  }}>
    <Image {...props} blurRadius={treatment && !env.lite ? Math.max(blurRadius ?? 0, treatment.blurRadius) : blurRadius} onLoad={event => {
      const { width, height } = event.source;
      setSource(previous => previous.width === width && previous.height === height ? previous : { width, height });
      onLoad?.(event);
    }} />
    {treatment && <View style={[StyleSheet.absoluteFill, { backgroundColor: ui.page, opacity: treatment.opacity }]} />}
  </View>;
}
