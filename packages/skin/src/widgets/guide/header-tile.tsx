// The guide header's preview tile: the ambient picture with its channel and an honest state.
// Pressing it opens full watch with the owned session; the speaker unmutes in place.
import { useContext, useEffect, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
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
import { HomeHeaderDestination } from '../../render-shared';
import { guidedTvFocus } from '../../tv-focus';
import { viewTag } from '../../view-tag';
import type { LiveController } from './controller';
import { useGuideCovered, useLiveContext } from './live';
import type { GuideLook } from './look';
import { Glyph, Line, LiveBadge, LogoTile, Press } from './parts';
import { useHeldGuidePicture } from './phone-picture';
import { TilePicture } from './picture';
import { previewFailureMessage, type TileFocus, type TilePart, type TileView } from './tile';

interface TileProps {
  look: GuideLook;
  tile: TileView;
  channelName: string;
  /** Stands in the place of the picture until a channel is tuned. */
  logo?: string;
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
  /** Drawn away from its page: the page keeps the controls (GuideTileTargets) and says here which has focus. */
  targets?: TileFocus;
}

function speakerBox(small: boolean) { return small ? { size: 26, inset: 4 } : { size: 30, inset: 8 }; }

export function GuideTile({ look, tile, channelName, logo, channelChrome, height, small, phone = false, folded = false, externalPicture = false, fittedTv = false, still, controller, onWatch, targets }: TileProps) {
  const radius = small ? 10 : look.radiusTile;
  const speaker = speakerBox(small);
  const hasSpeaker = tile.state === 'playing';
  const nativeFirstPicture = useLiveContext()?.nativeFirstPicture;
  const tuning = tile.state === 'connecting' ? <Tuning look={look} still={still} channelName={channelName} /> : null;
  return (
    <View
      nativeID={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? 'vela-guide-picture' : undefined}
      testID="guide-tile-container"
      pointerEvents={targets ? 'none' : 'auto'}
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
      <TileAction look={look} tile={tile} channelName={channelName} logo={logo} height={height} controller={controller} onWatch={onWatch}
        phone={phone} reserveRight={hasSpeaker ? speaker.size + speaker.inset : 0} targets={targets} />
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
        <Speaker look={look} muted={tile.muted} {...speaker} onPress={() => controller.toggleMute()} targets={targets} />
      ) : null}
    </View>
  );
}

/** The controls of a tile that is drawn above the route stack, where its page would be one closed block to
 * the remote. They lie under the drawing, in the page, so every direction leads on from them. */
export function GuideTileTargets({ tile, channelName, small, controller, onWatch, focus }:
  Pick<TileProps, 'tile' | 'channelName' | 'small' | 'controller' | 'onWatch'> & { focus: TileFocus }) {
  const speaker = speakerBox(small);
  const hasSpeaker = tile.state === 'playing';
  const section = useContext(HomeHeaderDestination);
  const up = guidedTvFocus() ? viewTag(section) : undefined;
  return <>
    <Press {...tileAction(tile, channelName, controller, onWatch)} nextFocusUp={up}
      onFocus={() => focus.set('action', true)} onBlur={() => focus.set('action', false)}
      style={() => [StyleSheet.absoluteFill, { right: hasSpeaker ? speaker.size + speaker.inset : 0 }]}>{null}</Press>
    {hasSpeaker ? <Press {...speakerAction(tile.muted)} nextFocusUp={up} onPress={() => controller.toggleMute()}
      onFocus={() => focus.set('speaker', true)} onBlur={() => focus.set('speaker', false)}
      style={() => ({ position: 'absolute', right: speaker.inset, bottom: speaker.inset, width: speaker.size, height: speaker.size })}>
      {null}
    </Press> : null}
  </>;
}

const NO_FOCUS = () => null;
const NO_CHANGE = () => () => {};

/** A control of the tile, or only its look while the page holds the control itself. */
function TileControl({ part, targets, style, children, ...press }: Omit<ComponentProps<typeof Press>, 'children'> & {
  part: TilePart; targets?: TileFocus; children: ReactNode;
}) {
  const focused = useSyncExternalStore(targets?.observe ?? NO_CHANGE, targets?.current ?? NO_FOCUS, NO_FOCUS) === part;
  return targets
    ? <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={style({ hovered: false, focused, pressed: false })}>{children}</View>
    : <Press {...press} style={style}>{children}</Press>;
}

function tileAction(tile: TileView, channelName: string, controller: LiveController, onWatch: (channelId: string) => void) {
  const failure = previewFailureMessage(tile.state);
  if (failure) return { label: msg(failure), onPress: () => controller.retryPreview() };
  if (tile.state === 'tune-in') return { label: msg('live.tuneInTo', { channel: channelName }), onPress: () => controller.tuneIn() };
  return { label: msg('ui.watchChannel', { channel: channelName }), onPress: () => onWatch(tile.channelId), testID: 'guide-tile' };
}

function speakerAction(muted: boolean) {
  return { label: muted ? msg('live.unmutePreview') : msg('live.mutePreview'), selected: !muted, role: 'button' as const,
    testID: 'guide-preview-mute', toggled: !muted };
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
  logo,
  height,
  controller,
  onWatch,
  reserveRight,
  phone,
  targets,
}: Pick<TileProps, 'look' | 'tile' | 'channelName' | 'logo' | 'height' | 'controller' | 'onWatch' | 'targets'> & { reserveRight: number; phone: boolean }) {
  const action = { ...tileAction(tile, channelName, controller, onWatch), part: 'action' as const, targets };
  const inset = (focused: boolean) => (focused ? `inset 0px 0px 0px 2px ${look.accent}` : undefined);
  const failureMessage = previewFailureMessage(tile.state);
  if (failureMessage) {
    return (
      <TileControl
        {...action}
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
      </TileControl>
    );
  }
  if (tile.state === 'tune-in') {
    return (
      <TileControl
        {...action}
        style={({ hovered, focused }) => [
          StyleSheet.absoluteFill,
          styles.centre,
          {
            gap: phone ? 6 : 10,
            paddingTop: phone ? 0 : 14,
            backgroundColor: hovered ? look.media : look.previewShade,
            boxShadow: inset(focused),
          },
        ]}
      >
        {logo ? <LogoTile look={look} logo={logo} name={channelName} width={Math.round(height * 0.62)} height={Math.round(height * 0.34)} /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Glyph name="play-fill" size={12} color={look.previewInk} />
          {!phone ? <Line look={look} size={13} color={look.previewInk} weight={650}>
            {msg('live.tuneIn')}
          </Line> : null}
        </View>
      </TileControl>
    );
  }
  return (
    <TileControl
      {...action}
      style={({ hovered, focused }) => [
        StyleSheet.absoluteFill,
        // Keep the speaker outside the watch target's focus rectangle so Right can reach it.
        { right: reserveRight, backgroundColor: hovered ? look.scrimSoft : 'transparent', boxShadow: inset(focused) },
      ]}
    >
      {null}
    </TileControl>
  );
}

function Tuning({ look, still, channelName }: { look: GuideLook; still: boolean; channelName: string }) {
  const turn = useSharedValue(0), held = useHeldGuidePicture();
  useEffect(() => {
    if (still || held) return;
    turn.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [still, held, turn]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.centre]}
      pointerEvents="none"
      accessibilityRole="progressbar"
      accessibilityLabel={msg('live.tuning', { channel: channelName })}
    >
      {held ? null : <Animated.View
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
      />}
    </View>
  );
}

function Speaker({
  look,
  muted,
  size,
  inset,
  onPress,
  targets,
}: {
  look: GuideLook;
  muted: boolean;
  size: number;
  inset: number;
  onPress(): void;
  targets?: TileFocus;
}) {
  return (
    <TileControl
      {...speakerAction(muted)}
      part="speaker"
      targets={targets}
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
    </TileControl>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
  top: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', gap: 6, alignItems: 'center' },
});
