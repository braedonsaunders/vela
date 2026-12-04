import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, ScrollView, StyleSheet, Text, View } from 'react-native';
import Smooth, { cancelAnimation, Easing as SmoothEasing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { msg, type DiscState, type TitleDisc } from '@vela/core';
import { MediaGlyph } from '../../blocks/media/icons';
import { alpha } from '../../blocks/media/parts';
import { HostContext, useHost, type SkinHost } from '../../host';
import { Pill } from '../common/controls';
import { useLook } from '../common/look';
import { openingLayout, openingMessage, openingProgress } from './opening-state';

interface OpeningProps {
  state?: DiscState;
  title?: string;
  backdrop?: string;
  posterColor?: string;
  format?: TitleDisc['format'];
  viewport: { width: number; height: number };
  insets: { top: number; right: number; bottom: number; left: number };
  signedIn: boolean;
  failed: boolean;
  failureMessage?: string;
  failureReason?: string;
  onRetry?(): void;
  onPlay(): void;
  onCancel(): void;
}

export function DiscOpening({ host, ...props }: OpeningProps & { host: SkinHost }) {
  return <HostContext.Provider value={host}><OpeningSurface {...props} /></HostContext.Provider>;
}

function OpeningSurface({ state, title, backdrop, posterColor, format, viewport, insets, signedIn, failed, failureMessage, failureReason, onRetry, onPlay, onCancel }: OpeningProps) {
  const { ui, text, box, still } = useLook();
  const { firstTime, progress } = openingProgress(state);
  const { gutter, titleSize, gap, statusSize, paddingY } = openingLayout(viewport.width, viewport.height);
  const opening = signedIn && !failed;
  const label = failureMessage ?? msg(openingMessage(signedIn, failed, firstTime));
  return (
    <View testID="disc-opening" style={[styles.stage, { backgroundColor: ui.page }]}>
      <OpeningBackdrop backdrop={backdrop} posterColor={posterColor} width={viewport.width} />
      <ScrollView style={StyleSheet.absoluteFill} showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.center, {
          paddingLeft: gutter + insets.left, paddingRight: gutter + insets.right,
          paddingTop: paddingY + insets.top, paddingBottom: paddingY + insets.bottom,
        }]}>
        <View style={[styles.stack, { gap }]}>
          {format ? <View style={[styles.badge, box({
            'background-color': '$ui.control', 'border-color': '$ui.glassEdgeStrong',
            'border-width': '1px', 'border-radius': `${ui.radiusControl}px`,
          })]}>
            <MediaGlyph name="disc" size={16} color={ui.accent} />
            <Text style={text({ 'font-size': '13px', 'font-weight': '700', 'letter-spacing': '0.06em' })}>{format === 'dvd' ? 'DVD' : 'Blu-ray'}</Text>
          </View> : null}
          {title ? <Text accessibilityRole="header" style={text({
            'font-family': '$ui.fontDisplay', 'font-size': `${titleSize}px`, 'line-height': '1.07', 'letter-spacing': '-0.02em',
          })}>{title}</Text> : null}
          <Text accessibilityLiveRegion="polite" style={text({ color: '$ui.inkSecondary', 'font-size': `${statusSize}px` })}>{label}</Text>
          {failed && failureReason && failureReason !== label ? (
            <Text style={text({ color: '$ui.inkSecondary', 'font-size': '14px' })}>{failureReason}</Text>
          ) : null}
          {opening ? <DiscProgress progress={progress} label={label} still={still} /> : null}
          {opening && firstTime ? <Text style={text({ color: '$ui.inkSecondary', 'font-size': '14px' })}>{msg('ui.discOpeningNextTime')}</Text> : null}
          <View style={[styles.actions, { marginTop: gap / 2 }]}>
            {signedIn && failed && onRetry ? <Pill label={msg('ui.tryAgain')} onPress={onRetry} height={ui.controlHeight} fillOnFocus preferFocus /> : null}
            {signedIn && failed ? <Pill label={msg('ui.discPlayFilm')} onPress={onPlay} height={ui.controlHeight} fillOnFocus preferFocus={!onRetry} /> : null}
            <Pill label={msg(opening ? 'ui.cancel' : 'ui.back')} onPress={onCancel} height={ui.controlHeight} fillOnFocus preferFocus={opening || !signedIn} />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

function OpeningBackdrop({ backdrop, posterColor, width }: { backdrop?: string; posterColor?: string; width: number }) {
  const { image } = useHost();
  const { ui, box, still } = useLook();
  const source = useMemo(() => backdrop ? image(backdrop) : undefined, [backdrop, image]);
  const hasArt = !!source;
  const drift = useSharedValue(0);
  useEffect(() => {
    if (!hasArt || still) return;
    drift.value = 0;
    drift.value = withRepeat(withTiming(1, { duration: 34000, easing: SmoothEasing.inOut(SmoothEasing.sin) }), -1, true);
    return () => cancelAnimation(drift);
  }, [drift, still, hasArt]);
  const motion = useAnimatedStyle(() => {
    const time = still ? 0 : drift.value;
    return { transform: [{ translateX: width * -0.022 * time }, { scale: 1.08 + 0.08 * time }] };
  });
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: posterColor || ui.raised, opacity: 0.45 }]} />
      {source ? <Smooth.View style={[StyleSheet.absoluteFill, motion]}>
        <Image source={source} contentFit="cover" contentPosition="center" blurRadius={5} transition={450}
          style={[StyleSheet.absoluteFill, { opacity: 0.78 }]} />
      </Smooth.View> : null}
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <RadialGradient id="disc-vignette" cx="65%" cy="40%" rx="75%" ry="70%">
            <Stop offset="0.18" stopColor={ui.page} stopOpacity={0.03} />
            <Stop offset="0.68" stopColor={ui.page} stopOpacity={0.38} />
            <Stop offset="1" stopColor={ui.page} stopOpacity={0.93} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#disc-vignette)" />
      </Svg>
      <View style={[StyleSheet.absoluteFill, box({
        'background-image': `linear-gradient(90deg, ${alpha(ui.page, 0.88)} 0%, ${alpha(ui.page, 0.64)} 35%, ${alpha(ui.page, 0.2)} 100%)`,
      })]} />
    </View>
  );
}

function DiscProgress({ progress, label, still }: { progress?: number; label: string; still: boolean }) {
  const { ui, text, box } = useLook();
  const [fill] = useState(() => new Animated.Value(0));
  const [sweep] = useState(() => new Animated.Value(0));
  const [width, setWidth] = useState(0);
  const determinate = progress !== undefined;
  useEffect(() => {
    if (progress === undefined) return;
    if (still) {
      fill.setValue(progress);
      return;
    }
    const animation = Animated.timing(fill, {
      toValue: progress, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [fill, progress, still]);
  useEffect(() => {
    if (determinate || still) return;
    const animation = Animated.loop(Animated.timing(sweep, {
      toValue: 1, duration: 2100, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    animation.start();
    return () => animation.stop();
  }, [determinate, still, sweep]);
  const percent = determinate ? Math.round(progress * 100) : undefined;
  return (
    <View style={styles.progressRow}>
      <View accessible accessibilityRole="progressbar" accessibilityLabel={label}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
        testID={determinate ? 'disc-preparation-progress' : 'disc-opening-progress'}
        onLayout={event => setWidth(event.nativeEvent.layout.width)}
        style={[styles.track, { backgroundColor: ui.track }]}>
        {determinate ? <Animated.View testID="disc-preparation-fill" style={[
          styles.fill, { backgroundColor: ui.accent, transform: [{ scaleX: fill }] },
          box({ 'box-shadow': `0 0 8px ${alpha(ui.accent, 0.65)}` }),
        ]} /> : <Animated.View style={[StyleSheet.absoluteFill, {
          width: '44%',
          transform: [{ translateX: still ? width * 0.28 : sweep.interpolate({ inputRange: [0, 1], outputRange: [width * -0.44, width] }) }],
        }, box({
          'background-image': `linear-gradient(90deg, ${alpha(ui.accent, 0)} 0%, ${ui.accent} 50%, ${alpha(ui.accent, 0)} 100%)`,
        })]} />}
      </View>
      {percent !== undefined ? <Text accessible={false} style={[text({
        color: '$ui.accent', 'font-size': '13px', 'font-weight': '700',
      }), styles.percent]}>{percent}%</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: 'hidden' },
  center: { flexGrow: 1, justifyContent: 'center' },
  stack: { width: '100%', maxWidth: 760 },
  badge: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, paddingHorizontal: 12, minHeight: 32 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignSelf: 'flex-start' },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%', maxWidth: 480, minHeight: 20 },
  track: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' },
  fill: { flex: 1, borderRadius: 4, transformOrigin: 'left center' },
  percent: { minWidth: 39, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
