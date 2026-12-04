import { useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { fitTitle, HERO_TEXT_SCALE_LIMIT, LARGE_CARD_TEXT_SCALE, titleWords } from './title-text';

type FitProps = {
  value: string;
  kind: 'hero' | 'card';
  type: TextStyle;
  fontRevision?: number;
  height?: number;
  frame: ReactNode;
  wrap(content: ReactNode): ReactNode;
  render(props: Partial<ComponentProps<typeof Text>>, value: string): ReactNode;
};

export function FittedTitle({ value, kind, type, fontRevision, height, frame, wrap, render }: FitProps) {
  const { fontScale } = useWindowDimensions();
  if (!value.trim() || (kind === 'card' && fontScale < LARGE_CARD_TEXT_SCALE)) return frame;
  const ceiling = kind === 'hero' ? HERO_TEXT_SCALE_LIMIT : Infinity;
  const scale = Math.min(fontScale, ceiling);
  const fontSize = (type.fontSize ?? 14) * scale;
  const letterSpacing = type.letterSpacing === undefined ? undefined : type.letterSpacing * scale;
  const lineHeight = Math.max(fontSize * 1.1, (type.lineHeight ?? 0) * scale);
  const metrics = { fontFamily: type.fontFamily, fontStyle: type.fontStyle, fontWeight: type.fontWeight,
    fontVariant: type.fontVariant, textTransform: type.textTransform, fontSize, letterSpacing };
  return wrap(<MeasuredTitle key={JSON.stringify([value, metrics, fontRevision])} value={value} metrics={metrics} lineHeight={lineHeight}
    lines={kind === 'hero' ? 2 : 3} height={fontScale >= LARGE_CARD_TEXT_SCALE ? height : undefined} ceiling={ceiling} render={render} />);
}

function MeasuredTitle({ value, metrics, lineHeight, lines, height, ceiling, render }: {
  value: string; metrics: TextStyle & { fontSize: number }; lineHeight: number; lines: number; height?: number;
  ceiling: number; render: FitProps['render'];
}) {
  const [width, setWidth] = useState(0);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const { words, adjoining } = useMemo(() => titleWords(value), [value]);
  const tokens = useMemo(() => [...new Set([...words, '0 0', '00', '…'])], [words]);
  const measured = tokens.every(token => Object.hasOwn(sizes, token));
  const fit = measured && width > 0 ? fitTitle({ words, adjoining, widths: words.map(word => sizes[word]!),
    space: Math.max(0, sizes['0 0']! - sizes['00']!), ellipsis: sizes['…']!, width: Math.max(1, width - 1),
    lines, lineHeight, height }) : undefined;
  const scale = fit?.scale ?? 1;
  const style: TextStyle = { fontSize: metrics.fontSize * scale, lineHeight: lineHeight * scale,
    letterSpacing: metrics.letterSpacing === undefined ? undefined : metrics.letterSpacing * scale };
  return (
    <>
      {render({ allowFontScaling: false, maxFontSizeMultiplier: Number.isFinite(ceiling) ? ceiling : undefined,
        style, numberOfLines: lines, ellipsizeMode: 'tail', accessibilityLabel: value }, fit?.text ?? value)}
      <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
        pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
        style={[StyleSheet.absoluteFill, { overflow: 'hidden', opacity: 0 }]}>
        {!measured && <View style={{ position: 'absolute', left: 0, top: 0, width: 10000, alignItems: 'flex-start' }}>
          {tokens.map(token => <Text key={token} allowFontScaling={false} style={metrics} onLayout={event => {
            const measuredWidth = event.nativeEvent.layout.width;
            setSizes(current => current[token] === measuredWidth ? current : { ...current, [token]: measuredWidth });
          }}>{token}</Text>)}
        </View>}
      </View>
    </>
  );
}
