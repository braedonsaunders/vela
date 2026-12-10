import { View } from 'react-native';
import { insetFocusBorders } from './focus-style';

/** A two-tone foreground ring for hosts that cannot paint the authored shadow. */
export function InsetFocusRing({ corners }: { corners: Parameters<typeof insetFocusBorders>[0] }) {
  const [outer, inner] = insetFocusBorders(corners);
  return <>
    <View pointerEvents="none" accessible={false} style={outer} />
    <View pointerEvents="none" accessible={false} style={inner} />
  </>;
}
