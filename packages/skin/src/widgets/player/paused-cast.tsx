import { useState } from 'react';
import { Image, ScrollView, Text, View } from 'react-native';
import { msg, type Person } from '@vela/core';
import { FocusPressable } from '../../focus';
import { initials } from '../../screen/pipes';
import type { PlayerLook } from './look';
import {
  PAUSED_CAST_CREDIT_MAX_WIDTH,
  PAUSED_CAST_CREDIT_MIN_WIDTH,
  PAUSED_CAST_CREDIT_WIDTH,
  pausedCastStripLayout,
} from './paused-cast-model';

interface Props {
  look: PlayerLook;
  people: readonly Person[];
  openPerson?(person: Person): void;
  bottom: number;
  height: number;
  availableWidth: number;
}

export function PausedCast({ look, people, openPerson, bottom, height, availableWidth }: Props) {
  const size = look.small ? 'small' : 'regular';
  const gap = look.size(4);
  const padding = look.size(3);
  const layout = pausedCastStripLayout(
    people.length,
    availableWidth,
    look.size(PAUSED_CAST_CREDIT_WIDTH[size]),
    look.size(PAUSED_CAST_CREDIT_MIN_WIDTH[size]),
    look.size(PAUSED_CAST_CREDIT_MAX_WIDTH[size]),
    gap,
    padding,
  );
  if (layout.stripWidth <= 0) return null;
  return (
    <View testID="player-paused-cast" pointerEvents="box-none"
      style={{ position: 'absolute', left: look.gutter, bottom, height, width: layout.stripWidth, maxWidth: availableWidth }}>
      <ScrollView horizontal scrollEnabled={layout.scrollable} removeClippedSubviews={false}
        accessibilityLabel={msg('player.pausedCast')}
        style={{
          width: layout.stripWidth, maxWidth: availableWidth, height, flexGrow: 0,
          borderRadius: look.radiusControl, backgroundColor: look.scrim,
        }}
        contentContainerStyle={{ gap, padding, alignItems: 'stretch', flexGrow: 0 }}>
        {people.map((person, i) => (
          <CastCredit key={`${person.id || person.name}-${i}`} look={look} person={person}
            width={layout.creditWidth} minWidth={layout.minCreditWidth} maxWidth={layout.maxCreditWidth}
            open={person.canOpen && openPerson ? () => openPerson(person) : undefined} />
        ))}
      </ScrollView>
    </View>
  );
}

function CastCredit({ look, person, width, minWidth, maxWidth, open }: {
  look: PlayerLook;
  person: Person;
  width: number;
  minWidth: number;
  maxWidth: number;
  open?: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [failedPhoto, setFailedPhoto] = useState('');
  const photo = look.size(look.short ? 32 : 40);
  return (
    <FocusPressable accessibilityRole={open ? 'button' : 'text'} accessibilityLabel={[person.name, person.role].filter(Boolean).join(', ')}
      focusable={look.tv || !!open} onPress={open} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onHoverIn={open ? () => setHovered(true) : undefined} onHoverOut={open ? () => setHovered(false) : undefined}
      style={{
        width, minWidth, maxWidth, flexGrow: 0, flexShrink: 0, flexDirection: 'row', alignItems: 'center',
        gap: look.size(8), paddingLeft: look.size(6), paddingRight: look.size(12), borderRadius: look.radiusControl,
        backgroundColor: focused ? look.ink : hovered && open ? look.controlHover : 'transparent',
      }}>
      <View style={{ width: photo, height: photo, borderRadius: photo / 2, overflow: 'hidden', flexShrink: 0,
        alignItems: 'center', justifyContent: 'center', backgroundColor: look.glass }}>
        {person.portrait && person.portrait !== failedPhoto
          ? <Image testID="player-cast-photo" source={{ uri: person.portrait }} style={{ width: photo, height: photo }}
              onError={() => setFailedPhoto(person.portrait)} />
          : <Text testID="player-cast-initials" style={look.text(13, 650, focused ? look.inkInverse : look.ink)}>{initials(person.name)}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={look.text(14, 650, focused ? look.inkInverse : look.ink)}>{person.name}</Text>
        {person.role ? <Text numberOfLines={1} style={look.text(12, 450, focused ? look.inkInverse : look.inkSecondary)}>{person.role}</Text> : null}
      </View>
    </FocusPressable>
  );
}
