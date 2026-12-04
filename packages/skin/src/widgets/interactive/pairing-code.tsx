import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import { useLook } from '../common/look';

export function CompanionPairingCode({ url }: { url: string }) {
  const { text } = useLook();
  const { path, size } = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(url);
    code.make();
    const count = code.getModuleCount();
    const commands: string[] = [];
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (code.isDark(y, x)) commands.push(`M${x + 4} ${y + 4}h1v1h-1z`);
      }
    }
    return { path: commands.join(''), size: count + 8 };
  }, [url]);
  return (
    <View style={styles.container} testID="companion-pairing-code">
      <Svg width={256} height={256} viewBox={`0 0 ${size} ${size}`} accessibilityLabel="Controller pairing QR code">
        <Rect width={size} height={size} fill="#fff" />
        <Path d={path} fill="#000" />
      </Svg>
      <Text selectable style={[styles.url, text({ color: '$ui.inkSecondary', 'font-size': '14px' })]}>{url}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', gap: 8 },
  url: { textAlign: 'center', maxWidth: 288 },
});
