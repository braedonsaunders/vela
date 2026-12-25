// The side clip on the watch screen (Settings → Brain rot mode): the playing title in its box and a muted,
// looping clip beside it or over a corner. Apps show the clip in YouTube's player; the web build
// (side-clip-stage.web.tsx) plays the copy the server downloaded once into its clip cache.
import { EMBED_LISTENING, nativeEmbedHostOrigin, nativeEmbedPage, sideClipEmbedUrl, sideClipLayout, type SideClipSettings } from '@vela/core';
import { VelaEmbedView } from '@vela/player';
import { useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { sideClipIdOf } from './side-clip-id';

/** Room left for the player's title (top) and controls (bottom), so a corner clip never covers them. */
const PLAYER_STRIPS = { top: 88, bottom: 132 };

export function SideClipStage({ settings, children }: { settings: SideClipSettings | null; onChange?: (next: SideClipSettings) => void; children: ReactNode }) {
  const [area, setArea] = useState({ width: 0, height: 0 });
  const id = settings ? sideClipIdOf(settings) : null;
  const layout = settings && id ? sideClipLayout(settings, area.width, area.height, 16, 16 / 9, PLAYER_STRIPS) : null;
  const source = useMemo(() => {
    if (!id) return null;
    const pageOrigin = nativeEmbedHostOrigin();
    const playerUrl = sideClipEmbedUrl(id, pageOrigin);
    return { playerUrl, page: nativeEmbedPage(playerUrl), pageOrigin };
  }, [id]);
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setArea(current => current.width === width && current.height === height ? current : { width, height });
  };
  return (
    <View style={StyleSheet.absoluteFill} onLayout={onLayout} pointerEvents="box-none">
      <View style={layout ? { position: 'absolute', ...layout.main } : StyleSheet.absoluteFill} pointerEvents="box-none">{children}</View>
      {layout && source ? (
        <View pointerEvents="none" style={{ position: 'absolute', ...layout.clip, overflow: 'hidden', backgroundColor: '#000', borderRadius: settings!.mode === 'corner' ? 10 : 0 }}>
          <VelaEmbedView playerUrl={source.playerUrl} handshake={EMBED_LISTENING} page={source.page} pageOrigin={source.pageOrigin}
            onMessage={() => {}} onFailure={() => {}} accessibilityLabel="Brain rot clip" testID="side-clip" style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
    </View>
  );
}
