// Keep the outgoing channel's last frame during a retune. Watch takes the same
// session, so unmount its preview to release the media reader and decoder.
import { memo, useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import type { PlaybackPlan, Command } from '@vela/player-api';
import { PreviewMuteCommands } from './preview-command';
import { previewTiming } from './diagnostics';
import type { WidgetProps } from '../../host';
import { useHost } from '../../host';
import { useLiveContext, useLiveTile } from './live';

type Picture = { key: number; plan: PlaybackPlan; actionId?: string };
const silentSound = { muted: true }, audibleSound = { muted: false };
const freeze: Command = { id: Number.MAX_SAFE_INTEGER, type: 'pause' };

export const TilePicture = memo(function TilePicture({ silent = false }: { silent?: boolean }) {
  const tile = useLiveTile();
  return tile.fullscreen ? null : <PreviewPictures silent={silent} />;
});

function PreviewPictures({ silent }: { silent: boolean }) {
  const live = useLiveContext();
  const tile = useLiveTile();
  const { env } = useHost();
  const sequence = useRef(0);
  const displayed = useRef<number | undefined>(undefined);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const incoming = pictures.at(-1);
  if (tile.plan && incoming?.plan.sessionId !== tile.plan.sessionId) {
    const key = ++sequence.current;
    const actionId = process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? `play-${Date.now()}-${key}` : undefined;
    if (actionId) console.info(`Vela preview mount ${actionId}`);
    setPictures(old => [...old.filter(p => p.key === displayed.current).slice(-1), { key, plan: tile.plan!, actionId }]);
  }
  const commands = useRef(new PreviewMuteCommands()).current;
  const command = commands.next(tile.command?.id, tile.muted, silent);
  const Player = live?.Player;
  const showing = tile.state === 'connecting' || tile.state === 'playing';
  if (!live || !Player || !showing) return null;
  return (
    <View testID="live-preview-picture" style={styles.picture} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {pictures.map((picture, index) => {
        const active = picture.plan.sessionId === tile.plan?.sessionId && index === pictures.length - 1;
        const plan = active ? tile.plan! : picture.plan;
        return <PictureLayer key={picture.key} active={active} crossfade={!env.still && pictures.length > 1}
          initiallyVisible={active && live.nativeFirstPicture === true && pictures.length === 1}
          onRevealed={() => {
            if (sequence.current !== picture.key) return;
            displayed.current = picture.key;
            if (active) previewTiming('visible', tile.channelId);
            setPictures(old => old.at(-1)?.key === picture.key ? [old[old.length - 1]!] : old);
          }}>
          {reveal => <Player plan={plan} playActionId={picture.actionId} command={active ? command : freeze} sound={!active || silent || tile.muted ? silentSound : audibleSound} ambient
            onSnapshot={active ? snapshot => {
              if (snapshot.sessionId !== picture.plan.sessionId) return;
              const started = live.controller.tileSnapshot(snapshot, 'preview', !silent);
              // A folded preview can remount while the controller still considers this session playing.
              if (started || (snapshot.state === 'playing' && !snapshot.waiting && snapshot.videoPresented === true)) reveal();
            } : undefined}
            onSessionRefresh={active ? event => live.controller.tileFailed(event.sessionId, event.refusedRevision) : undefined}
            onError={active ? () => live.controller.tileFailed(picture.plan.sessionId) : undefined}
            style={StyleSheet.absoluteFill} />}
        </PictureLayer>;
      })}
    </View>
  );
}

function PictureLayer({ active, crossfade, initiallyVisible, onRevealed, children }: {
  active: boolean; crossfade: boolean; initiallyVisible: boolean; onRevealed(): void; children(reveal: () => void): React.ReactNode;
}) {
  // A fresh native surface can present its own first buffer. An incoming retune still
  // waits for confirmation before it replaces the previous picture.
  const opacity = useRef(new Animated.Value(initiallyVisible ? 1 : 0)).current;
  const revealed = useRef(false);
  const [ready, setReady] = useState(false);
  useEffect(() => () => opacity.stopAnimation(), [opacity]);
  const done = useRef(onRevealed); done.current = onRevealed;
  const reveal = () => {
    if (revealed.current) return;
    revealed.current = true;
    setReady(true);
    if (crossfade) {
      const animation = Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true });
      animation.start(({ finished }) => { if (finished) done.current(); });
    } else {
      opacity.setValue(1);
      done.current();
    }
  };
  return <Animated.View testID={active && ready ? 'live-preview-playing' : undefined} style={[StyleSheet.absoluteFill, { opacity }]}>{children(reveal)}</Animated.View>;
}

const styles = StyleSheet.create({
  picture: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
});

export function LiveTileWidget(_: WidgetProps) {
  return <View style={StyleSheet.absoluteFill} pointerEvents="none"><TilePicture /></View>;
}
