import { useContext, useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';
import { useVelaState } from '@vela/core/react';
import { useHost, useLiveSurface } from '@vela/skin';
import { PX } from '@vela/skin/src/css';
import { InheritedContext, useInheritedText } from '@vela/skin/src/host';
import { declaredPageTop } from '@vela/skin/src/page-header';
import { resolveUi } from '@vela/skin/src/resolve/ui';
import { DocumentScreen } from '../../src/screen';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import { useVela } from '../../src/vela';
import { useSectionFocus } from '../../src/section-focus';

export default function Home() {
  const vela = useVela();
  const interactive = useContext(LaunchInteractive);
  const focused = useSectionFocus() ?? false;
  const { store } = vela;
  const compatibilityError = useVelaState(state => state.home.code === 'unsupported_client_build' ? state.home.error : '');
  const announcement = useVelaState(state => state.appearance.value?.announcement ?? '');
  // The same element while the text is unchanged, so the route keeps its memo and its scroll.
  const lead = useMemo(() => announcement ? <Announcement text={announcement} /> : null, [announcement]);
  // Focus names the surface for the next ambient lifecycle event.
  useEffect(() => focused ? store.ambient.show({ kind: 'home' }) : undefined, [focused, store]);
  // A live home (`live.home`) holds the preview tile and listings only while home is the
  // visible route without a query.
  const env = vela.host('home', 'home')?.env;
  useLiveSurface('home', focused && interactive && vela.viewerReady && env?.canLive === true && !!vela.doc?.document.live?.home && env.query === '');
  return <DocumentScreen route="home" entry="home" sharedShell wrap={compatibilityError ? (_content, host) => {
    const ui = resolveUi(host.doc.document.ui);
    return <View accessibilityRole="alert" style={{ flex: 1, justifyContent: 'center', padding: 32, backgroundColor: ui.page }}>
      <Text style={{ color: ui.ink, fontSize: 24, textAlign: 'center' }}>{compatibilityError}</Text>
    </View>;
  } : undefined} lead={lead} />;
}

/** The owner's note, first in Home's own scroll so it moves away with the page. Sizes follow the
 * page's text (and so the TV scale); the page's side insets already apply to its scroll content.
 * It takes no focus, so a TV remote moves straight to the rows. A skin's hero may draw its artwork
 * as a layer over the top of the page, so the note is raised above it. */
function Announcement({ text }: { text: string }) {
  const host = useHost();
  const size = useContext(InheritedContext).fontSize;
  const { fontFamily } = useInheritedText().style;
  const ui = resolveUi(host.doc.document.ui);
  return <View accessibilityRole="summary" style={{ zIndex: 1, marginHorizontal: size * 1.5, marginTop: declaredPageTop(host) + size * 0.75, marginBottom: size * 0.25,
    paddingVertical: size * 0.625, paddingHorizontal: size, borderRadius: size * 0.625, borderLeftWidth: 4 * PX, borderLeftColor: ui.accent, backgroundColor: ui.raised }}>
    <Text style={{ color: ui.ink, fontFamily, fontSize: size, lineHeight: size * 1.375 }}>{text}</Text>
  </View>;
}
