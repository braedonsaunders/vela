import type { ViewStyle } from 'react-native';
import type { RNode } from './resolve';
import type { Css } from './translate';

export function homeLiveMonitor(node: RNode): boolean {
  return node.kind === 'box' && node.children.some(child => child.kind === 'widget' && child.widget === 'liveTile');
}

export function usesHeroViewport(rows: Css): boolean {
  return /\b\d+(?:\.\d+)?(?:dvh|svh|lvh|vh)\b/.test(`${rows.height ?? ''} ${rows['min-height'] ?? ''}`);
}

/** Give the opening lead room without shrinking a hero below its in-flow content. */
export function fitHomeHero(style: ViewStyle, rows: Css, leadHeight: number, viewportHeight: number): ViewStyle {
  // Sticky artwork can cancel its own height with a negative margin. Shrinking
  // that layer would pull the hero copy over the lead.
  if (style.position === 'absolute' || rows.position === 'sticky' || leadHeight <= 0) return style;
  const height = typeof style.height === 'number' ? style.height : 0;
  const minimum = typeof style.minHeight === 'number' ? style.minHeight : 0;
  const target = Math.max(height, minimum);
  if (target <= 0) return style;
  if (!usesHeroViewport(rows) && target + leadHeight <= viewportHeight) return style;
  return { ...style, height: undefined, minHeight: Math.max(0, target - leadHeight) };
}
