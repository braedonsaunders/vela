// Mute and the slider share their implementation in the toolbar and in its Volume menu.
import type { NativeControlsVolumeProps } from './native-controls-contract';
import { View } from 'react-native';
import { useTrackScrub } from './use-track-scrub';
import { msg } from '@vela/core';
import { ChromeButton } from './button';
import type { CommandInput } from './context';
import type { PlayerLook } from './look';
import type { PlayerView } from './present';

interface Props {
  look: PlayerLook;
  view: PlayerView;
  send(command: CommandInput): void;
  onActive(active: boolean): void;
  slider: boolean;
  hideMute?: boolean;
  showMutedLevel?: boolean;
  NativeSlider?: React.ComponentType<NativeControlsVolumeProps>;
}

const SLIDER_WIDTH = 104;
const SLIDER_MARGIN = 8;
const VOLUME_GAP = 4;

export function volumeSliderWidth(look: PlayerLook) {
  return look.size(SLIDER_WIDTH) + look.size(SLIDER_MARGIN) + look.size(VOLUME_GAP);
}

export function Volume({ look, view, send, onActive, slider, NativeSlider, showMutedLevel, hideMute }: Props) {
  const silent = view.muted || view.volume <= 0;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: look.size(VOLUME_GAP) }}>
      {!hideMute ? <ChromeButton
        look={look}
        icon={silent ? 'speakerMute' : 'speaker'}
        label={view.muted ? msg('ui.unmute') : msg('ui.mute')}
        selected={view.muted}
        testID="player-mute"
        onPress={() => send({ type: 'mute', muted: !view.muted })}
      /> : null}
      {slider && NativeSlider ? (
        <NativeSlider level={showMutedLevel ? view.volume : silent ? 0 : view.volume} label={msg('ui.volume')}
          track={look.size(4)} knob={look.size(12)} trackColor={look.trackStrong} ink={look.ink}
          testID="player-volume" style={{ width: look.size(SLIDER_WIDTH), height: look.size(22), marginRight: look.size(SLIDER_MARGIN) }}
          onVolume={({ nativeEvent: { value, phase } }) => {
            if (phase === 'begin') onActive(true);
            else if (phase === 'end' || phase === 'cancel') onActive(false);
            if (phase !== 'cancel') send({ type: 'volume', value });
          }} />
      ) : slider ? (
        <Slider look={look} level={view.muted ? 0 : view.volume} send={send} onActive={onActive} />
      ) : null}
    </View>
  );
}

function Slider({
  look,
  level,
  send,
  onActive,
}: {
  look: PlayerLook;
  level: number;
  send: Props['send'];
  onActive: Props['onActive'];
}) {
  const { track, preview, handlers } = useTrackScrub(1, value => send({ type: 'volume', value }), true);
  const width = look.size(SLIDER_WIDTH);
  const knob = look.size(12);
  const shown = Math.max(0, Math.min(1, preview ?? level));

  return (
    <View
      ref={track}
      accessibilityRole="adjustable"
      accessibilityLabel={msg('ui.volume')}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(shown * 100) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e =>
        send({
          type: 'volume',
          value: Math.max(0, Math.min(1, level + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1))),
        })
      }
      testID="player-volume"
      style={{ width, height: look.size(22), justifyContent: 'center', marginRight: look.size(SLIDER_MARGIN) }}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      {...handlers}
      onResponderGrant={event => {
        onActive(true);
        handlers.onResponderGrant(event);
      }}
      onResponderRelease={event => {
        handlers.onResponderRelease(event);
        onActive(false);
      }}
      onResponderTerminate={() => {
        handlers.onResponderTerminate();
        onActive(false);
      }}
    >
      <View
        style={{
          height: look.size(4),
          borderRadius: look.size(2),
          backgroundColor: look.trackStrong,
          overflow: 'hidden',
        }}
      >
        <View style={{ width: `${shown * 100}%`, height: '100%', backgroundColor: look.ink }} />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: `${shown * 100}%`,
          marginLeft: -knob / 2,
          width: knob,
          height: knob,
          borderRadius: knob / 2,
          backgroundColor: look.ink,
          boxShadow: `0px 1px 6px ${look.shadow}`,
        }}
      />
    </View>
  );
}
