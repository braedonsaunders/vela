import { useEffect, useState } from 'react';
import { BackHandler, Platform, ScrollView, View } from 'react-native';
import type { PlexHomeProfile } from '../../../../protocol/types';
import { Alert, Label, Pill, Waiting } from '../common/controls';
import { Dialog } from '../common/dialog';
import { ProfilePicker } from './connect/profile-picker';
import { isTvFocus } from '../../tv-focus';

export function PlexProfileDialog({ profiles, currentProfileId, error, onChoose, onRestart, onRelink, onClose, provider = 'Plex Home' }: {
  provider?: string;
  profiles: PlexHomeProfile[];
  currentProfileId: string;
  error: string;
  onChoose(id: string, pin?: string): Promise<void>;
  onRestart(): Promise<void>;
  /** Plex refused the account this device switches with: only linking Plex again mends it. */
  onRelink?(): void;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (Platform.OS === 'web') {
      const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
      window.addEventListener('keydown', close);
      return () => window.removeEventListener('keydown', close);
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => sub.remove();
  }, [onClose]);
  const fullscreen = isTvFocus() && profiles.length > 0;
  if (fullscreen) return <Dialog label="Who's watching?" onClose={onClose} width={680} opaque fullscreen>
    <ProfilePicker tv profiles={profiles} currentProfileId={currentProfileId} busy={busy}
      textPin={provider === 'Silo'} error={error} onBack={onClose}
      onChoose={(id, pin) => void run(() => onChoose(id, pin))} />
  </Dialog>;
  return <Dialog label={`Switch ${provider} profile`} onClose={onClose} width={680}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1 }}><Label>{`SWITCH ${provider.toUpperCase()} PROFILE`}</Label></View>
      <Pill label="Close" disabled={busy} onPress={onClose} testID="plex-profile-close" />
    </View>
    {profiles.length ? <ProfilePicker profiles={profiles} currentProfileId={currentProfileId} busy={busy} textPin={provider === 'Silo'}
      onChoose={(id, pin) => void run(() => onChoose(id, pin))} /> : null}
    {error ? <Alert>{error}</Alert> : null}
    {!profiles.length && !error ? <Waiting>{`Loading ${provider} profiles…`}</Waiting> : null}
    {!profiles.length && error ? <ScrollView contentContainerStyle={{ gap: 12 }}>{onRelink
      ? <Pill primary label="Link Plex again" disabled={busy} onPress={onRelink} testID="plex-profile-relink" />
      : <Pill primary label="Start again" disabled={busy} busy={busy} onPress={() => void run(onRestart)} testID="plex-profile-restart" />}</ScrollView> : null}
  </Dialog>;
}
