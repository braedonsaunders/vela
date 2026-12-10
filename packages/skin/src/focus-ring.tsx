import { View, type ViewStyle } from 'react-native';
import { insetFocusBorders } from './focus-style';

/** A two-tone foreground ring for hosts that cannot paint the authored shadow. */
export function InsetFocusRing({ radius }: { radius: ViewStyle['borderRadius'] }) {
  const [outer, inner] = insetFocusBorders(radius);
  return <>
    <View pointerEvents="none" accessible={false} style={outer} />
    <View pointerEvents="none" accessible={false} style={inner} />
  </>;
}
