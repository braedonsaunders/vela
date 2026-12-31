import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Image } from 'expo-image';
import { Platform, ScrollView, View, type DimensionValue, type PressableProps } from 'react-native';
import { focusElement } from '../../../escape';
import { GRID_DRAWN } from '../../../grid-focus';
import { isTvFocus } from '../../../tv-focus';
import { useHost } from '../../../host';
import { sheetScale } from '../../../tv-scale';
import { tvInterfaceMultiplier } from '../../../tv-pixel-scale';
import { APressable, Glyph, Heading, NO_RING, overlaid, useInteraction, Words } from '../../common/controls';
import { useFocusClaim } from '../../common/focus-claim';
import { useLook } from '../../common/look';
import { ProfileName } from '../profile-name';
import { profileGridColumns, profileInitials, tvProfileGrid, tvProfileNeighbor } from './plex-profile';

export function ProfileGrid<T extends ProfileTile>({ profiles, width, height, tv = false, busy, currentProfileId, initialId,
  title, footer, footerFocusId, simple = false, testID = 'plex-profile-grid', cardPrefix = 'plex-profile', onChoose }: {
  profiles: readonly T[];
  width: number;
  height: number;
  tv?: boolean;
  busy: boolean;
  currentProfileId?: string;
  initialId?: string;
  title?: string;
  footer?: ReactNode;
  footerFocusId?: string;
  simple?: boolean;
  testID?: string;
  cardPrefix?: string;
  onChoose(profile: T): void;
}) {
  const { viewport } = useHost();
  const scale = sheetScale(viewport.height, viewport.tvInterfaceSize);
  const tvLayout = tvProfileGrid(width, height, viewport.tvInterfaceSize);
  const columns = tv ? tvLayout.columns : profileGridColumns(width);
  const gap = tv ? tvLayout.gap : 10;
  const availableCardWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const cardWidth = tv ? tvLayout.cardWidth : simple ? Math.min(124, availableCardWidth) : `${Math.floor(100 / columns) - 3}%` as const;
  const avatarSize = tv ? tvLayout.avatarSize : simple ? Math.min(96, availableCardWidth - 10) : columns === 2 ? 82 : 76;
  const refs = useRef(new Map<number, ComponentRef<typeof APressable>>());
  const initial = Math.max(0, profiles.findIndex(profile => profile.id === initialId));
  const focused = useRef(initial);
  const initialProfile = profiles[initial]?.id;
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (initialId === footerFocusId && footerFocusId) focusElement(footerFocusId);
    else if (initialProfile) refs.current.get(initial)?.focus();
    else if (footerFocusId) focusElement(footerFocusId);
  }, [initial, initialId, initialProfile, footerFocusId]);
  function move(event: ProfileKeyEvent, index: number) {
    const { key } = event as unknown as KeyboardEvent;
    if (!key?.startsWith('Arrow')) return;
    event.preventDefault();
    const next = tvProfileNeighbor(index, columns, profiles.length, key);
    if (next !== undefined) refs.current.get(next)?.focus();
    else if (key === 'ArrowDown' && footerFocusId) focusElement(footerFocusId, true);
  }
  return <ScrollView testID={testID} style={tv || simple ? { flex: 1 } : { flexShrink: 1 }}
    removeClippedSubviews={false} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: (simple ? 56 : 12) * scale, gap: (tv || simple ? 24 : 10) * scale }}>
    {title ? <View style={{ alignItems: 'center' }}><Heading title={title} /></View> : null}
    <View nativeID={isTvFocus() ? GRID_DRAWN : undefined} style={{ gap }}>
      {profiles.map((profile, index) => index % columns === 0 ? <View key={profile.id} style={{ flexDirection: 'row', justifyContent: 'center', gap }}>
        {profiles.slice(index, index + columns).map((item, column) => {
          const position = index + column;
          return <ProfileCard key={item.id} profile={item} tv={tv} simple={simple} width={cardWidth} size={avatarSize}
            testID={`${cardPrefix}-${item.id}`} disabled={busy}
            preferred={position === initial && (!footerFocusId || initialId !== footerFocusId)} current={item.id === currentProfileId}
            onFocus={() => { focused.current = position; }} onPress={() => onChoose(item)}
            buttonRef={button => { if (button) refs.current.set(position, button); else refs.current.delete(position); }}
            onKeyDown={Platform.OS === 'web' ? event => move(event, position) : undefined} />;
        })}
      </View> : null)}
    </View>
    {footer ? <View style={{ alignItems: 'center', gap: 10 }} onKeyDown={event => {
      if ((event as unknown as KeyboardEvent).key !== 'ArrowUp' || !profiles.length) return;
      event.preventDefault();
      refs.current.get(focused.current)?.focus();
    }}>{footer}</View> : null}
  </ScrollView>;
}

type ProfileKeyEvent = Parameters<NonNullable<PressableProps['onKeyDown']>>[0];

export type ProfileTile = { id: string; name: string; protected: boolean; avatarUrl?: string; restricted?: boolean; caption?: string };

function ProfileCard({ profile, size, width, disabled, current, preferred, tv, simple, testID, buttonRef, onKeyDown, onFocus, onPress }: {
  profile: ProfileTile; simple: boolean; testID: string; onFocus(): void; size: number; width: DimensionValue; disabled: boolean; current: boolean; preferred: boolean; tv?: boolean;
  buttonRef?(button: ComponentRef<typeof APressable> | null): void; onKeyDown?(event: ProfileKeyEvent): void; onPress(): void;
}) {
  const look = useLook();
  const unit = tvInterfaceMultiplier(useHost().viewport.tvInterfaceSize);
  const { state, handlers } = useInteraction();
  const scale = tv ? size / (104 * unit) : 1;
  const claim = useFocusClaim(preferred);
  const [failed, setFailed] = useState<string>();
  const rows = overlaid({ padding: '7px 4px', 'border-radius': '16px', 'align-items': 'center', gap: '7px' }, state, {
    hover: { 'background-color': '$ui.controlHover' },
    focus: tv ? { 'background-color': '$ui.control' } : { 'background-color': '$ui.control', 'box-shadow': '0px 0px 0px 3px $ui.accent' },
  }, disabled);
  const markers = [
    ...(profile.restricted ? ['Restricted'] : []),
    ...(profile.protected && (tv || simple) ? ['PIN required'] : []),
    ...(current ? ['Current'] : []),
  ];
  return <APressable ref={buttonRef} accessibilityRole="button"
    accessibilityLabel={[profile.name, ...(profile.caption ? [profile.caption] : []), ...markers, ...(profile.protected && !tv && !simple ? ['PIN required'] : [])].join(', ')}
    accessibilityState={{ selected: current }} hasTVPreferredFocus={claim}
    disabled={disabled} onPress={onPress} testID={testID} {...handlers} onFocus={event => { handlers.onFocus(event); onFocus(); }}
    {...(onKeyDown ? { onKeyDown } : {})}
    style={[look.box(rows), { width }, tv && {
      paddingVertical: 12 * unit, gap: 8 * unit, borderWidth: 3 * unit, borderColor: state.focus ? look.ui.accent : 'transparent',
    }, NO_RING]}>
    <View style={{ width: size, height: size }}>
      <View style={[look.box({ overflow: 'hidden', 'background-color': '$ui.controlHover', border: '2px solid $ui.glassEdgeStrong',
        'align-items': 'center', 'justify-content': 'center' }), { width: size, height: size, borderRadius: simple ? Math.round(size * .16) : size / 2 }]}>
        {profile.avatarUrl && failed !== profile.avatarUrl ? <Image source={{ uri: profile.avatarUrl }} contentFit="cover" style={{ width: size, height: size }} onError={() => setFailed(profile.avatarUrl)} accessibilityElementsHidden />
          : <Words rows={{ 'font-size': `${Math.round(size * .33 / unit)}px`, 'font-weight': '700', color: '$ui.accent' }}>{profileInitials(profile.name)}</Words>}
      </View>
      {profile.protected && (!tv || simple) ? <View style={[look.box({ position: 'absolute', right: '-2px', bottom: '-2px', width: '26px', height: '26px', 'border-radius': '13px', 'background-color': '$ui.accent', border: '2px solid $ui.page', 'align-items': 'center', 'justify-content': 'center' })]}>
        <Glyph symbol="lock" size={14} color={look.ui.onAccent} />
      </View> : null}
    </View>
    <View style={{ alignItems: 'center', gap: 4, width: '100%' }}>
      <ProfileName name={profile.name} size={Math.round((tv ? 24 : 14) * scale)} />
      {profile.caption ? <Words rows={{ 'font-size': `${Math.round((tv ? 18 : 12) * scale)}px`, color: '$ui.inkSecondary' }}
        style={{ textAlign: 'center' }}>{profile.caption}</Words> : null}
      {!simple && markers.length > 0 ? <View style={!tv && look.box({ padding: '2px 7px', 'border-radius': '999px', 'background-color': '$ui.control' })}>
        <Words rows={{ 'font-size': `${Math.round((tv ? 18 : 10) * scale)}px`, 'font-weight': '650', color: '$ui.inkSecondary' }}
          style={{ textAlign: 'center' }}>{tv ? markers.join(' · ') : markers.join(' · ').toUpperCase()}</Words>
      </View> : null}
    </View>
  </APressable>;
}
