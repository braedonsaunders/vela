// Settings (/settings), from the profile menu. The screen is the skin's, the same on every device;
// this route gives it the safe area, the page's colour and Back to wherever it was opened from.
import { HostContext } from '@vela/skin/src/host';
import { useLook } from '@vela/skin/src/widgets/common/look';
import { SettingsScreen } from '@vela/skin/src/widgets/settings';
import { useIsFocused } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FocusBoundary } from '../src/focus-boundary';
import { useNativeDismissal } from '../src/native-dismissal';
import { backToOrigin } from '../src/router';
import { useVela } from '../src/vela';

export default function Settings() {
  const { host } = useVela();
  const skin = host('home', '');
  const active = useIsFocused();
  // tvOS can close the contained modal on Menu without the navigator hearing of it.
  useNativeDismissal();
  return skin ? (
    <FocusBoundary active={active} enterWhenReady style={{ flex: 1 }}>
      <HostContext.Provider value={skin}><SettingsPage /></HostContext.Provider>
    </FocusBoundary>
  ) : null;
}

function SettingsPage() {
  const { ui } = useLook();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: ui.page }}>
      <SettingsScreen onBack={() => backToOrigin()} />
    </SafeAreaView>
  );
}
