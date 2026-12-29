import { useEffect, useState } from 'react';
import { I18nManager, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { Line } from '../guide/parts';
import type { GuideLook } from '../guide/look';
import { GUIDE_NAME_END_PAUSE, GUIDE_NAME_REST, guideNameTravel } from '../guide/name-motion';

/** The web rail supplies its own measured name layer. Native tiles use the same guide timing. */
export function TvChannelName({ name, id, look, focused, still }: {
  name: string; id: string; look: GuideLook; focused: boolean; still: boolean;
}) {
  if (Platform.OS === 'web' || still || !focused) {
    return <Line nativeID={`guide-name-${id}`} look={look} size={15} weight={650}>{name}</Line>;
  }
  return <NativeChannelName name={name} look={look} />;
}

function NativeChannelName({ name, look }: { name: string; look: GuideLook }) {
  const [width, setWidth] = useState(0);
  const [content, setContent] = useState(0);
  const x = useSharedValue(0);
  const showing = useSharedValue(0);
  useEffect(() => {
    const travel = guideNameTravel(content, width);
    if (!travel) return;
    const shift = I18nManager.isRTL ? travel.distance : -travel.distance;
    const ease = Easing.bezier(0.35, 0, 0.65, 1);
    x.value = withDelay(GUIDE_NAME_REST, withSequence(
      withTiming(shift, { duration: travel.duration, easing: ease }),
      withDelay(GUIDE_NAME_END_PAUSE, withTiming(0, { duration: travel.duration, easing: ease })),
    ));
    showing.value = withDelay(GUIDE_NAME_REST, withSequence(
      withTiming(1, { duration: 0 }),
      withDelay(2 * travel.duration + GUIDE_NAME_END_PAUSE, withTiming(0, { duration: 0 })),
    ));
    return () => {
      cancelAnimation(x);
      cancelAnimation(showing);
      x.value = 0;
      showing.value = 0;
    };
  }, [content, width, x, showing]);
  const idle = useAnimatedStyle(() => ({ opacity: 1 - showing.value }));
  const moving = useAnimatedStyle(() => ({ opacity: showing.value, transform: [{ translateX: x.value }] }));
  const font = { ...look.font(650), fontSize: Platform.isTV ? 19.5 : 15, color: look.ink };
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={styles.clip}>
    <Animated.View style={idle}><Line look={look} size={15} weight={650}>{name}</Line></Animated.View>
    <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[{ position: 'absolute', top: 0, width: Math.max(content, width, 2048), alignItems: I18nManager.isRTL ? 'flex-end' : 'flex-start',
        ...(I18nManager.isRTL ? { right: 0 } : { left: 0 }) }, moving]}>
      <Text numberOfLines={1} onTextLayout={event => setContent(Math.ceil(event.nativeEvent.lines[0]?.width ?? 0))}
        style={font}>{name}</Text>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden' } });
