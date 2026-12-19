import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { msg, time } from '@vela/core';
import type { PlayerLook } from './look';
import { pausedInfoHeight, playbackEndsAt } from './paused-info-model';
import { pausedRailGeometry } from './paused-rails-model';
import type { PlayerView } from './present';

export interface PausedInfoContentProps {
  look: PlayerLook;
  episodeLine: string;
  view: Pick<PlayerView, 'position' | 'duration' | 'speed' | 'pausedStreams'>;
  live: boolean;
  /** Horizontal inset inside the shared single-row paused accessory container. */
  paddingHorizontal?: number;
}

/** Inline Info slot content (episode line, audio/subtitle chips, clock and ends-at) rendered inside the single paused row. */
export function PausedInfoContent({ look, episodeLine, view, live, paddingHorizontal }: PausedInfoContentProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const end = playbackEndsAt(now, view.position, view.duration, view.speed, live);
  const geom = pausedRailGeometry(look.radiusCard, look.size);
  const lineHeight = Math.max(look.size(17), look.factLineHeight);
  const text = { ...look.factText(look.ink), lineHeight, includeFontPadding: false };
  const streamLine = [view.pausedStreams?.audio, view.pausedStreams?.subtitle].filter(Boolean).join(' · ');
  const clockText = { ...text, fontVariant: ['tabular-nums' as const], textAlign: 'right' as const };
  return (
    <View
      testID="player-paused-info"
      pointerEvents="none"
      focusable={false}
      style={{
        flex: 1,
        minWidth: 0,
        height: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: look.size(8),
        paddingHorizontal: paddingHorizontal ?? geom.cardInset,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: look.size(3) }}>
        {episodeLine ? <Text numberOfLines={1} style={text}>{episodeLine}</Text> : null}
        {streamLine ? <Text numberOfLines={1} style={[text, { color: look.inkSecondary }]}>{streamLine}</Text> : null}
      </View>
      <View style={{ maxWidth: '44%' }}>
        <Text numberOfLines={1} style={clockText}>{time(now)}</Text>
        {end === undefined ? null : (
          <Text numberOfLines={1} style={[clockText, { color: look.inkSecondary }]}>
            {msg('player.pause.endsAt', { time: time(end) })}
          </Text>
        )}
      </View>
    </View>
  );
}

interface Props {
  look: PlayerLook;
  episodeLine: string;
  view: Pick<PlayerView, 'position' | 'duration' | 'speed' | 'pausedStreams'>;
  live: boolean;
  bottom: number;
  zIndex?: number;
}

export function PausedInfo({ look, episodeLine, view, live, bottom, zIndex }: Props) {
  const geom = pausedRailGeometry(look.radiusCard, look.size);
  return (
    <View
      pointerEvents="none"
      focusable={false}
      style={{
        position: 'absolute',
        left: look.gutter,
        right: look.gutter,
        bottom,
        zIndex,
        height: pausedInfoHeight(look),
        borderRadius: geom.rowRadius,
        backgroundColor: look.page,
        overflow: 'hidden',
      }}
    >
      <PausedInfoContent look={look} episodeLine={episodeLine} view={view} live={live} />
    </View>
  );
}
