import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLook } from '../common/look';
import { profileNameLines } from './connect/plex-profile';

export function ProfileName({ name, size, centered = true }: { name: string; size: number; centered?: boolean }) {
  const look = useLook();
  const [width, setWidth] = useState(0);
  const style = look.text({ color: '$ui.ink', 'font-size': `${size}px`, 'font-weight': '650',
    'text-align': centered ? 'center' : 'left' });
  return <View style={{ flexShrink: 1, width: '100%', minWidth: 0 }}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    {profileNameLines(name, width, size).map((line, index) =>
      <Text key={index} style={style} numberOfLines={1} ellipsizeMode="tail"
        adjustsFontSizeToFit minimumFontScale={0.82}>{line}</Text>)}
  </View>;
}
