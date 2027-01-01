import { useSheetStyles } from '../../sheet-styles';
import { StyleSheet, Text, View } from 'react-native';
import { msg } from '@vela/core';
import { QrCode } from '../common/qr-code';
import { useLook } from '../common/look';

export function CompanionPairingCode({ url }: { url: string }) {
  const { text, sheetPx: px } = useLook();
  const styles = useSheetStyles(pairingStyles);
  return (
    <View style={styles.container} testID="companion-pairing-code">
      <QrCode url={url} pixels={px(256)} label={msg('companion.pairing.qrLabel')} />
      <Text selectable style={[styles.url, text({ color: '$ui.inkSecondary', 'font-size': '14px' })]}>{url}</Text>
    </View>
  );
}

const pairingStyles = StyleSheet.create({
  container: { alignItems: 'center', gap: 8 },
  url: { textAlign: 'center', maxWidth: 288 },
});
