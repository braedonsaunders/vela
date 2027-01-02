import { numberedChannelName } from './channel-layout';
import { artworkPresentation } from '../../artwork-fit';
// The guide's half-height header: the selected programme over its artwork, compact beside the
// live preview tile, with Watch, its times and how far it has run.
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { memo, useDeferredValue, useLayoutEffect, useState, type ReactNode } from 'react';
import { catchUpRefusalMessage, guideClockProgramme, msg, type GuideChannel, type GuideProgramme, type LiveRecordings } from '@vela/core';
import { controlHeight } from '../../control-height';
import { PagePaint } from '../../page-paint';
import { guideHeroPaint } from './hero-paint';
import { GUIDE_COPY_GAP, guideCopyTop, guideDescriptionLines } from './geometry';
import { alpha, focusRing, type GuideLook } from './look';
import { ChannelFailureBadge } from './channel-failure-badge';
import { GUIDE_COMPACT_PILL_SIZE, guidePillMetrics } from './channel-failure';
import { Glyph, Line, LiveBadge, Press, Progress } from './parts';
import { useGuideLightweight } from './focus';
import { IconButton, PHONE_CONTROL } from './controls-bar';
import { RecordingPills } from './recording';
import { ReminderControl, ReminderPill, useReminderAction } from './reminder-button';
import { useGuideClockEpoch } from './clock';
import { useGuideCovered } from './live';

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
  alignPreview?: boolean;
  height: number;
  pageHeight: number;
  headerTop: number;
  onRequiredHeight?(height: number): void;
  compact?: boolean;
  sidebar?: boolean;
  phone?: boolean;
  touchHeader?: boolean;
  touchActions?: boolean;
  tvHeader?: boolean;
  /** A TV's panel lies over the copy, and would leave cut-off ends of it beside itself. */
  behindPanel?: boolean;
  onContentHeight?(height: number): void;
  tileMarksLive?: boolean;
  localClock?: boolean;
  onWatch(channelId: string): void;
  /** The server offers catch-up: Start over and Replay act here, and a past programme says why it cannot. */
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
  /** This viewer's recordings (features.liveRecording): Record and Cancel act here. */
  recordings?: LiveRecordings;
}

export const GuideHero = memo(function GuideHero({ look, channel, programme, small, still, inset, side, onWatch, onReplay, recordings, spacious = false, copyTop = 0, alignPreview = false, height, pageHeight, headerTop, onRequiredHeight, compact = false, sidebar = false, phone = false, tileMarksLive = false, localClock = false, touchHeader = false, touchActions = false, tvHeader = false, behindPanel = false, onContentHeight }: HeroProps) {
  const lightweight = useGuideLightweight();
  const covered = useGuideCovered();
  const deferArtwork = useDeferredValue(lightweight);
  const epoch = useGuideClockEpoch(localClock && !lightweight && !covered);
  const fitted = touchHeader || tvHeader;
  if (lightweight) return fitted ? <View style={{ height }} /> : null;
  const fitCopy = spacious && !compact && !!programme;
  const top = fitCopy && !alignPreview ? copyTop + guideCopyTop(height) : copyTop;
  const bottom = small ? 12 : 8;
  const artwork = programme && !deferArtwork ? programme : undefined;
  const composition = artwork && guideHeroPaint(look, { uri: artwork.art, fit: artwork.artFit,
    glow: artwork.tone >= 0 ? alpha(look.tone(artwork.tone), 0.14) : undefined },
    { height, top: headerTop, pageHeight, small });
  return (
    <View nativeID={process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? 'vela-guide-hero' : undefined}
      onLayout={fitted && onContentHeight ? event => onContentHeight(event.nativeEvent.layout.height) : undefined}
      style={fitted ? undefined : phone ? { minHeight: height, justifyContent: alignPreview ? 'flex-start' : 'center' } : StyleSheet.absoluteFill}>
      <PagePaint composition={composition} plain={artwork ? <HeroArt look={look} programme={artwork} small={small} still={still} glowOpacity={0.04} /> : null}>
        {artwork ? <HeroArt look={look} programme={artwork} small={small} still={still} /> : null}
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
      </PagePaint>
      <View
        style={fitted ? { marginLeft: side, marginRight: inset, paddingBottom: tvHeader ? 4 : 2, opacity: behindPanel ? 0 : 1 } : phone ? { marginLeft: side, marginRight: inset, paddingTop: alignPreview ? 0 : 2, paddingBottom: 2 } : {
          position: 'absolute',
          left: side,
          right: inset,
          top,
          bottom: 0,
          justifyContent: alignPreview || fitCopy || compact && copyTop > 0 ? 'flex-start' : spacious ? 'center' : 'flex-end',
          paddingBottom: bottom,
        }}
      >
        <View
          style={{ gap: fitted ? (tvHeader ? 5 : 3) : spacious && !compact ? GUIDE_COPY_GAP : small ? 4 : 3, minWidth: 0 }}
          accessibilityRole="summary"
          accessibilityLabel={msg('live.selectedProgramme')}
          accessibilityLiveRegion="polite"
        >
          {tvHeader ? (
            <RemoteProgrammeCopy look={look} channel={channel}
              programme={programme && guideClockProgramme(programme, epoch)} spacious={spacious}
              onWatch={onWatch} onReplay={onReplay} recordings={recordings} />
          ) : touchHeader ? (
            <TouchProgrammeCopy look={look} channel={channel} programme={programme && guideClockProgramme(programme, epoch)}
              onWatch={onWatch} onReplay={onReplay} recordings={recordings} />
          ) : phone ? (
            <PhoneProgrammeCopy touchActions={touchActions} look={look} channel={channel} programme={programme} tileMarksLive={tileMarksLive}
              onWatch={onWatch} onReplay={onReplay} recordings={recordings} />
          ) : programme ? (
            <ProgrammeCopy height={height - top - bottom} onRequiredHeight={onRequiredHeight} look={look} channel={channel} programme={guideClockProgramme(programme, epoch)} small={small || compact} onWatch={onWatch} onReplay={onReplay} recordings={recordings} spacious={spacious} compact={compact} sidebar={sidebar} />
          ) : (
            <ChannelCopy look={look} channel={channel} small={small} sidebar={sidebar} onWatch={onWatch} />
          )}
        </View>
      </View>
    </View>
  );
});

/** The picture stands close beside the touch copy: a channel's name cut off by it must still end short of it. */
const COPY_END = 8;

function PhoneProgrammeCopy({ look, channel, programme, tileMarksLive, onWatch, onReplay, recordings, touchActions }:
  Pick<HeroProps, 'look' | 'channel' | 'programme' | 'tileMarksLive' | 'touchActions' | 'onWatch' | 'onReplay' | 'recordings'>) {
  const kind = programme?.replay;
  return (
    <>
      <ChannelLine look={look} channel={channel} live={programme?.airing && !tileMarksLive} compact>
        <Line look={look} size={11} weight={650} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>{touchActions ? numberedChannelName(channel.name, channel.number) : channel.name}</Line>
      </ChannelLine>
      <Line look={look} size={18} heading={2} style={look.display()}>
        {programme?.name ?? (!channel.listingsLoaded ? '' : channel.listed ? msg('live.nothingNow') : msg('live.noListings'))}
      </Line>
      {touchActions ? <TouchHeaderActions look={look} channel={channel} programme={programme} onWatch={onWatch}
        onReplay={onReplay} recordings={recordings} /> : <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 4, rowGap: 2 * PHONE_CONTROL.slop.top,
        alignItems: 'center', paddingVertical: PHONE_CONTROL.slop.top }}>
        {kind !== 'catchUp' ? <IconButton phone look={look} label={!programme || programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name })}
          glyph="play-fill" color={look.accent} testID="guide-watch" onPress={() => onWatch(channel.id)} /> : null}
        {programme && kind && onReplay ? <IconButton phone look={look} glyph="replay"
          label={msg(kind === 'startOver' ? 'catchUp.startOver' : 'catchUp.watch')}
          testID={kind === 'startOver' ? 'guide-start-over' : 'guide-replay'} onPress={() => onReplay(channel.id, programme.id, kind)} /> : null}
        {programme ? <ReminderPill look={look} programme={programme} phone /> : null}
        {programme ? <RecordingPills look={look} programme={programme} recordings={recordings} note={false} phone /> : null}
      </View>}
    </>
  );
}

/** Programme details overlay the guide when the full-width listings have no header. */
export function GuideProgrammeDetails({ look, side, channel, programme, recordings, onWatch, onReplay, onClose }:
  Pick<HeroProps, 'look' | 'side' | 'channel' | 'onWatch' | 'onReplay' | 'recordings'>
  & { programme: GuideProgramme; onClose(): void }) {
  return <Modal transparent visible supportedOrientations={['portrait', 'landscape']} onRequestClose={onClose}>
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: side, paddingVertical: 12 }}>
      <Pressable accessible={false} onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: look.shadow }]} />
      <View accessibilityViewIsModal style={{ width: '100%', maxWidth: 520, flexShrink: 1, borderRadius: look.radiusTile,
        backgroundColor: look.ui.popover, borderWidth: 1, borderColor: look.edge }}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 6 }}>
          <View style={{ alignSelf: 'flex-end' }}>
            <IconButton look={look} label={msg('ui.close')} glyph="close" onPress={onClose} phone />
          </View>
          <TouchProgrammeCopy look={look} channel={channel} programme={programme}
            onWatch={id => { onClose(); onWatch(id); }}
            onReplay={onReplay && ((id, programmeId, kind) => { onClose(); onReplay(id, programmeId, kind); })}
            recordings={recordings} />
          {programme.summary ? <Line look={look} size={13} lines={0}>{programme.summary}</Line> : null}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

function TouchProgrammeCopy({ look, channel, programme, onWatch, onReplay, recordings }:
  Pick<HeroProps, 'look' | 'channel' | 'programme' | 'onWatch' | 'onReplay' | 'recordings'>) {
  return <>
    <ChannelLine look={look} channel={channel} live={programme?.airing} compact>
      <Line look={look} size={12} weight={650} color={look.inkSecondary} style={{ flexShrink: 1, minWidth: 0 }}>{numberedChannelName(channel.name, channel.number)}</Line>
    </ChannelLine>
    <Line look={look} size={18} heading={2} style={look.display()}>
      {programme?.name ?? (!channel.listingsLoaded ? '' : channel.listed ? msg('live.nothingNow') : msg('live.noListings'))}
    </Line>
    {programme ? <Line look={look} size={12} color={look.inkSecondary}>
      {msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel })}
    </Line> : null}
    <TouchHeaderActions look={look} channel={channel} programme={programme} onWatch={onWatch}
      onReplay={onReplay} recordings={recordings} />
  </>;
}

/** Keep the ten-foot face sizes and focus sequence while giving the text its natural height. */
function RemoteProgrammeCopy({ look, channel, programme, spacious, onWatch, onReplay, recordings }:
  Pick<HeroProps, 'look' | 'channel' | 'programme' | 'spacious' | 'onWatch' | 'onReplay' | 'recordings'>) {
  const [width, setWidth] = useState(0);
  const [watchWidth, setWatchWidth] = useState(0);
  const [replayWidth, setReplayWidth] = useState(0);
  const [reminderWidth, setReminderWidth] = useState(0);
  const reminder = useReminderAction(programme);
  if (!programme) return <ChannelCopy look={look} channel={channel} small={false} sidebar={false} onWatch={onWatch} />;
  const watch = programme.replay !== 'catchUp';
  const replay = !!programme.replay && !!onReplay;
  const gap = 12;
  return <>
    <ChannelLine look={look} channel={channel} live={programme.airing}>
      <Eyebrow look={look}>{`${channel.number} · ${channel.name}`}</Eyebrow>
    </ChannelLine>
    <Line look={look} size={spacious ? 44 : 26} heading={2} style={look.display()}>{programme.name}</Line>
    <Line look={look} size={spacious ? 16 : 13} weight={600} tabular>
      {msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel })}
      {programme.airing ? ` · ${programme.remainingLabel}` : ''}
    </Line>
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: 'row', alignItems: 'center', gap }}>
      {watch ? <View onLayout={event => setWatchWidth(event.nativeEvent.layout.width)}>
        <WatchPill look={look} label={programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name })}
          onPress={() => onWatch(channel.id)} testID="guide-watch" />
      </View> : null}
      {replay ? <View onLayout={event => setReplayWidth(event.nativeEvent.layout.width)}>
        <ReplayPill look={look} channel={channel} programme={programme} onReplay={onReplay} />
      </View> : null}
      {reminder ? <View onLayout={event => setReminderWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', gap, flexShrink: 1 }}>
        <ReminderControl look={look} reminder={reminder} />
      </View> : null}
      <RecordingPills look={look} programme={programme} recordings={recordings} note={false} combined
        choiceWidth={Math.max(0, width - (watch ? watchWidth + gap : 0) - (replay ? replayWidth + gap : 0) - (reminder ? reminderWidth + gap : 0))} choiceGap={gap} remote />
    </View>
  </>;
}

function TouchHeaderActions({ look, channel, programme, onWatch, onReplay, recordings }:
  Pick<HeroProps, 'look' | 'channel' | 'programme' | 'onWatch' | 'onReplay' | 'recordings'>) {
  const kind = programme?.replay;
  const [width, setWidth] = useState(0);
  const [primary, setPrimary] = useState(0);
  const [replayWidth, setReplayWidth] = useState(0);
  const [reminderWidth, setReminderWidth] = useState(0);
  const reminder = useReminderAction(programme);
  const watch = kind !== 'catchUp';
  const replay = !!programme && !!kind && !!onReplay;
  const label = msg('live.watch');
  return (
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: PHONE_CONTROL.slop.top }}>
      {watch ? <View onLayout={event => setPrimary(event.nativeEvent.layout.width)} style={{ flexShrink: 1, minWidth: PHONE_CONTROL.target, maxWidth: width ? Math.max(PHONE_CONTROL.target, width - (replay ? 48 : 0) - (reminder ? 48 : 0) - (recordings ? 48 : 0)) : undefined }}>
        <Press label={label} testID="guide-watch" hitSlop={PHONE_CONTROL.slop}
          onPress={() => onWatch(channel.id)}
          style={({ pressed, focused }) => ({
            minHeight: PHONE_CONTROL.size, minWidth: PHONE_CONTROL.target, paddingHorizontal: 8,
            justifyContent: 'center', alignItems: 'center', borderRadius: look.radiusControl,
            backgroundColor: pressed ? look.controlHover : look.accent, borderColor: look.ink,
            borderWidth: focused ? 1 : 0,
          })}>
          <Line look={look} size={13} weight={650} color={look.onAccent}>{label}</Line>
        </Press>
      </View> : null}
      {replay ? <View onLayout={event => setReplayWidth(event.nativeEvent.layout.width)}>
        <IconButton phone look={look} glyph="replay" label={msg(kind === 'startOver' ? 'catchUp.startOver' : 'catchUp.watch')}
          testID={kind === 'startOver' ? 'guide-start-over' : 'guide-replay'} onPress={() => onReplay(channel.id, programme.id, kind)} />
      </View> : null}
      {reminder ? <View onLayout={event => setReminderWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 }}>
        <ReminderControl look={look} reminder={reminder} phone />
      </View> : null}
      {programme ? <RecordingPills look={look} programme={programme} recordings={recordings} note={false} combined
        choiceWidth={Math.max(0, width - (watch ? primary + 4 : 0) - (replay ? replayWidth + 4 : 0) - (reminder ? reminderWidth + 4 : 0))} /> : null}
    </View>
  );
}

const HeroArt = memo(function HeroArt({
  look,
  programme,
  small,
  still,
  glowOpacity = 0.14,
}: {
  look: GuideLook;
  programme: GuideProgramme;
  small: boolean;
  still: boolean;
  glowOpacity?: number;
}) {
  const { frame, contentFit } = artworkPresentation(programme.artFit);
  const glow = {
    position: 'absolute',
    left: '-8%',
    top: '-60%',
    width: '60%',
    height: '200%',
    // The full artwork uses scrims above this tint. The artwork-free pane paints only the subdued tone.
    opacity: glowOpacity,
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
}, (a, b) => a.look === b.look && a.small === b.small && a.still === b.still && a.glowOpacity === b.glowOpacity
  && a.programme.art === b.programme.art && a.programme.artFit === b.programme.artFit && a.programme.tone === b.programme.tone);

function Eyebrow({ look, children, size = 12 }: { look: GuideLook; children: string; size?: number }) {
  return (
    <Line
      look={look}
      size={size}
      weight={650}
      color={look.inkSecondary}
      style={{ letterSpacing: size * 0.18, textTransform: 'uppercase', flexShrink: 1, minWidth: 0 }}
    >
      {children}
    </Line>
  );
}

function ChannelLine({ look, channel, live, compact, children }: {
  look: GuideLook; channel: GuideChannel; live?: boolean; compact?: boolean; children: ReactNode;
}) {
  const size = compact ? GUIDE_COMPACT_PILL_SIZE : 12;
  return <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0,
    gap: compact ? 5 : 10, paddingEnd: compact ? COPY_END : undefined }}>
    {live ? <LiveBadge look={look} size={size} /> : null}
    {/* As tall as the badge, so the guide below stays put when a programme that isn't live is chosen. */}
    {compact || live === undefined ? children
      : <View style={{ flexShrink: 1, minWidth: 0, paddingVertical: guidePillMetrics(size).paddingY }}>{children}</View>}
    <ChannelFailureBadge look={look} failing={channel.failing} size={size} />
  </View>;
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
        boxShadow: focusRing(look, focused),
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
        boxShadow: focusRing(look, focused),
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
  height,
  onRequiredHeight,
}: {
  height: number;
  onRequiredHeight?(height: number): void;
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
  if (spacious && !compact) return <SpaciousProgrammeCopy height={height} onRequiredHeight={onRequiredHeight} look={look} channel={channel} programme={programme} onWatch={onWatch} onReplay={onReplay} recordings={recordings} />;
  const times = msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel });
  const watchLabel = programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name });
  return (
    <>
      <View style={sidebar ? { gap: 4, alignItems: 'flex-start' } : { flexDirection: 'row', gap: 10, alignItems: 'center', minWidth: 0 }}>
        <ChannelLine look={look} channel={channel} live={programme.airing}>
          <Eyebrow look={look}>{`${channel.number} · ${channel.name}`}</Eyebrow>
        </ChannelLine>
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
        <ReminderPill look={look} programme={programme} />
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
    </>
  );
}

/** Cinematic's details column: a clear reading order beside the full live picture. */
function SpaciousProgrammeCopy({ look, channel, programme, onWatch, onReplay, recordings, height, onRequiredHeight }: {
  look: GuideLook;
  channel: GuideChannel;
  programme: GuideProgramme;
  onWatch(id: string): void;
  onReplay?(channelId: string, programmeId: string, kind: 'catchUp' | 'startOver'): void;
  recordings?: LiveRecordings;
  height: number;
  onRequiredHeight?(height: number): void;
}) {
  const [headingHeight, setHeadingHeight] = useState(125);
  const [actionsHeight, setActionsHeight] = useState(34);
  const required = headingHeight + GUIDE_COPY_GAP + actionsHeight;
  useLayoutEffect(() => { onRequiredHeight?.(required); }, [onRequiredHeight, required]);
  const lineHeight = Platform.isTV ? 28 : 23;
  const lines = guideDescriptionLines(height, headingHeight, actionsHeight, lineHeight);
  return (
    <>
      <View style={{ gap: GUIDE_COPY_GAP, flexShrink: 0 }} onLayout={event => setHeadingHeight(event.nativeEvent.layout.height)}>
        <ChannelLine look={look} channel={channel} live={programme.airing}>
          <Eyebrow look={look}>{`${channel.number} · ${channel.name}`}</Eyebrow>
        </ChannelLine>
        <Line look={look} size={44} lines={1} heading={2} style={look.display()}>{programme.name}</Line>
        <View style={{ gap: 8, maxWidth: 760 }}>
          <Line look={look} size={16} weight={600} tabular>
            {msg('ui.startEnd', { start: programme.startLabel, end: programme.endLabel })}
            {programme.airing ? ` · ${programme.remainingLabel}` : ''}
          </Line>
          {programme.episode ? (
            <Line look={look} size={15} color={look.inkSecondary} lines={2}>{programme.episode}</Line>
          ) : null}
        </View>
      </View>
      {lines > 0 && programme.summary ? (
        <Line look={look} size={16} color={look.inkSecondary} lines={lines}
          style={{ maxWidth: 760, lineHeight }}>{programme.summary}</Line>
      ) : null}
      <View onLayout={event => setActionsHeight(event.nativeEvent.layout.height)}
        style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingTop: 4, flexShrink: 0 }}>
        {programme.replay !== 'catchUp' ? <WatchPill look={look} label={programme.airing ? msg('live.watch') : msg('ui.watchChannel', { channel: channel.name })}
          onPress={() => onWatch(channel.id)} testID="guide-watch" /> : null}
        <ReplayPill look={look} channel={channel} programme={programme} onReplay={onReplay} />
        <ReminderPill look={look} programme={programme} />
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
      <ChannelLine look={look} channel={channel}>
        <Line look={look} size={sidebar ? 20 : small ? 24 : 26} heading={2} style={[look.display(), { flexShrink: 1, minWidth: 0 }]}>
          {channel.name}
        </Line>
      </ChannelLine>
      <View style={sidebar ? { gap: 4, alignItems: 'flex-start' } : { flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        {!small ? <WatchPill look={look} label={msg('live.watch')} onPress={() => onWatch(channel.id)} /> : null}
        <Line look={look} size={13} color={look.inkSecondary} style={sidebar ? { maxWidth: '100%' } : undefined}>
          {!channel.listingsLoaded ? '' : channel.listed ? msg('live.nothingNow') : msg('live.noListings')}
        </Line>
      </View>
    </>
  );
}
