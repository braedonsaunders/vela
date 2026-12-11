import { artworkPresentation } from '../../artwork-fit';
// The guide's half-height header: the selected programme over its artwork, compact beside the
// live preview tile, with Watch, its times and how far it has run.
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { memo, useDeferredValue } from 'react';
import { catchUpRefusalMessage, msg, type GuideChannel, type GuideProgramme, type LiveRecordings } from '@vela/core';
import { controlHeight } from '../../control-height';
import type { GuideLook } from './look';
import { Glyph, Line, LiveBadge, Press, Progress } from './parts';
import { useGuideLightweight } from './focus';
import { RecordingPills } from './recording';

interface HeroProps {
  look: GuideLook;
  channel: GuideChannel;
  programme: GuideProgramme | undefined;
  small: boolean;
  still: boolean;
  /** Room on the right for the tile. */
  inset: number;
  side: number;
  spacious?: boolean;
  copyTop?: number;
  compact?: boolean;
  sidebar?: boolean;
  onWatch(channelId: string): void;
  /** The server offers catch-up: Start over and Replay act here, and a past programme says why it cannot. */
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
  /** This viewer's recordings (features.liveRecording): Record and Cancel act here. */
  recordings?: LiveRecordings;
}

export const GuideHero = memo(function GuideHero({ look, channel, programme, small, still, inset, side, onWatch, onReplay, recordings, spacious = false, copyTop = 0, compact = false, sidebar = false }: HeroProps) {
  const lightweight = useGuideLightweight();
  const deferArtwork = useDeferredValue(lightweight);
  if (lightweight) return null;
  return (
    <View style={StyleSheet.absoluteFill}>
      {programme && !deferArtwork ? (
        <HeroArt look={look} programme={programme} small={small} still={still} />
      ) : null}
      <LinearGradient
        colors={[look.page, look.scrimMid, look.scrimClear]}
        locations={[0, 0.45, 1]}
        start={{ x: 0.5, y: 1 }}
        end={{ x: 0.5, y: 0 }}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <LinearGradient
        colors={[look.scrimDeep, look.scrimMid, look.scrimSoft]}
        locations={[0, 0.4, 1]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <View
        style={{
          position: 'absolute',
          left: side,
          right: inset,
          top: copyTop,
          bottom: 0,
          justifyContent: spacious && !compact ? 'center' : compact && copyTop > 0 ? 'flex-start' : 'flex-end',
          paddingBottom: small ? 12 : 8,
        }}
      >
        <View
          style={{ gap: spacious && !compact ? 10 : small ? 4 : 3, minWidth: 0 }}
          accessibilityRole="summary"
          accessibilityLabel={msg('live.selectedProgramme')}
          accessibilityLiveRegion="polite"
        >
          {programme ? (
            <ProgrammeCopy look={look} channel={channel} programme={programme} small={small || compact} onWatch={onWatch} onReplay={onReplay} recordings={recordings} spacious={spacious} compact={compact} sidebar={sidebar} />
          ) : (
            <ChannelCopy look={look} channel={channel} small={small} sidebar={sidebar} onWatch={onWatch} />
          )}
        </View>
      </View>
    </View>
  );
});

const HeroArt = memo(function HeroArt({
  look,
  programme,
  small,
  still,
}: {
  look: GuideLook;
  programme: GuideProgramme;
  small: boolean;
  still: boolean;
}) {
  const { frame, contentFit } = artworkPresentation(programme.artFit);
  const glow = {
    position: 'absolute',
    left: '-8%',
    top: '-60%',
    width: '60%',
    height: '200%',
    opacity: 0.14,
    backgroundImage: `radial-gradient(closest-side, ${look.tone(programme.tone)} 0%, transparent 100%)`,
  } as unknown as ViewStyle;
  return (
    <View
      testID="guide-programme-art"
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
    >
      {programme.art ? (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: small ? '100%' : '70%' }}>
          <Image
            source={{ uri: programme.art }}
            contentFit={contentFit}
            transition={still ? 0 : 200}
            style={[frame, { opacity: small ? 0.32 : 0.55 }]}
          />
          <LinearGradient
            colors={[look.page, look.scrimClear]}
            locations={[0, 0.5]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : null}
      {programme.tone >= 0 ? <View style={glow} /> : null}
    </View>
  );
}, (a, b) => a.look === b.look && a.small === b.small && a.still === b.still
  && a.programme.art === b.programme.art && a.programme.artFit === b.programme.artFit && a.programme.tone === b.programme.tone);

function Eyebrow({ look, children, size = 12 }: { look: GuideLook; children: string; size?: number }) {
  return (
    <Line
      look={look}
      size={size}
      weight={650}
      color={look.inkSecondary}
      style={{ letterSpacing: size * 0.18, textTransform: 'uppercase', flexShrink: 1 }}
    >
      {children}
    </Line>
  );
}

function WatchPill({
  look,
  label,
  onPress,
  testID,
}: {
  look: GuideLook;
  label: string;
  onPress(): void;
  testID?: string;
}) {
  return (
    <Press
      label={label}
      onPress={onPress}
      testID={testID}
      style={({ hovered, focused, pressed }) => ({
        flexDirection: 'row',
        gap: 8,
        alignItems: 'center',
        ...controlHeight(30, 4),
        paddingLeft: 14,
        paddingRight: 16,
        flexShrink: 0,
        borderRadius: look.radiusControl,
        backgroundColor: hovered || focused ? look.ink : look.accent,
        transform: [{ scale: pressed ? 0.97 : 1 }],
        boxShadow: focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined,
      })}
    >
      {({ hovered, focused }) => {
        const ink = hovered || focused ? look.inkInverse : look.onAccent;
        return <>
          <Glyph name="play-fill" size={13} color={ink} />
          <Line look={look} size={13} weight={650} color={ink}>{label}</Line>
        </>;
      }}
    </Press>
  );
}

/** Start over (on air) or Replay (ended), beside Watch: a quieter outlined pill with the replay mark. */
function ReplayPill({ look, channel, programme, onReplay }: {
  look: GuideLook; channel: GuideChannel; programme: GuideProgramme;
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
}) {
  const kind = programme.replay;
  if (!onReplay || !kind) return null;
  if (kind === 'catchUp') {
    return <WatchPill look={look} label={msg('catchUp.watch')} onPress={() => onReplay(channel.id, programme.id, kind)} testID="guide-replay" />;
  }
  const label = msg('catchUp.startOver');
  return (
    <Press
      label={label}
      onPress={() => onReplay(channel.id, programme.id, kind)}
      testID={kind === 'startOver' ? 'guide-start-over' : 'guide-replay'}
      style={({ hovered, focused, pressed }) => ({
        flexDirection: 'row', gap: 8, alignItems: 'center', ...controlHeight(30, 4), paddingLeft: 12, paddingRight: 14, flexShrink: 0,
        borderRadius: look.radiusControl, borderWidth: 1.5, borderColor: hovered || focused ? look.ink : look.accent,
        backgroundColor: hovered || focused ? look.cellHover : 'transparent',
        transform: [{ scale: pressed ? 0.97 : 1 }],
        boxShadow: focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined,
      })}
    >
      <Glyph name="replay" size={13} color={look.ink} />
      <Line look={look} size={13} weight={650}>{label}</Line>
    </Press>
  );
}

/** A past programme the archive does not hold, where the server offers catch-up: why it cannot replay. */
function ReplayNote({ look, channel, programme, onReplay }: { look: GuideLook; channel: GuideChannel; programme: GuideProgramme; onReplay?: unknown }) {
  if (!onReplay || !programme.ended || programme.replay) return null;
  const note = catchUpRefusalMessage(channel.archiveDays > 0 ? 'too-old' : 'no-archive');
  return note ? <Line look={look} size={12} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>{note}</Line> : null;
}

function ProgrammeCopy({
  look,
  channel,
  programme,
  small,
  onWatch,
  onReplay,
  recordings,
  spacious,
  compact,
  sidebar,
}: {
  spacious: boolean;
  compact: boolean;
  sidebar: boolean;
  look: GuideLook;
  channel: GuideChannel;
  programme: GuideProgramme;
  small: boolean;
  onWatch(id: string): void;
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
  recordings?: LiveRecordings;
}) {
  if (spacious && !compact) return <SpaciousProgrammeCopy look={look} channel={channel} programme={programme} onWatch={onWatch} onReplay={onReplay} recordings={recordings} />;
  const times = msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel });
  const watchLabel = programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name });
  return (
    <>
      <View style={sidebar ? { gap: 4, alignItems: 'flex-start' } : { flexDirection: 'row', gap: 10, alignItems: 'center', minWidth: 0 }}>
        {programme.airing ? <LiveBadge look={look} /> : null}
        <View style={sidebar ? { width: '100%' } : { flexShrink: 1, minWidth: 0 }}>
          <Eyebrow look={look}>{`${channel.number} · ${channel.name}`}</Eyebrow>
        </View>
        {programme.genre && !small ? (
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexShrink: 0 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: look.tone(programme.tone) }} />
            <Line look={look} size={12} color={look.inkSecondary}>
              {programme.genre}
            </Line>
          </View>
        ) : null}
      </View>
      <Line
        look={look}
        heading={2}
        size={compact ? 20 : spacious ? 32 : small ? 24 : 26}
        style={[
          look.display(),
          sidebar && { maxWidth: '100%' },
          { textShadowColor: look.shadow, textShadowRadius: 40, textShadowOffset: { width: 0, height: 4 } },
        ]}
      >
        {programme.name}
      </Line>
      <View style={{ flexDirection: 'row', flexWrap: sidebar || spacious || (small && (!!programme.replay || !!recordings)) ? 'wrap' : 'nowrap', gap: compact ? 4 : 12, alignItems: 'center', minWidth: 0 }}>
        {!small && programme.replay !== 'catchUp' ? (
          <WatchPill look={look} label={watchLabel} onPress={() => onWatch(channel.id)} testID="guide-watch" />
        ) : null}
        <ReplayPill look={look} channel={channel} programme={programme} onReplay={onReplay} />
        <RecordingPills look={look} programme={programme} recordings={recordings} note={!compact} />
        <Line look={look} size={13} weight={600} tabular>
          {times}
        </Line>
        {programme.airing && !compact ? (
          <>
            <Progress look={look} percent={programme.progress} width={small ? 48 : 120} color={look.accent} />
            <Line look={look} size={12} color={look.programmeLiveInk} tabular>
              {programme.remainingLabel}
            </Line>
          </>
        ) : (
          <Line look={look} size={12} color={look.inkSecondary}>
            {programme.ended ? (programme.replay === 'catchUp' ? msg('catchUp.replayable') : msg('live.ended')) : programme.startsLabel}
          </Line>
        )}
        {!compact ? <ReplayNote look={look} channel={channel} programme={programme} onReplay={onReplay} /> : null}
        {programme.episode && (!small || spacious) ? (
          <Line look={look} size={12} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>
            {programme.episode}
          </Line>
        ) : null}
        {programme.rating && !small ? (
          <View
            style={{
              paddingVertical: 2,
              paddingHorizontal: 6,
              borderRadius: 4,
              borderWidth: 1,
              borderColor: look.edgeStrong,
              flexShrink: 0,
            }}
          >
            <Line look={look} size={12} weight={700} color={look.inkSecondary} style={{ letterSpacing: 0.6 }}>
              {programme.rating}
            </Line>
          </View>
        ) : null}
      </View>
      {spacious && !compact && programme.summary ? (
        <Line look={look} size={14} color={look.inkSecondary} lines={3} style={{ marginTop: 8, lineHeight: 22 }}>
          {programme.summary}
        </Line>
      ) : null}
    </>
  );
}

/** Cinematic's details column: a clear reading order beside the full live picture. */
function SpaciousProgrammeCopy({ look, channel, programme, onWatch, onReplay, recordings }: {
  look: GuideLook;
  channel: GuideChannel;
  programme: GuideProgramme;
  onWatch(id: string): void;
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
  recordings?: LiveRecordings;
}) {
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {programme.airing ? <LiveBadge look={look} /> : null}
        <Eyebrow look={look}>{`${channel.number} · ${channel.name}`}</Eyebrow>
      </View>
      <Line look={look} size={44} lines={1} heading={2} style={look.display()}>{programme.name}</Line>
      <View style={{ gap: 8, maxWidth: 760 }}>
        <Line look={look} size={16} weight={600} tabular>
          {msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel })}
          {programme.airing ? ` · ${programme.remainingLabel}` : ''}
        </Line>
        {programme.episode ? (
          <Line look={look} size={15} color={look.inkSecondary} lines={2}>{programme.episode}</Line>
        ) : null}
        {programme.summary ? (
          <Line look={look} size={16} color={look.inkSecondary} lines={3}
            style={{ lineHeight: Platform.isTV ? 28 : 23 }}>{programme.summary}</Line>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 4 }}>
        {programme.replay !== 'catchUp' ? <WatchPill look={look} label={programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name })}
          onPress={() => onWatch(channel.id)} testID="guide-watch" /> : null}
        <ReplayPill look={look} channel={channel} programme={programme} onReplay={onReplay} />
        <RecordingPills look={look} programme={programme} recordings={recordings} />
        <ReplayNote look={look} channel={channel} programme={programme} onReplay={onReplay} />
        {programme.genre ? <Line look={look} size={13} color={look.inkSecondary}>{programme.genre}</Line> : null}
        {programme.rating ? <Line look={look} size={13} color={look.inkSecondary}>{programme.rating}</Line> : null}
      </View>
    </>
  );
}

function ChannelCopy({
  look,
  channel,
  small,
  sidebar,
  onWatch,
}: {
  look: GuideLook;
  channel: GuideChannel;
  small: boolean;
  sidebar: boolean;
  onWatch(id: string): void;
}) {
  return (
    <>
      <Eyebrow look={look}>{channel.number}</Eyebrow>
      <Line look={look} size={sidebar ? 20 : small ? 24 : 26} heading={2} style={look.display()}>
        {channel.name}
      </Line>
      <View style={sidebar ? { gap: 4, alignItems: 'flex-start' } : { flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        {!small ? <WatchPill look={look} label={msg('live.watch')} onPress={() => onWatch(channel.id)} /> : null}
        <Line look={look} size={13} color={look.inkSecondary} style={sidebar ? { maxWidth: '100%' } : undefined}>
          {!channel.listingsLoaded ? '' : channel.listed ? msg('live.nothingNow') : msg('live.noListings')}
        </Line>
      </View>
    </>
  );
}
