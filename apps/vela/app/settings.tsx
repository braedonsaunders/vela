// Settings (/settings), from the profile menu. The screen is the skin's, the same on every device;
// this route gives it the safe area, the page's colour and Back to wherever it was opened from.
import { HostContext } from '@vela/skin/src/host';
import { holdBack } from '@vela/skin/src/menu-key';
import { isTvFocus, offersTvKeyboardPreference, usesOwnTvKeyboard } from '@vela/skin/src/tv-focus';
import { useLook } from '@vela/skin/src/widgets/common/look';
import { SettingsScreen } from '@vela/skin/src/widgets/settings';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { useCallback, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FocusBoundary } from '../src/focus-boundary';
import { useNativeDismissal } from '../src/native-dismissal';
import { useVideoUpscalingPreference } from '../src/video-upscaling-preference';
import { useDisplayMatchingPreferences } from '../src/display-matching-preferences';
import { backToOrigin } from '../src/router';
import { setTvKeyboardPreference } from '../src/data/platform';
import { useVela } from '../src/vela';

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
  const { launchSettings } = useVela();
  const [velaKeyboard, setVelaKeyboard] = useState(usesOwnTvKeyboard);
  const displayMatching = useDisplayMatchingPreferences(active);
  const upscaling = useVideoUpscalingPreference(active);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ui.page }}>
      <SettingsScreen active={active} onBack={leaveSettings} launch={launchSettings} displayMatching={displayMatching} upscaling={upscaling} keyboard={offersTvKeyboardPreference() ? {
        enabled: velaKeyboard,
        setEnabled: enabled => {
          setTvKeyboardPreference(enabled);
          setVelaKeyboard(enabled);
        },
      } : undefined} />
    </SafeAreaView>
  );
}
