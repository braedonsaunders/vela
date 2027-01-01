// The watch keeps one video view mounted while the chrome changes its presentation.
import { useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { HostContext, type SkinHost } from '../../host';
import { WatchPlayerChrome } from './chrome';
import { PlayerChromeContext, type PlayerChromeState } from './context';
import type { CaptionInsets } from '@vela/player-api';
import { watchPictureFrame } from './fold-layout';
import { usePlayerLook } from './look';

interface Props {
  host: SkinHost;
  state: PlayerChromeState;
  /** A disc popup temporarily takes over input above the same playing picture. */
  overlay?: ReactNode;
  externalPicture?: boolean;
  children: ReactNode | ((insets: CaptionInsets | undefined) => ReactNode);
}

export function WatchSurface(props: Props) {
  return (
    <HostContext.Provider value={props.host}>
      <PlayerChromeContext.Provider value={props.state}>
        <WatchStage {...props} />
      </PlayerChromeContext.Provider>
    </HostContext.Provider>
  );
}

function WatchStage({ host, state, children, overlay, externalPicture }: Props) {
  const [insets, setInsets] = useState<CaptionInsets>();
  const [cursorHidden, setCursorHidden] = useState(false);
  const look = usePlayerLook();
  const pip = state.pictureInPictureWindow === true;
  const picture = watchPictureFrame(host.viewport, pip);

  return (
    <View style={externalPicture ? { flex: 1 } : styles.stage} testID="watch-stage"
      {...(Platform.OS === 'web' ? { dataSet: { velaDirectionScope: '' } } : {})}
      nativeID={host.playerPointer && !overlay && cursorHidden ? 'watch-stage-cursor-hidden' : undefined}>
      <View pointerEvents="box-none" testID="watch-picture"
        style={[StyleSheet.absoluteFill, picture, { backgroundColor: externalPicture ? undefined : look.page, overflow: 'hidden' }]}>
        {typeof children === 'function' ? children(insets) : children}
      </View>
      {!pip && <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 1 }]}>
        {overlay ?? <WatchPlayerChrome onCaptionInsets={setInsets} onCursorHidden={host.playerPointer ? setCursorHidden : undefined} />}
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: '#000' },
});
