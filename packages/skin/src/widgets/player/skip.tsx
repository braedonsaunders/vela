// The skip button (protocol README, "Skip markers"): while the position is inside a skip
// range the plan names, a button at the picture's lower right skips to the range's end; on an
// episode's final credits it can start the playback successor instead. It keeps clear of plugin overlays (the
// top corners, and above the bottom band) and stands over the bottom bar while the chrome is up. On
// TV it takes focus as it appears over a hidden chrome, so select skips; with the chrome up it sits
// above the timeline, one press up from it.
import { msg, type SkipAction } from '@vela/core';
import { Platform, View } from 'react-native';
import { ChromeButton } from './button';
import type { NextEpisode } from './context';
import type { PlayerLook } from './look';
import { nextButtonLabel } from './next-title';

const skipLabels = {
  next: 'player.nextEpisode',
  intro: 'player.skipIntro',
  credits: 'player.skipCredits',
  recap: 'player.skipRecap',
  preview: 'player.skipPreview',
} as const;

interface Props {
  look: PlayerLook;
  action: SkipAction;
  next: NextEpisode | null | undefined;
  /** Distance from the stage's bottom edge. */
  bottom: number;
  /** The chrome stands: TV focus stays where the viewer has it. */
  chromeUp: boolean;
  seek(seconds: number): void;
}

export function SkipButton({ look, action, next, bottom, chromeUp, seek }: Props) {
  const text = msg(action.kind === 'next' && next?.episode.kind === 'movie' ? 'player.nextFilm' : skipLabels[action.kind]);
  const label = action.kind === 'next' && next ? nextButtonLabel(next) : text;
  return (
    <View pointerEvents="box-none" testID="player-skip"
      style={{ position: 'absolute', right: look.gutter, bottom, borderRadius: look.radiusControl, backgroundColor: look.scrim,
        borderWidth: 1, borderColor: look.glassEdge }}>
      <ChromeButton
        // A new range is a new button: it claims TV focus again as it appears.
        key={action.kind === 'next' ? 'next' : `${action.kind}-${action.toSeconds}`}
        look={look}
        icon={action.kind === 'next' ? 'next' : 'skip'}
        text={text}
        label={label}
        preferred={Platform.isTV && !chromeUp}
        testID={`player-skip-${action.kind}`}
        onPress={() => (action.kind === 'next' ? next?.play() : seek(action.toSeconds))}
      />
    </View>
  );
}
