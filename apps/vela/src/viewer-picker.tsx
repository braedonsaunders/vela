import { useEffect, useState } from 'react';
import { Image, ScrollView, View, useWindowDimensions } from 'react-native';
import type { SavedProfile, Vela, ViewerSelection } from '@vela/core';
import { Alert, Field, Label, Pill, Words } from '@vela/skin/src/widgets/common/controls';
import { Dialog } from '@vela/skin/src/widgets/common/dialog';
import { useLook } from '@vela/skin/src/widgets/common/look';
import { ProfileName } from '@vela/skin/src/widgets/auth/profile-name';
import { tvControlScale } from '@vela/skin/src/tv-scale';
import { isTvFocus } from '@vela/skin/src/tv-focus';
import { DismissScope } from '@vela/skin/src/escape';
import { VIEWER_AWAY_HOURS, type ViewerPromptSettings } from './viewer-prompt-settings';

type Server = ReturnType<Vela['auth']['savedViewers']>[number];
type Choice = { serverId: string; selection: ViewerSelection; profile: SavedProfile };

export function ViewerPicker({ store, activeServer, avatar, canBrowse, addingViewer, prompted, settings, onSettings, onClose, onBrowse, onAdd, onAddServer }: {
  store: Vela;
  activeServer: string;
  avatar?: string;
  canBrowse: boolean;
  addingViewer: boolean;
  prompted: boolean;
  settings: ViewerPromptSettings;
  onSettings(settings: ViewerPromptSettings): void;
  onClose(): void;
  onBrowse(): void;
  onAdd(serverId: string): Promise<void>;
  onAddServer(): void;
}) {
  const [servers, setServers] = useState<Server[]>([]);
  const [opened, setOpened] = useState<{ serverId: string; accountId: string }>();
  const [challenge, setChallenge] = useState<Choice>();
  const [removing, setRemoving] = useState<Choice>();
  const [editingSettings, setEditingSettings] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const look = useLook();
  const { height } = useWindowDimensions();
  const labelSize = Math.round(isTvFocus() ? 18 * tvControlScale(height) : 15);
  const canDismissOnActive = !prompted && !addingViewer;

  useEffect(() => {
    try { setServers(store.auth.savedViewers()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load accounts.'); }
  }, [store]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change viewer.'); }
    finally { setBusy(false); }
  }

  function activate(choice: Choice, enteredPin?: string) {
    void run(async () => {
      setPin('');
      const result = await store.auth.activateSavedViewer(choice.serverId, choice.selection, enteredPin);
      if (result === 'pin') setChallenge(choice);
      else onClose();
    });
  }

  function back() {
    if (busy) return;
    setError('');
    if (challenge) { setChallenge(undefined); setPin(''); }
    else if (removing) setRemoving(undefined);
    else if (editingSettings) setEditingSettings(false);
    else if (opened) setOpened(undefined);
    else if (!prompted) onClose();
  }

  const server = servers.find(row => row.id === opened?.serverId);
  const account = server?.accounts.find(row => row.id === opened?.accountId);
  const icon = (name: string, url?: string) => (
    <View style={look.box({ width: '34px', height: '34px', 'border-radius': '17px', overflow: 'hidden', 'background-color': '$ui.controlHover', 'align-items': 'center', 'justify-content': 'center' })}>
      {url ? <Image source={{ uri: url }} style={{ width: 34, height: 34 }} /> : <Words rows={{ color: '$ui.ink' }}>{name.trim()[0]?.toUpperCase() ?? '?'}</Words>}
    </View>
  );
  return <DismissScope open dismiss={back}>
    <Dialog label="Who's watching?" width={640} onClose={back} opaque={prompted}>
    <Label>Who's watching?</Label>
    {challenge ? <>
      <Field label={`PIN for ${challenge.profile.name}`} value={pin} onChangeText={setPin} kind="password" secure
        preferred onSubmit={() => activate(challenge, pin)} />
      <Pill label="Unlock profile" primary disabled={!pin || busy} onPress={() => activate(challenge, pin)} testID="viewer-unlock" />
    </> : removing ? <>
      <Label>{`Remove ${removing.profile.name} from this device?`}</Label>
      <Pill label="Remove from this device" disabled={busy} onPress={() => void run(async () => {
        await store.auth.removeSavedViewer(removing.serverId, removing.selection);
        setServers(store.auth.savedViewers());
        setRemoving(undefined);
        setOpened(undefined);
      })} testID="viewer-remove-confirm" />
    </> : editingSettings ? <ScrollView contentContainerStyle={{ gap: 10 }}>
      <Pill label={`Ask who's watching when Vela opens · ${settings.onOpen ? 'On' : 'Off'}`}
        onPress={() => void run(async () => onSettings({ ...settings, onOpen: !settings.onOpen }))} testID="viewer-ask-on-open" />
      <Label>Ask after time away</Label>
      {VIEWER_AWAY_HOURS.map(hours => <Pill key={hours}
        label={`${hours ? `After ${hours} ${hours === 1 ? 'hour' : 'hours'} away` : 'Off'}${hours === settings.awayHours ? ' ✓' : ''}`}
        onPress={() => void run(async () => onSettings({ ...settings, awayHours: hours }))} testID={`viewer-away-${hours}`} />)}
    </ScrollView> : <ScrollView contentContainerStyle={{ gap: 10 }}>
      {server && account ? <>
        <Label>{account.name}</Label>
        {account.profiles.map(profile => {
          const choice = { serverId: server.id, selection: { accountId: account.id, profileId: profile.id }, profile };
          const active = activeServer === server.id && server.active?.accountId === account.id && server.active.profileId === profile.id;
          return <View key={profile.id} style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Pill label={`${profile.name}${active ? ' ✓' : ''}`} labelContent={<ProfileName name={`${profile.name}${active ? ' ✓' : ''}`} size={labelSize} centered={false} />}
                preferFocus={active} disabled={busy} onPress={() => active && canDismissOnActive ? onClose() : activate(choice)}>
                {icon(profile.name, profile.avatar ?? (active ? avatar : undefined))}
              </Pill>
            </View>
            <Pill label={`Remove ${profile.name}`} disabled={busy} onPress={() => setRemoving(choice)} />
          </View>;
        })}
        {canBrowse && activeServer === server.id && server.active?.accountId === account.id &&
          <Pill label="More profiles" disabled={busy} onPress={onBrowse} testID="viewer-more-profiles" />}
      </> : <>
        {servers.map(row => <View key={row.id} style={{ gap: 8 }}>
          <Label>{row.name}</Label>
          {row.accounts.map(item => {
            const active = activeServer === row.id && row.active?.accountId === item.id;
            const profile = item.profiles[0];
            const drillIn = item.profiles.length !== 1 || (active && canBrowse);
            return <View key={item.id} style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Pill label={accountLabel(item.name, item.profiles.length, active)}
                  labelContent={<ProfileName name={accountLabel(item.name, item.profiles.length, active)} size={labelSize} centered={false} />}
                  preferFocus={active} disabled={busy}
                  onPress={() => drillIn ? setOpened({ serverId: row.id, accountId: item.id }) : active && canDismissOnActive ? onClose() :
                    activate({ serverId: row.id, selection: { accountId: item.id, profileId: profile.id }, profile })}>
                  {icon(item.name, item.avatar ?? (active ? avatar : profile?.avatar))}
                </Pill>
              </View>
              {!drillIn && <Pill label={`Remove ${item.name}`} disabled={busy}
                onPress={() => setRemoving({ serverId: row.id, selection: { accountId: item.id, profileId: profile.id }, profile })} />}
            </View>;
          })}
          <Pill label="Add account" disabled={busy} onPress={() => void run(() => onAdd(row.id))} testID={`viewer-add-${row.id}`} />
        </View>)}
        <Pill label="Add server" disabled={busy} onPress={onAddServer} testID="viewer-add-server" />
        <Pill label="Who's watching settings" disabled={busy} onPress={() => setEditingSettings(true)} testID="viewer-settings" />
      </>}
    </ScrollView>}
    {error ? <Alert>{error}</Alert> : null}
    {(!prompted || challenge || opened || removing || editingSettings) &&
      <Pill label={challenge || opened || removing || editingSettings ? 'Back' : 'Close'} onPress={back} disabled={busy} testID="viewer-picker-close" />}
    </Dialog>
  </DismissScope>;
}

function accountLabel(name: string, count: number, active: boolean): string {
  return `${name} · ${count} ${count === 1 ? 'profile' : 'profiles'}${active ? ' ✓' : ''}`;
}
