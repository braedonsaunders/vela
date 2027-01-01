// Settings (/settings), from the profile menu. The screen is the skin's, the same on every device;
// this route gives it the safe area, the page's colour and Back to wherever it was opened from.
import { diagnosticOffer } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { HostContext, useHost } from '@vela/skin/src/host';
import { useRefreshOwnerFeaturesOnOpen } from '@vela/skin/src/owner-features';
import { holdBack } from '@vela/skin/src/menu-key';
import { isTvFocus, isTvFormFactor, offersTvKeyboardPreference, usesOwnTvKeyboard } from '@vela/skin/src/tv-focus';
import { useLook } from '@vela/skin/src/widgets/common/look';
import { SettingsScreen } from '@vela/skin/src/widgets/settings';
import { useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { FocusBoundary } from '../src/focus-boundary';
import { useNativeDismissal } from '../src/native-dismissal';
import { useAutomaticPictureInPicturePreference } from '../src/automatic-picture-in-picture-preference';
import { useVideoUpscalingPreference } from '../src/video-upscaling-preference';
import { useDisplayMatchingPreferences } from '../src/display-matching-preferences';
import { backToOrigin } from '../src/router';
import { aboutApp, setTvKeyboardPreference } from '../src/data/platform';
import { VIEWER_AWAY_HOURS, viewerAwayLabel, viewerOnOpenLabel } from '../src/viewer-prompt-settings';
import { useVela } from '../src/vela';
import { useAndroidUpdates } from '../src/android-updates';
import { ProblemReportSheet } from '../src/problem-report-sheet';
import { televisionTopClearance } from '../src/window-clearance';

const leaveSettings = () => backToOrigin();

export default function Settings() {
  const { host } = useVela();
  const skin = host('home', '');
  const active = useIsFocused();
  useFocusEffect(useCallback(() => {
    if (!isTvFocus()) return;
    return holdBack(() => { leaveSettings(); return true; }, { route: true });
  }, []));
  // tvOS can close the contained modal on Menu without the navigator hearing of it.
  useNativeDismissal();
  return skin ? (
    <FocusBoundary active={active} enterWhenReady trap style={{ flex: 1 }}>
      <HostContext.Provider value={skin}><SettingsPage active={active} /></HostContext.Provider>
    </FocusBoundary>
  ) : null;
}

function SettingsPage({ active }: { active: boolean }) {
  const { ui } = useLook();
  // Home's update notice opens the page where the update goes on.
  const { at } = useLocalSearchParams<{ at?: string }>();
  const { viewport } = useHost();
  const safeArea = useSafeAreaInsets();
  const tv = isTvFormFactor();
  const tvPadding = tv ? {
    paddingTop: televisionTopClearance(safeArea.top, viewport.height),
    paddingBottom: televisionTopClearance(safeArea.bottom, viewport.height),
  } : undefined;
  const { launchSettings, liveTvEntry, interfaceSize, viewerPrompt: [prompt, setPrompt] } = useVela();
  const liveAvailable = useVelaState(state => state.home.value?.liveAvailable);
  const [reportServer, setReportServer] = useState<string>();
  const serverId = useVelaState(state => state.auth.serverId);
  const offer = useVelaState(state => state.auth.phase === 'signed-in'
    && state.auth.serverId === state.servers.selectedId
    && diagnosticOffer(state.auth.serverKind, state.ownerFeatures.clientDiagnostics));
  useRefreshOwnerFeaturesOnOpen(active ? serverId : undefined);
  const reportOpen = active && !!offer && reportServer === serverId;
  useEffect(() => {
    if (!active || !offer || reportServer !== serverId) setReportServer(undefined);
  }, [active, offer, reportServer, serverId]);
  const [velaKeyboard, setVelaKeyboard] = useState(usesOwnTvKeyboard);
  const displayMatching = useDisplayMatchingPreferences(active);
  const { updater, state: updateState } = useAndroidUpdates();
  useEffect(() => {
    if (!active || !updater) return;
    updater.setAboutOpen(true);
    return () => updater.setAboutOpen(false);
  }, [active, updater]);
  const automaticPiP = useAutomaticPictureInPicturePreference(active);
  const upscaling = useVideoUpscalingPreference(active);
  return (
    <SafeAreaView edges={tv ? ['left', 'right'] : undefined} style={[{ flex: 1, backgroundColor: ui.page }, tvPadding]}>
      <SettingsScreen atUpdate={at === 'update'} active={active && !reportOpen} onBack={leaveSettings} launch={launchSettings} interfaceSize={interfaceSize} liveTv={liveAvailable ? liveTvEntry : undefined}
        update={updater && updateState ? { version: updater.installed.version, state: updateState, check: () => void updater.check(), act: updater.act } : undefined}
        problemReport={offer ? { version: aboutApp().version, open: () => setReportServer(serverId) } : undefined} startupRows={[
        { id: 'viewer-ask-on-open', name: viewerOnOpenLabel, enabled: true, current: prompt.onOpen ? 'on' : 'off',
          choices: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }],
          pick: value => setPrompt({ ...prompt, onOpen: value === 'on' }) },
        { id: 'viewer-away', name: 'Ask after time away', enabled: true, current: String(prompt.awayHours),
          choices: VIEWER_AWAY_HOURS.map(hours => ({ value: String(hours), label: viewerAwayLabel(hours) })),
          pick: value => { const hours = VIEWER_AWAY_HOURS.find(hours => String(hours) === value); if (hours !== undefined) setPrompt({ ...prompt, awayHours: hours }); } },
      ]} displayMatching={displayMatching} upscaling={upscaling} automaticPiP={automaticPiP} keyboard={offersTvKeyboardPreference() ? {
        enabled: velaKeyboard,
        setEnabled: enabled => {
          setTvKeyboardPreference(enabled);
          setVelaKeyboard(enabled);
        },
      } : undefined} />
      {offer && <ProblemReportSheet key={serverId} serverId={serverId} open={reportOpen}
        close={() => setReportServer(undefined)} />}
    </SafeAreaView>
  );
}
