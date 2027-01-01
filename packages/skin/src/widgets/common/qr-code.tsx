import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';

/** The white border includes four quiet modules on every side. */
export function QrCode({ url, pixels, label }: { url: string; pixels: number; label: string }) {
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
    <View accessible accessibilityRole="image" accessibilityLabel={label} focusable={false}>
      <Svg width={pixels} height={pixels} viewBox={`0 0 ${size} ${size}`}>
        <Rect width={size} height={size} fill="#fff" />
        <Path d={path} fill="#000" />
      </Svg>
    </View>
  );
}
