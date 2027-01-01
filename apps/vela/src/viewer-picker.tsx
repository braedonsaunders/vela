import { useEffect, useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { ViewerSignInNeeded, type Vela } from '@vela/core';
import { Alert, Field, Label, Pill } from '@vela/skin/src/widgets/common/controls';
import { Dialog } from '@vela/skin/src/widgets/common/dialog';
import { ProfileGrid } from '@vela/skin/src/widgets/auth/connect/profile-grid';
import { useHost } from '@vela/skin/src/host';
import { sheetScale } from '@vela/skin/src/tv-scale';
import { isTvFormFactor } from '@vela/skin/src/tv-focus';
import { DismissScope, focusElement } from '@vela/skin/src/escape';
import { VIEWER_AWAY_HOURS, viewerAwayLabel, viewerOnOpenLabel, type ViewerPromptSettings } from './viewer-prompt-settings';
import { viewerChoices, type SavedViewerChoice, type ViewerChoice, type ViewerServer } from './viewer-choices';

const manageId = 'viewer-manage';

export function ViewerPicker({ store, activeServer, revision, avatar, origin, canBrowse, addingViewer, prompted, settings, onSettings, onClose, onBrowse, onAdd, onAddServer }: {
  store: Vela;
  activeServer: string;
  revision: number;
  avatar?: string;
  origin?: string;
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
  const [servers, setServers] = useState<ViewerServer[]>([]);
  const [managing, setManaging] = useState(false);
  const [returnId, setReturnId] = useState<string>();
  const [challenge, setChallenge] = useState<ViewerChoice>();
  const [removing, setRemoving] = useState<SavedViewerChoice>();
  const [editingSettings, setEditingSettings] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [groups, setGroups] = useState<{ revision: number; choices: Awaited<ReturnType<Vela['auth']['groupProfiles']>> }>();
  const groupChoices = groups?.revision === revision ? groups.choices : undefined;
  const { width, height } = useWindowDimensions();
  const tv = isTvFormFactor();
  const { viewport } = useHost();
  const scale = sheetScale(viewport.height, viewport.tvInterfaceSize);
  const sectionGap = 10 * scale;
  const choices = viewerChoices(servers, activeServer, groupChoices, avatar, origin);
  const currentId = choices.find(choice => choice.current)?.id;
  const canDismissOnActive = !prompted && !addingViewer;

  useEffect(() => {
    try { setServers(store.auth.savedViewers()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load accounts.'); }
    let live = true;
    void store.auth.groupProfiles().then(choices => {
      if (live) setGroups({ revision, choices });
    }, e => {
      // Signing out while they load is no fault to report: the saved viewers are here to choose from.
      if (live && store.getState().auth.phase === 'signed-in') setError(e instanceof Error ? e.message : 'Could not load profiles.');
    });
    return () => { live = false; };
  }, [store, revision]);

  const manageFocus = servers.length ? `viewer-add-${servers[0]!.id}` : 'viewer-add-server';
  const controlFocus = challenge ? undefined : removing ? 'viewer-picker-close' : editingSettings ? 'viewer-ask-on-open' :
    managing ? manageFocus : undefined;
  useEffect(() => {
    if (controlFocus) focusElement(controlFocus, true);
  }, [controlFocus]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change viewer.'); }
    finally { setBusy(false); }
  }

  function activate(choice: ViewerChoice, enteredPin?: string) {
    void run(async () => {
      setPin('');
      const result = 'selection' in choice
        ? await store.auth.activateSavedViewer(choice.serverId, choice.selection, enteredPin).catch((e: unknown) => {
          if (e instanceof ViewerSignInNeeded) return 'sign-in' as const;
          throw e;
        })
        : await store.auth.activateGroupProfile(choice.profile, enteredPin);
      if (result === 'sign-in') {
        if ('selection' in choice) await onAdd(choice.serverId);
        return;
      }
      if (result === 'pin') { setReturnId(choice.id); setChallenge(choice); }
      else onClose();
    });
  }

  function back() {
    if (busy) return;
    setError('');
    if (challenge) { setChallenge(undefined); setPin(''); }
    else if (removing) setRemoving(undefined);
    else if (editingSettings) setEditingSettings(false);
    else if (managing) { setReturnId(manageId); setManaging(false); }
    else if (!prompted) onClose();
  }

  const grid = !challenge && !managing;
  // The scroll clips what leaves it, so the focus ring needs room inside.
  const ringRoom = 8 * scale;
  const buttonSize = { height: 44, labelSize: 16 };
  return <DismissScope open dismiss={back}>
    <Dialog label="Who's watching?" width={640} onClose={back} opaque={prompted || grid} fullscreen={grid}>
      {!grid && <Label>{managing && !challenge ? 'Manage profiles' : "Who's watching?"}</Label>}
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
        })} testID="viewer-remove-confirm" />
      </> : editingSettings ? <ScrollView style={{ marginHorizontal: -ringRoom }} contentContainerStyle={{ gap: sectionGap, paddingHorizontal: ringRoom, paddingBottom: ringRoom }}>
        <Pill label={`${viewerOnOpenLabel} · ${settings.onOpen ? 'On' : 'Off'}`}
          onPress={() => void run(async () => onSettings({ ...settings, onOpen: !settings.onOpen }))} testID="viewer-ask-on-open" preferFocus />
        <Label>Ask after time away</Label>
        {VIEWER_AWAY_HOURS.map(hours => <Pill key={hours}
          label={`${viewerAwayLabel(hours)}${hours === settings.awayHours ? ' ✓' : ''}`}
          onPress={() => void run(async () => onSettings({ ...settings, awayHours: hours }))} testID={`viewer-away-${hours}`} />)}
      </ScrollView> : managing ? <ScrollView style={{ marginHorizontal: -ringRoom }} contentContainerStyle={{ gap: sectionGap, paddingHorizontal: ringRoom, paddingBottom: ringRoom }}>
        {servers.map(server => <View key={server.id} style={{ gap: sectionGap }}>
          <Label>{server.name}</Label>
          <Pill label="Add account" disabled={busy} onPress={() => void run(() => onAdd(server.id))}
            testID={`viewer-add-${server.id}`} preferFocus={manageFocus === `viewer-add-${server.id}`} />
          {server.accounts.flatMap(account => account.profiles.map(profile =>
            <Pill key={JSON.stringify([account.id, profile.id])} label={`Remove ${profile.name}`} disabled={busy}
              onPress={() => setRemoving({ serverId: server.id, selection: { accountId: account.id, profileId: profile.id }, profile })} />
          ))}
          {canBrowse && server.id === activeServer &&
            <Pill label="More profiles" disabled={busy} onPress={onBrowse} testID="viewer-more-profiles" />}
        </View>)}
        <Pill label="Add server" disabled={busy} onPress={onAddServer} testID="viewer-add-server" preferFocus={manageFocus === 'viewer-add-server'} />
        <Pill label="Who's watching settings" disabled={busy} onPress={() => setEditingSettings(true)} testID="viewer-settings" />
      </ScrollView> : <>
        <ProfileGrid profiles={choices} width={width - 32 * scale} height={height} tv={tv} simple busy={busy}
          title="Who's watching?" testID="viewer-profile-grid" cardPrefix="viewer-profile"
          currentProfileId={currentId} initialId={returnId ?? currentId} footerFocusId={manageId}
          onChoose={choice => {
            if (choice.current && canDismissOnActive) onClose();
            else activate(choice);
          }}
          footer={<Pill label="Manage profiles" testID={manageId} disabled={busy} align="center"
            preferFocus={returnId === manageId || !choices.length} onPress={() => setManaging(true)} {...buttonSize} />} />
        {!prompted && <View style={{ position: 'absolute', top: 0, right: 0 }}>
          <Pill label="Close" align="center" onPress={back} disabled={busy} testID="viewer-picker-close" {...buttonSize} />
        </View>}
      </>}
      {error ? <Alert>{error}</Alert> : null}
      {!grid && <Pill label="Back" onPress={back} disabled={busy} testID="viewer-picker-close" preferFocus={!!removing} />}
    </Dialog>
  </DismissScope>;
}
