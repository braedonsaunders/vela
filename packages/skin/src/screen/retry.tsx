import { msg } from '@vela/core';
import { Text } from 'react-native';
import { fixedInterfaceScale } from '../css';
import { FocusPressable } from '../focus';
import type { SkinHost } from '../host';
import { resolveUi } from '../resolve/ui';

/** Try again, for a page or section whose document draws no retry of its own. */
export function ScreenRetry({ host, retry, align = 'center' }: { host: SkinHost; retry(): void; align?: 'center' | 'flex-start' }) {
  const ui = resolveUi(host.doc.document.ui);
  const scale = fixedInterfaceScale(host.viewport);
  return (
    <FocusPressable accessibilityRole="button" testID="screen-retry" onPress={retry}
      style={{ alignSelf: align, paddingHorizontal: 20 * scale, paddingVertical: 12 * scale,
        borderRadius: 24 * scale, backgroundColor: ui.popover }}>
      <Text style={{ color: ui.ink, fontSize: 16 * scale, fontWeight: '600' }}>{msg('ui.tryAgain')}</Text>
    </FocusPressable>
  );
}
