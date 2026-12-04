import type { ReactNode } from 'react';
import { Modal, View } from 'react-native';
import { KeyboardViewport } from '../../keyboard-viewport';
import { useLook } from './look';

export function Dialog({ label, width, onClose, children, opaque = false, fullscreen = false }: {
  label: string;
  width: number;
  onClose(): void;
  children: ReactNode;
  opaque?: boolean;
  fullscreen?: boolean;
}) {
  const look = useLook();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <KeyboardViewport>
        <View accessibilityViewIsModal role="dialog" accessibilityLabel={label}
          style={look.box({ position: 'absolute', top: '0px', right: '0px', bottom: '0px', left: '0px', 'background-color': opaque ? '$ui.page' : '#050608dd', 'align-items': 'center', 'justify-content': 'center', padding: '16px' })}>
          <View style={look.box(fullscreen ? { width: '100%', flex: '1' } : { width: `min(${width}px, 96%)`, 'max-height': '92%', padding: '24px', gap: '16px', 'border-radius': '24px', border: '1px solid $ui.glassEdgeStrong', 'background-color': '$ui.popover' })}>
            {children}
          </View>
        </View>
      </KeyboardViewport>
    </Modal>
  );
}
