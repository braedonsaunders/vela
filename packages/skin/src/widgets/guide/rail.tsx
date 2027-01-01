import { numberedChannelName, type GuideChannelIdentity } from './channel-layout';
// A channel's cell in the guide's rail: number, logo on its neutral tile, name, favourite star and
// how far the programme on now has run. Pressing it watches the channel.
import { guideTapLabel, type PhoneGuideActivation } from './phone-activation';
import { Platform, View } from 'react-native';
import { memo } from 'react';
import { guideClockChannel } from '@vela/core';
import { useGuideClockEpoch } from './clock';
import { msg, type GuideChannel } from '@vela/core';
import { railId } from './geometry';
import type { GuideLook } from './look';
import { guideChannelFailure, guideChannelFailureLabel, guideRailSubtitle, type GuideChannelFailure } from './channel-failure';
import { guideChannelStarLabel } from './channel-star';
import { ChannelFailureSign, Line, LogoTile, Press, Progress } from './parts';
import { useGuideChannelFocus, type GuideRowFocus } from './row-focus';

interface RailProps {
  look: GuideLook;
  identity?: GuideChannelIdentity;
  touch?: boolean;
  landscapeRows?: boolean;
  activation?: PhoneGuideActivation;
  lightweight: boolean;
  channel: GuideChannel;
  small: boolean;
  phone?: boolean;
  width: number;
  row: number;
  selected: boolean;
  focus?: GuideRowFocus;
  onWatch(channelId: string): void;
}

export const RailCell = memo(function RailCell({ look, identity, touch, landscapeRows, activation, lightweight, channel, small, phone = false, width, row, selected, focus, onWatch }: RailProps) {
  const logicalFocus = useGuideChannelFocus(focus, channel.id);
  const slim = !!touch && small && !identity;
  const logoHeight = identity?.logoHeight ?? (slim ? Math.min(24, Math.floor(row * 0.42)) : phone ? 32 : small ? 40 : 36);
  const logoWidth = identity?.logoWidth ?? (small ? 64 : 58);
  const failure = guideChannelFailure(channel.failing, look.channelFailures);
  const tile = lightweight ? null : <LogoTile
    look={look} channelId={channel.id} logo={channel.logo} name={channel.name} favourite={channel.favorite} failure={failure}
    width={logoWidth} height={logoHeight} padding={slim ? 3 : undefined} size={slim ? 11 : undefined}
  />;
  return (
    <Press
      nativeID={railId(channel.id)}
      label={guideChannelFailureLabel(guideChannelStarLabel(guideTapLabel(activation, channel.id, touch ? numberedChannelName(channel.name, channel.number) : channel.name), channel.favorite), failure)}
      onPress={() => onWatch(channel.id)}
      // On TV the focus engine walks the programmes; the rail stays a pointer and touch target.
      focusable={!Platform.isTV}
      style={({ hovered, focused }) => ({
        width,
        height: row,
        flexDirection: (phone || slim) && !identity ? 'column' : 'row',
        alignItems: 'center',
        gap: identity?.gap ?? (slim ? 2 : small ? 0 : 12),
        justifyContent: small && !identity ? 'center' : 'flex-start',
        paddingLeft: identity?.inset ?? (small ? 8 : 16),
        paddingRight: identity?.inset ?? (small ? 8 : 14),
        borderBottomWidth: 1,
        borderBottomColor: look.hairline,
        backgroundColor: selected || logicalFocus || focused || hovered ? look.railOn : look.rail,
        boxShadow: focused ? `inset 0px 0px 0px 2px ${look.accent}` : undefined,
      })}
    >
      {({ hovered, focused }) => <>
        {touch ? null : !small && lightweight ? <View style={{ width: 42 }} /> : !small ? (
          <Line
            look={look}
            size={12}
            color={look.inkQuiet}
            tabular
            // Five digits (a 10,000-channel lineup) or a sub-channel like 100.12 fit before ellipsis.
            style={{ width: 42, textAlign: 'right', flexShrink: 0 }}
          >
            {channel.number}
          </Line>
        ) : null}
        {lightweight ? (
          <View style={{ width: logoWidth, height: logoHeight, justifyContent: 'center' }}>
            {failure ? <ChannelFailureSign status={failure} tileHeight={logoHeight} /> : null}
            {small && !slim ? <Line look={look} size={12} lines={2}>{channel.name}</Line> : null}
          </View>
        ) : small && !touch && !phone ? (
          <View style={{ width: logoWidth, height: logoHeight }}>
            {tile}
            <Line look={look} size={12} weight={700} tabular
              style={{ position: 'absolute', right: 3, bottom: 2, textShadowColor: look.shadow, textShadowRadius: 3 }}>
              {channel.number}
            </Line>
          </View>
        ) : tile}
        {phone && !touch && !lightweight ? (
          <Line look={look} size={11} color={look.inkSecondary} weight={650} tabular style={{ maxWidth: width - 16 }}>
            {channel.number}
          </Line>
        ) : null}
        {slim ? <Line nativeID={`guide-name-${channel.id}`} look={look} size={11} lines={row >= 52 ? 2 : 1}
          style={{ width: width - 4, maxWidth: width - 4, marginHorizontal: -6, paddingHorizontal: 6, textAlign: 'center' }}>{channel.name}</Line> : null}
        {landscapeRows ? <Line nativeID={`guide-name-${channel.id}`} look={look} size={14} weight={620}
          style={{ flex: 1, minWidth: 0 }}>{channel.name}</Line> : !small || identity ? (
          <RailText look={look} channel={channel} lightweight={lightweight} failure={failure}
            highlighted={selected || logicalFocus || hovered || focused} />
        ) : null}
      </>}
    </Press>
  );
});

function RailText({ look, channel: original, lightweight, failure, highlighted }: {
  look: GuideLook; channel: GuideChannel; lightweight: boolean; failure?: GuideChannelFailure; highlighted: boolean;
}) {
  const channel = guideClockChannel(original, useGuideClockEpoch(!lightweight));
  const progress = !failure && channel.nowId ? channel.nowProgress : undefined;
  const empty = channel.listingsLoaded && !channel.listed;
  const subtitle = guideRailSubtitle(failure, progress, channel.group, !failure && empty ? msg('live.noListings') : undefined, empty);
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Line nativeID={`guide-name-${channel.id}`} look={look} size={14} weight={620} lines={2}>
        {channel.name}
      </Line>
      {/* The airing programme's own cell says how long is left; the rail keeps the channel's
          name whole and shows only how far along it is. */}
      {progress != null ? (
        <View style={{ marginTop: 3, height: 2 }}>
          {lightweight ? null : <Progress look={look} percent={progress} height={2} />}
        </View>
      ) : (
        <View style={{ height: 20 }}>
          {lightweight && !failure ? null : <Line look={look} size={12} color={(highlighted ? failure?.railOnInk : failure?.railInk) ?? look.inkQuiet}>
            {subtitle}
          </Line>}
        </View>
      )}
    </View>
  );
}
