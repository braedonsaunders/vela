import { guideChannelName, type GuideChannelIdentity } from './channel-layout';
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
import { Glyph, Line, LogoTile, Press, Progress } from './parts';
import { useGuideChannelFocus, type GuideRowFocus } from './row-focus';

interface RailProps {
  look: GuideLook;
  identity?: GuideChannelIdentity;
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

export const RailCell = memo(function RailCell({ look, identity, activation, lightweight, channel, small, phone = false, width, row, selected, focus, onWatch }: RailProps) {
  const badge = identity && channel.number.length > 0 && channel.number.length <= identity.badgeCharacters;
  const logicalFocus = useGuideChannelFocus(focus, channel.id);
  return (
    <Press
      nativeID={railId(channel.id)}
      label={guideTapLabel(activation, channel.id, channel.name)}
      onPress={() => onWatch(channel.id)}
      // On TV the focus engine walks the programmes; the rail stays a pointer and touch target.
      focusable={!Platform.isTV}
      style={({ hovered, focused }) => ({
        width,
        height: row,
        flexDirection: phone && !identity ? 'column' : 'row',
        alignItems: 'center',
        gap: identity?.gap ?? (small ? 0 : 12),
        justifyContent: small && !identity ? 'center' : 'flex-start',
        paddingLeft: identity?.inset ?? (small ? 8 : 16),
        paddingRight: identity?.inset ?? (small ? 8 : 14),
        borderBottomWidth: 1,
        borderBottomColor: look.hairline,
        backgroundColor: selected || logicalFocus || focused || hovered ? look.railOn : look.rail,
        boxShadow: focused ? `inset 0px 0px 0px 2px ${look.accent}` : undefined,
      })}
    >
      {identity ? null : !small && lightweight ? <View style={{ width: 42 }} /> : !small ? (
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
      <View style={{ width: identity?.logoWidth ?? (small ? 64 : 58), height: identity?.logoHeight ?? (phone ? 32 : small ? 40 : 36), justifyContent: 'center' }}>
        {lightweight ? (small ? <Line look={look} size={12} lines={2}>{channel.name}</Line> : null) : <LogoTile
          look={look}
          channelId={channel.id}
          logo={channel.logo}
          name={channel.name}
          width={identity?.logoWidth ?? (small ? 64 : 58)}
          height={identity?.logoHeight ?? (phone ? 32 : small ? 40 : 36)}
        />}
        {badge && !lightweight ? <GuideChannelBadge look={look} number={channel.number} identity={identity} /> : null}
        {small && !identity && !phone && !lightweight ? (
          <Line
            look={look}
            size={12}
            weight={700}
            tabular
            style={{ position: 'absolute', right: 3, bottom: 2, textShadowColor: look.shadow, textShadowRadius: 3 }}
          >
            {channel.number}
          </Line>
        ) : null}
      </View>
      {phone && !identity && !lightweight ? (
        <Line look={look} size={11} color={look.inkSecondary} weight={650} tabular style={{ maxWidth: width - 16 }}>
          {channel.number}
        </Line>
      ) : null}
      {!small || identity ? <RailText look={look} channel={channel} lightweight={lightweight} identity={identity} /> : null}
    </Press>
  );
});

function RailText({ look, channel: original, lightweight, identity }: { look: GuideLook; channel: GuideChannel; lightweight: boolean; identity?: GuideChannelIdentity }) {
  const channel = guideClockChannel(original, useGuideClockEpoch(!lightweight));
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <View style={{ flexDirection: 'row', gap: 5, alignItems: 'center' }}>
        <Line nativeID={`guide-name-${channel.id}`} look={look} size={14} weight={620} lines={2} style={{ flexShrink: 1 }}>
          {identity ? guideChannelName(channel.name, channel.number, identity) : channel.name}
        </Line>
        {!lightweight && channel.favorite ? (
          <View accessibilityLabel={msg('live.favourite')} accessible>
            <Glyph name="star-fill" size={10} color={look.accent} />
          </View>
        ) : null}
      </View>
      {/* The airing programme's own cell says how long is left; the rail keeps the channel's
          name whole and shows only how far along it is. */}
      {channel.nowId ? (
        <View style={{ marginTop: 3, height: 2 }}>
          {lightweight ? null : <Progress look={look} percent={channel.nowProgress} height={2} />}
        </View>
      ) : (
        <View style={{ height: 20 }}>
          {lightweight ? null : <Line look={look} size={12} color={look.inkQuiet}>
            {!channel.listingsLoaded || channel.listed ? channel.group : msg('live.noListings')}
          </Line>}
        </View>
      )}
    </View>
  );
}

export function GuideChannelBadge({ look, number, identity }: { look: GuideLook; number: string; identity: GuideChannelIdentity }) {
  return <View pointerEvents="none" style={{
    position: 'absolute', right: 1, bottom: 1, maxWidth: identity.badgeWidth, paddingHorizontal: 3, height: identity.badgeHeight,
    borderRadius: Math.min(look.radiusControl, 3), backgroundColor: look.ink, alignItems: 'center', justifyContent: 'center',
  }}>
    <Line look={look} size={identity.numberSize} weight={650} tabular color={look.inkInverse}
      style={{ includeFontPadding: false }}>{number}</Line>
  </View>;
}
