import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Image } from 'expo-image';
import { Platform, ScrollView, View, useWindowDimensions, type DimensionValue, type PressableProps } from 'react-native';
import { GRID_DRAWN } from '../../../grid-focus';
import { Alert, APressable, Field, Glyph, Heading, Label, NO_RING, overlaid, Pill, Waiting, useInteraction, Words } from '../../common/controls';
import { useFocusClaim } from '../../common/focus-claim';
import { useLook } from '../../common/look';
import { useAuthLayout } from '../layout-context';
import { ProfileName } from '../profile-name';
import { tvControlScale } from '../../../tv-scale';
import { profilePinInput, profileGridColumns, profileInitials, tvProfileGrid, tvProfileNeighbor } from './plex-profile';

interface ProfilePickerProps {
  profiles: Profile[];
  busy: boolean;
  currentProfileId?: string;
  tv?: boolean;
  labelled?: boolean;
  textPin?: boolean;
  error?: string;
  backRef?: RefObject<(() => void) | null>;
  onBack?(): void;
  onChoose(id: string, pin?: string): Promise<unknown>;
}

export function ProfilePicker({ profiles, busy, currentProfileId = '', tv = false, labelled = true, textPin = false, error, backRef, onBack, onChoose }: ProfilePickerProps) {
  const { width, height } = useWindowDimensions();
  const scale = tvControlScale(height);
  const [stageWidth, setStageWidth] = useState(0);
  const [protectedId, setProtectedId] = useState('');
  const [returnId, setReturnId] = useState('');
  const [pin, setPin] = useState('');
  const digits = useRef('');
  const submitting = useRef(false);
  const chosen = profiles.find(profile => profile.id === protectedId);
  const leavePin = () => {
    if (submitting.current || busy) return;
    digits.current = '';
    setProtectedId('');
    setPin('');
  };
  useLayoutEffect(() => {
    if (!backRef || !chosen) return;
    backRef.current = leavePin;
    return () => { backRef.current = null; };
  }, [backRef, chosen, busy]);
  const pinReady = !busy && pin.length > 0;
  const submit = useCallback(async (value: string) => {
    if (!protectedId || busy || submitting.current) return;
    submitting.current = true;
    try {
      await onChoose(protectedId, value);
    } finally {
      if (!textPin) {
        digits.current = '';
        setPin('');
      }
      submitting.current = false;
    }
  }, [protectedId, busy, onChoose, textPin]);
  const enterDigit = useCallback((key: string) => {
    const next = profilePinInput(digits.current, key, busy || submitting.current);
    digits.current = next.pin;
    setPin(next.pin);
    if (next.submit) void submit(next.pin);
  }, [busy, submit]);
  // Update keyboard input in the same commit as the keypad's enabled state.
  // A passive listener can still close over busy after the rejected PIN clears.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !protectedId || textPin) return;
    const key = (event: KeyboardEvent) => {
      if (/^\d$/.test(event.key)) {
        event.preventDefault();
        if (!event.repeat) enterDigit(event.key);
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
        enterDigit('delete');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [protectedId, textPin, enterDigit]);
  const choose = (profile: Profile) => {
    if (busy) return;
    if (profile.protected) {
      setReturnId(profile.id);
      setProtectedId(profile.id);
    } else void onChoose(profile.id);
  };
  const keypad = chosen && textPin ? <View style={{ gap: 12 }}>
    <Field label={`PIN for ${chosen.name}`} kind="password" value={pin} onChangeText={setPin} onSubmit={() => { if (pinReady) void submit(pin); }} preferred />
    <Pill label="Unlock profile" primary disabled={!pinReady} onPress={() => void submit(pin)} />
    <Pill label="Back" disabled={busy} onPress={leavePin} />
  </View> : chosen ? <PinPad profile={chosen} pin={pin} busy={busy} tv={tv}
    onDigit={enterDigit}
    onDelete={() => enterDigit('delete')} onBack={leavePin} /> : null;
  if (tv) return <View onLayout={event => setStageWidth(event.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, paddingHorizontal: 32, paddingTop: 20, paddingBottom: 16, gap: 12 }}>
    <Pill label="Back" align="flex-start" height={Math.round(52 * scale)} labelSize={Math.round(18 * scale)} onPress={chosen ? leavePin : onBack ?? (() => {})} testID="auth-back" />
    {chosen ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 8 }}>
      <View style={{ width: '100%', maxWidth: 420, alignSelf: 'center', gap: 12 }}>
        {keypad}
        {error ? <Alert>{error}</Alert> : null}
      </View>
    </ScrollView> : <>
      <TVProfileGrid profiles={profiles} width={stageWidth || width} height={height} busy={busy} currentProfileId={currentProfileId} initialId={returnId || currentProfileId} onChoose={choose} />
      {error ? <Alert>{error}</Alert> : null}
    </>}
  </View>;
  if (keypad) return keypad;
  const columns = profileGridColumns(width);
  return <View style={{ gap: 12, flexShrink: 1, minHeight: 0 }}>
    {labelled ? <Label>WHO’S WATCHING?</Label> : null}
    <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }} keyboardShouldPersistTaps="handled">
      {profiles.map(profile => <ProfileCard key={profile.id} profile={profile} size={columns === 2 ? 82 : 76} width={`${Math.floor(100 / columns) - 2}%`}
        disabled={busy} current={profile.id === currentProfileId} preferred={profile.id === currentProfileId} onPress={() => choose(profile)} />)}
    </ScrollView>
  </View>;
}

function TVProfileGrid({ profiles, width, height, busy, currentProfileId, initialId, onChoose }: {
  profiles: Profile[]; width: number; height: number; busy: boolean; currentProfileId: string; initialId: string; onChoose(profile: Profile): void;
}) {
  const { columns, cardWidth, avatarSize, gap } = tvProfileGrid(width, height);
  const refs = useRef(new Map<number, ComponentRef<typeof APressable>>());
  const initial = Math.max(0, profiles.findIndex(profile => profile.id === initialId));
  useEffect(() => {
    if (Platform.OS === 'web') refs.current.get(initial)?.focus();
  }, [initial]);
  const move = (event: ProfileKeyEvent, index: number) => {
    const { key } = event as unknown as KeyboardEvent;
    if (!key?.startsWith('Arrow')) return;
    event.preventDefault();
    const next = tvProfileNeighbor(index, columns, profiles.length, key);
    if (next !== undefined) refs.current.get(next)?.focus();
  };
  return <ScrollView testID="plex-profile-grid" style={{ flex: 1 }} removeClippedSubviews={false}
    contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 12, gap: 24 }}>
    <View style={{ alignItems: 'center' }}><Heading title="Who’s watching?" /></View>
    <View nativeID={Platform.isTV ? GRID_DRAWN : undefined}
      style={{ alignSelf: 'center', width: Math.min(columns, profiles.length) * (cardWidth + gap) - (profiles.length ? gap : 0), gap }}>
      {profiles.map((profile, index) => index % columns === 0 ? <View key={profile.id} style={{ flexDirection: 'row', justifyContent: 'center', gap }}>
        {profiles.slice(index, index + columns).map((item, column) => {
          const position = index + column;
          return <ProfileCard key={item.id} profile={item} tv width={cardWidth} size={avatarSize} disabled={busy}
            preferred={position === initial} current={item.id === currentProfileId} onPress={() => onChoose(item)}
            buttonRef={button => { if (button) refs.current.set(position, button); else refs.current.delete(position); }}
            onKeyDown={Platform.OS === 'web' ? event => move(event, position) : undefined} />;
        })}
      </View> : null)}
    </View>
  </ScrollView>;
}

type ProfileKeyEvent = Parameters<NonNullable<PressableProps['onKeyDown']>>[0];

type Profile = { id: string; name: string; protected: boolean; avatarUrl?: string; restricted?: boolean };

function ProfileCard({ profile, size, width, disabled, current, preferred, tv, buttonRef, onKeyDown, onPress }: {
  profile: Profile; size: number; width: DimensionValue; disabled: boolean; current: boolean; preferred: boolean; tv?: boolean;
  buttonRef?(button: ComponentRef<typeof APressable> | null): void; onKeyDown?(event: ProfileKeyEvent): void; onPress(): void;
}) {
  const look = useLook();
  const { state, handlers } = useInteraction();
  const { height } = useWindowDimensions();
  const scale = tv ? tvControlScale(height) : 1;
  const claim = useFocusClaim(preferred);
  const [failed, setFailed] = useState(false);
  const rows = overlaid({ padding: '7px 4px', 'border-radius': '16px', 'align-items': 'center', gap: '7px' }, state, {
    hover: { 'background-color': '$ui.controlHover' },
    focus: tv ? { 'background-color': '$ui.control' } : { 'background-color': '$ui.control', 'box-shadow': '0px 0px 0px 3px $ui.accent' },
  }, disabled);
  const markers = [
    ...(profile.restricted ? ['Restricted'] : []),
    ...(profile.protected && tv ? ['PIN required'] : []),
    ...(current ? ['Current'] : []),
  ];
  return <APressable ref={buttonRef} accessibilityRole="button"
    accessibilityLabel={[profile.name, ...markers, ...(profile.protected && !tv ? ['PIN required'] : [])].join(', ')}
    accessibilityState={{ selected: current }} hasTVPreferredFocus={claim}
    disabled={disabled} onPress={onPress} testID={`plex-profile-${profile.id}`} {...handlers}
    {...(onKeyDown ? { onKeyDown } : {})}
    style={[look.box(rows), { width }, tv && {
      paddingVertical: 12, gap: 8, borderWidth: 3, borderColor: state.focus ? look.ui.accent : 'transparent',
    }, NO_RING]}>
    <View style={{ width: size, height: size }}>
      <View style={[look.box({ overflow: 'hidden', 'background-color': '$ui.controlHover', border: '2px solid $ui.glassEdgeStrong',
        'align-items': 'center', 'justify-content': 'center' }), { width: size, height: size, borderRadius: size / 2 }]}>
        {profile.avatarUrl && !failed ? <Image source={{ uri: profile.avatarUrl }} contentFit="cover" style={{ width: size, height: size }} onError={() => setFailed(true)} accessibilityElementsHidden />
          : <Words rows={{ 'font-size': `${Math.round(size * .33)}px`, 'font-weight': '700', color: '$ui.accent' }}>{profileInitials(profile.name)}</Words>}
      </View>
      {profile.protected && !tv ? <View style={[look.box({ position: 'absolute', right: '-2px', bottom: '-2px', width: '26px', height: '26px', 'border-radius': '13px', 'background-color': '$ui.accent', border: '2px solid $ui.page', 'align-items': 'center', 'justify-content': 'center' })]}>
        <Glyph symbol="lock" size={14} color={look.ui.onAccent} />
      </View> : null}
    </View>
    <View style={{ alignItems: 'center', gap: 4, width: '100%' }}>
      <ProfileName name={profile.name} size={Math.round((tv ? 20 : 14) * scale)} />
      {markers.length > 0 ? <View style={!tv && look.box({ padding: '2px 7px', 'border-radius': '999px', 'background-color': '$ui.control' })}>
        <Words rows={{ 'font-size': `${Math.round((tv ? 14 : 10) * scale)}px`, 'font-weight': '650', color: '$ui.inkSecondary' }}
          style={{ textAlign: 'center' }}>{tv ? markers.join(' · ') : markers.join(' · ').toUpperCase()}</Words>
      </View> : null}
    </View>
  </APressable>;
}

const PIN_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['', '0', '⌫'],
];
const PIN_KEY_SIZE = { width: '78px', height: '48px' };

function PinPad({ profile, pin, busy, tv, onDigit, onDelete, onBack }: { profile: Profile; pin: string; busy: boolean; tv: boolean; onDigit(value: string): void; onDelete(): void; onBack(): void }) {
  const look = useLook();
  const { height } = useWindowDimensions();
  const landscape = !!useAuthLayout()?.landscape;
  const tvGap = Math.round(Math.min(48, height * 32 / 720));
  const keyHeight = landscape ? '44px' : PIN_KEY_SIZE.height;
  const keyGap = landscape ? 6 : 8;
  return <View style={{ gap: landscape ? 8 : 12, alignItems: 'stretch' }}>
    <View style={{ alignItems: 'center', gap: tv ? tvGap : landscape ? 6 : 12 }}>
      <View style={{ alignItems: 'center', gap: tv ? tvGap : 8 }}>
        {tv ? <Heading title={`Enter ${profile.name}’s PIN`} /> : <Label>{`ENTER ${profile.name.toUpperCase()}’S PLEX HOME PIN`}</Label>}
        <View style={{ flexDirection: 'row', gap: 12 }} accessibilityLabel={`${pin.length} of 4 PIN digits entered`} accessibilityLiveRegion="polite">
          {[0, 1, 2, 3].map(index => <View key={index} style={look.box({ width: '16px', height: '16px', 'border-radius': '8px', border: '2px solid $ui.accent', 'background-color': index < pin.length ? '$ui.accent' : '#00000000' })} />)}
        </View>
      </View>
      <View style={{ gap: keyGap }}>
        {PIN_ROWS.map(row => <View key={row[1]} style={{ flexDirection: 'row', gap: keyGap }}>
          {row.map(key => {
            if (!key) return <View key="empty" style={look.box({ ...PIN_KEY_SIZE, height: keyHeight })} />;
            const deleting = key === '⌫';
            return <PinKey key={key} label={key} height={keyHeight} preferred={tv && key === '1'}
              accessibilityLabel={deleting ? 'Delete PIN digit' : undefined}
              disabled={!tv && (busy || (deleting ? !pin : pin.length >= 4))}
              onPress={() => { if (!busy) deleting ? onDelete() : onDigit(key); }} />;
          })}
        </View>)}
      </View>
    </View>
    <View style={{ flexDirection: landscape ? 'row' : 'column', justifyContent: 'center', gap: 8 }}>
      {busy ? <Waiting>Unlocking profile…</Waiting> : null}
      {!tv ? <Pill label="Choose another profile" height={landscape ? 44 : undefined} disabled={busy} onPress={onBack} testID="plex-profile-back" /> : null}
    </View>
  </View>;
}

function PinKey({ label, height, accessibilityLabel, disabled, preferred, onPress }: {
  label: string; height: string; accessibilityLabel?: string; disabled: boolean; preferred?: boolean; onPress(): void;
}) {
  const look = useLook();
  const { state, handlers } = useInteraction();
  const rows = overlaid({ ...PIN_KEY_SIZE, height, 'border-radius': '14px', 'align-items': 'center', 'justify-content': 'center', 'background-color': '$ui.control', border: '1px solid $ui.glassEdge' }, state, {
    hover: { 'background-color': '$ui.controlHover' }, focus: { border: '2px solid $ui.accent', 'background-color': '$ui.controlHover' },
  }, disabled);
  const claim = useFocusClaim(preferred);
  const button = useRef<ComponentRef<typeof APressable>>(null);
  useEffect(() => {
    if (Platform.OS === 'web' && preferred) button.current?.focus();
  }, [preferred]);
  return <APressable ref={button} hasTVPreferredFocus={claim} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} disabled={disabled} onPress={onPress}
    testID={`plex-pin-${label}`} style={[look.box(rows), state.pressed && { transform: [{ scale: .96 }] }, NO_RING]} {...handlers}>
    <Words rows={{ 'font-size': '20px', 'font-weight': '650' }}>{label}</Words>
  </APressable>;
}
