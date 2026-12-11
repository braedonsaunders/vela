import { useEffect } from 'react';
import { Text, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { useLiveSurface } from '@vela/skin';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { DocumentScreen } from '../../src/screen';
import { useVela } from '../../src/vela';
import { useSectionFocus } from '../../src/section-focus';

export default function Home() {
  const vela = useVela();
  const focused = useSectionFocus() ?? false;
  const { store } = vela;
  const compatibilityError = useVelaState(state => state.home.code === 'unsupported_client_build' ? state.home.error : '');
  // Home focused is the surface that reads quietly as the viewer returns (core's ambient policy).
  useEffect(() => focused ? store.ambient.show({ kind: 'home' }) : undefined, [focused, store]);
  // A live home (`live.home`) holds the preview tile and listings only while home is the
  // visible route without a query.
  const env = vela.host('home', 'home')?.env;
  useLiveSurface('home', focused && env?.canLive === true && !!vela.doc?.document.live?.home && env.query === '');
  return <DocumentScreen route="home" entry="home" sharedShell wrap={compatibilityError ? (_content, host) => {
    const ui = resolveUi(host.doc.document.ui);
    return <View accessibilityRole="alert" style={{ flex: 1, justifyContent: 'center', padding: 32, backgroundColor: ui.page }}>
      <Text style={{ color: ui.ink, fontSize: 24, textAlign: 'center' }}>{compatibilityError}</Text>
    </View>;
  } : undefined} />;
}
