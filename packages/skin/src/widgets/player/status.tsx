// The middle of the screen: nothing while playback runs, the spinner while the engine waits
// (with "Retrying…" and the reason while a refused start is asked again on the server's terms, or
// a plain "Preparing…" while the server prepares the title),
// and a failure card when playback cannot go on: what happened in the server's or engine's
// words (all streams in use, a refusal, a decoder failure), with Try again and Close, and on a
// channel, channel up and down so the viewer can zap away.
import { controlHeight } from '../../control-height';
import { FocusPressable as Pressable } from '../../focus';
import { BlurView } from 'expo-blur';
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { msg } from '@vela/core';
import { PlayerIcon, type PlayerIconName } from './icons';
import type { PlayerLook } from './look';
import { Spinner } from './spinner';
import { useFocusClaim } from '../common/focus-claim';
import type { StartFailure, StartRetrying } from './context';
import { retryingHeading } from './start-failure';
import type { StatusLayout } from './status-layout';

export interface Failed extends StartFailure {
  slowStart?: boolean;
  reconnectingPicture?: boolean;
}

interface Props {
  look: PlayerLook;
  layout: StatusLayout;
  failed: Failed | null;
  waiting: boolean;
  /** What the engine is doing while it waits, for screen readers. */
  waitingLabel: string;
  /** A refused start being asked again: shown in words under the spinner. */
  retrying?: StartRetrying | null;
  onRetry(): void;
  chooseVersion?: () => void;
  useOriginal?: () => void;
  useAutomatic?: () => void;
  onClose(): void;
  /** On a channel: channel up (-1) and down (+1) from the failure card. */
  zap?: (step: -1 | 1) => void;
  /** The channel being dialled from the failure card (the mini guide), or null. */
  dial?: ReactNode;
}

export function Status({ look, layout, failed, waiting, waitingLabel, retrying, onRetry, chooseVersion, useOriginal, useAutomatic, onClose, zap, dial }: Props) {
  if (failed) {
    return (
      <View
        style={{
          alignItems: 'center',
          gap: layout.dialGap,
        }}
        pointerEvents="box-none"
      >
        <FailureCard look={look} layout={layout} failed={failed} onRetry={onRetry} chooseVersion={chooseVersion} useOriginal={useOriginal} useAutomatic={useAutomatic} onClose={onClose} zap={zap} />
        {dial}
      </View>
    );
  }
  if (!waiting && !retrying) return null;
  const preparing = retrying?.preparing === true;
  const heading = retrying ? retryingHeading(retrying) : '';
  return (
    <View
      pointerEvents="none"
      testID="player-status"
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        gap: layout.gap,
        maxWidth: layout.maxWidth,
        marginHorizontal: layout.marginHorizontal,
      }}
    >
      <Spinner look={look} size={layout.spinnerSize} label={retrying ? heading : waitingLabel} />
      {retrying ? (
        <View accessibilityLiveRegion="polite" testID={preparing ? 'player-preparing' : 'player-retrying'} style={{ alignItems: 'center', gap: look.size(layout.compact ? 4 : 6) }}>
          <Text testID="player-status-heading" style={[look.text(layout.compact ? 15 : 16, 600, look.ink), { textAlign: 'center' }]}>{heading}</Text>
          {retrying.message ? (
            <Text style={[look.text(13, 400, look.inkSecondary), { textAlign: 'center', lineHeight: look.size(layout.compact ? 18 : 20) }]}>{retrying.message}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function FailureCard({
  look,
  layout,
  failed,
  onRetry,
  chooseVersion,
  useOriginal,
  useAutomatic,
  onClose,
  zap,
}: {
  look: PlayerLook;
  layout: StatusLayout;
  failed: Failed;
  onRetry(): void;
  chooseVersion?: () => void;
  useOriginal?: () => void;
  useAutomatic?: () => void;
  onClose(): void;
  zap?: (step: -1 | 1) => void;
}) {
  const title = msg(failed.reconnectingPicture ? 'live.reconnecting' : failed.serverNeedsUpdating ? 'server.needsUpdating'
    : failed.unreleased ? 'release.notOutYet' : failed.slowStart ? 'player.start.slow'
    : failed.starting ? 'ui.playbackCouldnTBeStarted' : 'ui.playbackInterrupted');
  const body = (
    <>
      <PlayerIcon name={failed.unreleased ? 'clock' : 'alert'} size={layout.iconSize} color={look.accent} />
      <Text accessibilityRole="header" style={[look.display(layout.titleSize), { textAlign: 'center' }]}>
        {title}
      </Text>
      {useAutomatic ? (
        <Text style={[look.text(layout.messageSize, 400, look.inkSecondary), { textAlign: 'center', lineHeight: layout.messageLineHeight }]}>
          {failed.versionUnavailable && failed.message ? failed.message : msg('player.version.cannotPlay')}
        </Text>
      ) : failed.message && failed.message !== title ? (
        <Text style={[look.text(layout.messageSize, 400, look.inkSecondary), { textAlign: 'center', lineHeight: layout.messageLineHeight }]}>
          {failed.message}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'center',
          columnGap: layout.actionsGap,
          // A TV's focus ring reaches past its button, so a second row keeps clear of it.
          rowGap: look.tv ? layout.actionsGap * 2 : layout.actionsGap,
          marginTop: layout.actionsMarginTop,
        }}
      >
        {failed.unreleased || failed.versionUnavailable || failed.serverNeedsUpdating ? null : <Pill look={look} layout={layout} label={msg('ui.tryAgain')} primary={!useAutomatic} preferred={!useAutomatic} onPress={onRetry} testID="player-retry" />}
        {chooseVersion ? <Pill look={look} layout={layout} label={msg(failed.versionUnavailable ? 'player.version.tryAnother' : 'player.start.chooseVersion')} primary={failed.versionUnavailable && !useAutomatic} preferred={!useAutomatic && failed.versionUnavailable} onPress={chooseVersion} testID="player-start-choose-version" /> : null}
        {useAutomatic ? <Pill look={look} layout={layout} label={msg('player.version.useAutomatic')} primary preferred onPress={useAutomatic} testID="player-use-automatic" /> : null}
        {useOriginal ? <Pill look={look} layout={layout} label={msg('player.streaming.useOriginal')} onPress={useOriginal} testID="player-use-original" /> : null}
        <Pill look={look} layout={layout} label={msg('ui.closePlayer')} preferred={failed.serverNeedsUpdating || failed.unreleased || (failed.versionUnavailable && !chooseVersion && !useAutomatic)} onPress={onClose} testID="player-failure-close" />
      </View>
      {zap ? (
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: layout.actionsGap }}>
          <Pill look={look} layout={layout} icon="channelUp" label={msg('live.channelUp')} onPress={() => zap(-1)} testID="player-failure-channel-up" />
          <Pill look={look} layout={layout} icon="channelDown" label={msg('live.channelDown')} onPress={() => zap(1)} testID="player-failure-channel-down" />
        </View>
      ) : null}
    </>
  );
  return (
    <View
      accessibilityRole="alert"
      testID="player-status"
      style={{
        alignItems: 'center',
        flexShrink: 1,
        gap: layout.compact ? undefined : layout.gap,
        marginHorizontal: layout.marginHorizontal,
        maxWidth: layout.maxWidth,
        // Bounded only where its content scrolls: a card is never clipped with no way to reach a button.
        maxHeight: layout.compact && layout.availableHeight > 0 ? layout.availableHeight : undefined,
        paddingVertical: layout.compact ? 0 : layout.paddingVertical,
        paddingHorizontal: layout.compact ? 0 : layout.paddingHorizontal,
        borderRadius: Math.min(look.radiusPanel, look.size(24)),
        borderWidth: 1,
        borderColor: look.glassEdge,
        overflow: 'hidden',
        boxShadow: `0px 30px 90px ${look.shadow}`,
      }}
    >
      <BlurView intensity={70} tint="dark" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: look.glass }]} />
      {layout.compact ? (
        <ScrollView
          bounces={false}
          showsVerticalScrollIndicator={false}
          style={{ flexGrow: 0, flexShrink: 1 }}
          contentContainerStyle={{
            alignItems: 'center',
            gap: layout.gap,
            paddingVertical: layout.paddingVertical,
            paddingHorizontal: layout.paddingHorizontal,
          }}
        >
          {body}
        </ScrollView>
      ) : body}
    </View>
  );
}

interface PillProps {
  look: PlayerLook;
  layout: StatusLayout;
  label: string;
  /** An icon-only pill (the label is for screen readers). */
  icon?: PlayerIconName;
  primary?: boolean;
  preferred?: boolean;
  onPress(): void;
  testID: string;
}

function Pill({ look, layout, label, icon, primary, preferred, onPress, testID }: PillProps) {
  const claim = useFocusClaim(preferred);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const filled = primary || (look.tv && focus);
  const halfHeight = Math.round(layout.pillHeight / 2);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hasTVPreferredFocus={claim}
      testID={testID}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={{
        ...controlHeight(layout.pillHeight, layout.pillPaddingVertical),
        paddingHorizontal: icon ? layout.pillIconPaddingHorizontal : layout.pillPaddingHorizontal,
        justifyContent: 'center',
        borderRadius: look.radiusControl >= halfHeight ? halfHeight : look.radiusControl,
        backgroundColor: filled ? look.ink : hover ? look.controlHover : look.control,
        borderWidth: filled ? 0 : 1,
        borderColor: look.glassEdgeStrong,
        opacity: hover && filled ? 0.9 : 1,
        outlineColor: look.accent,
        outlineStyle: 'solid',
        outlineWidth: focus ? (look.tv ? look.size(3) : 2) : 0,
        outlineOffset: look.tv ? look.size(3) : 2,
        transform: [{ scale: look.tv && focus && !look.still ? 1.06 : 1 }],
      }}
    >
      {icon ? (
        <PlayerIcon name={icon} size={look.size(20)} color={filled ? look.inkInverse : look.ink} />
      ) : (
        <Text style={look.text(14, 600, filled ? look.inkInverse : look.ink)}>{label}</Text>
      )}
    </Pressable>
  );
}
