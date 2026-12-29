// The guide header's preview tile: the ambient picture with its channel and an honest state.
// Pressing it opens full watch with the owned session; the speaker unmutes in place.
import { useEffect, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { msg } from '@vela/core';
import type { LiveController } from './controller';
import { useGuideCovered, useLiveContext } from './live';
import type { GuideLook } from './look';
import { Glyph, Line, LiveBadge, Press } from './parts';
import { TilePicture } from './picture';
import { previewFailureMessage, type TileView } from './tile';

interface TileProps {
  look: GuideLook;
  tile: TileView;
  channelName: string;
  channelChrome?: 'name' | 'none';
  height: number;
  small: boolean;
  phone?: boolean;
  folded?: boolean;
  externalPicture?: boolean;
  fittedTv?: boolean;
  still: boolean;
  controller: LiveController;
  onWatch(channelId: string): void;
}

export function GuideTile({ look, tile, channelName, channelChrome, height, small, phone = false, folded = false, externalPicture = false, fittedTv = false, still, controller, onWatch }: TileProps) {
  const radius = small ? 10 : look.radiusTile;
  const speakerSize = small ? 26 : 30;
  const speakerInset = small ? 4 : 8;
  const hasSpeaker = tile.state === 'playing';
  const nativeFirstPicture = useLiveContext()?.nativeFirstPicture;
  const tuning = tile.state === 'connecting' ? <Tuning look={look} still={still} channelName={channelName} /> : null;
  return (
    <View
      nativeID={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? 'vela-guide-picture' : undefined}
      testID="guide-tile-container"
      style={{
        position: 'relative',
        height: externalPicture ? '100%' : height,
        width: externalPicture ? '100%' : height * 16 / 9,
        borderRadius: radius,
        overflow: 'hidden',
        backgroundColor: externalPicture ? undefined : look.media,
        ...(!fittedTv && { borderWidth: 1, borderColor: look.edgeStrong, boxShadow: `0px 18px 50px ${look.shadow}` }),
      }}
    >
      {/* Release the decoder when the muted picture is folded away. Keep viewer-enabled audio playing. */}
      <GuideTileMedia tuning={tuning} picture={!externalPicture && (!folded || !tile.muted)} nativeFirstPicture={nativeFirstPicture} />
      {fittedTv ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        borderRadius: radius, borderWidth: 1, borderColor: look.edgeStrong,
      }]} /> : null}
      <TileAction look={look} tile={tile} channelName={channelName} controller={controller} onWatch={onWatch}
        phone={phone} reserveRight={hasSpeaker ? speakerSize + speakerInset : 0} />
      {channelChrome !== 'none' ? <View
        style={[styles.top, phone ? { padding: 4 } : { backgroundColor: look.previewShade, paddingVertical: small ? 5 : 8, paddingHorizontal: small ? 6 : 10 }]}
        pointerEvents="none"
      >
        {!channelChrome ? <LiveBadge look={look} size={phone ? 8 : 12} /> : null}
        {!small || channelChrome === 'name' ? (
          <Line
            look={look}
            size={12}
            weight={650}
            color={look.previewInk}
            style={{ flexShrink: 1 }}
          >
            {channelName}
          </Line>
        ) : null}
      </View> : null}
      {hasSpeaker ? (
        <Speaker look={look} muted={tile.muted} size={speakerSize} inset={speakerInset} onPress={() => controller.toggleMute()} />
      ) : null}
    </View>
  );
}

/** Coverage releases only the decoder and tuning animation. The tile's controls stay attached. */
function GuideTileMedia({ tuning, picture, nativeFirstPicture }: {
  tuning: ReactNode; picture: boolean; nativeFirstPicture?: boolean;
}) {
  if (useGuideCovered()) return null;
  return <>
    {nativeFirstPicture && tuning}
    {picture && <TilePicture />}
    {!nativeFirstPicture && tuning}
  </>;
}

/** The whole tile's press: try the stop again, tune in, or open full watch. */
function TileAction({
  look,
  tile,
  channelName,
  controller,
  onWatch,
  reserveRight,
  phone,
}: Pick<TileProps, 'look' | 'tile' | 'channelName' | 'controller' | 'onWatch'> & { reserveRight: number; phone: boolean }) {
  const inset = (focused: boolean) => (focused ? `inset 0px 0px 0px 2px ${look.accent}` : undefined);
  const failureMessage = previewFailureMessage(tile.state);
  if (failureMessage) {
    return (
      <Press
        label={msg(failureMessage)}
        onPress={() => controller.retryPreview()}
        style={({ hovered, focused }) => [
          StyleSheet.absoluteFill,
          styles.centre,
          { gap: 4, padding: 10, backgroundColor: hovered ? look.media : look.previewShade, boxShadow: inset(focused) },
        ]}
      >
        {phone ? <Glyph name="replay" size={14} color={look.previewInk} /> : <>
          <Line look={look} size={12} color={look.previewInk} lines={2} style={{ textAlign: 'center' }}>
            {msg(failureMessage)}
          </Line>
          <Line look={look} size={12} color={look.previewInk} weight={650}>{msg('ui.tryAgain')}</Line>
        </>}
      </Press>
    );
  }
  if (tile.state === 'tune-in') {
    return (
      <Press
        label={msg('live.tuneInTo', { channel: channelName })}
        onPress={() => controller.tuneIn()}
        style={({ hovered, focused }) => [
          StyleSheet.absoluteFill,
          styles.centre,
          {
            flexDirection: 'row',
            gap: 8,
            backgroundColor: hovered ? look.media : look.previewShade,
            boxShadow: inset(focused),
          },
        ]}
      >
        <Glyph name="play-fill" size={12} color={look.previewInk} />
        {!phone ? <Line look={look} size={13} color={look.previewInk} weight={650}>
          {msg('live.tuneIn')}
        </Line> : null}
      </Press>
    );
  }
  return (
    <Press
      label={msg('ui.watchChannel', { channel: channelName })}
      onPress={() => onWatch(tile.channelId)}
      testID="guide-tile"
      style={({ hovered, focused }) => [
        StyleSheet.absoluteFill,
        // Keep the speaker outside the watch target's focus rectangle so Right can reach it.
        { right: reserveRight, backgroundColor: hovered ? look.scrimSoft : 'transparent', boxShadow: inset(focused) },
      ]}
    >
      {null}
    </Press>
  );
}

function Tuning({ look, still, channelName }: { look: GuideLook; still: boolean; channelName: string }) {
  const turn = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    turn.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [still, turn]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.centre]}
      pointerEvents="none"
      accessibilityRole="progressbar"
      accessibilityLabel={msg('live.tuning', { channel: channelName })}
    >
      <Animated.View
        style={[
          {
            width: 18,
            height: 18,
            borderRadius: 9,
            borderWidth: 2,
            borderColor: look.trackStrong,
            borderTopColor: look.accent,
          },
          spin,
        ]}
      />
    </View>
  );
}

function Speaker({
  look,
  muted,
  size,
  inset,
  onPress,
}: {
  look: GuideLook;
  muted: boolean;
  size: number;
  inset: number;
  onPress(): void;
}) {
  return (
    <Press
      label={muted ? msg('live.unmutePreview') : msg('live.mutePreview')}
      selected={!muted}
      role="button"
      testID="guide-preview-mute"
      toggled={!muted}
      onPress={onPress}
      style={({ hovered, focused }) => ({
        position: 'absolute',
        right: inset,
        bottom: inset,
        width: size,
        height: size,
        padding: inset === 4 ? 6 : 7,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: look.edge,
        backgroundColor: hovered ? look.controlHover : look.glass,
        boxShadow: focused ? `0px 0px 0px 2px ${look.accent}` : undefined,
      })}
    >
      <Glyph name={muted ? 'speaker-mute' : 'speaker'} size={inset === 4 ? 14 : 16} color={look.ink} />
    </Press>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
  top: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', gap: 6, alignItems: 'center' },
});
