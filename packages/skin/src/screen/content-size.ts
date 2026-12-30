import type { ViewStyle } from 'react-native';

/** A content-sized card's minimum is a floor. Measure wrapped children before distributing space.
 * A minimum of zero is the opposite: it lets a scrolling pane shrink so what stands under it stays in view. */
export function screenContentSize<T extends ViewStyle>(style: T, rows: Record<string, unknown>, parent: 'row' | 'column'): T {
  const flex = typeof rows.flex === 'string' ? rows.flex.trim() : '';
  if (parent !== 'column' || style.height !== undefined || !style.minHeight || style.minHeight === '0%' ||
      style.flexBasis !== '0%' || rows['flex-basis'] !== undefined || !/^\d+(?:\.\d+)?$/.test(flex)) return style;
  return { ...style, flexBasis: undefined, flexShrink: rows['flex-shrink'] === undefined ? 0 : style.flexShrink };
}
