import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, type ViewProps } from 'react-native';
import { useOptionalHost } from './host';

type Point = readonly [number, number];
type Rect = readonly [number, number, number, number];
type Stops = { colors: readonly string[]; stops: readonly number[]; bounds?: Rect };

export type PagePaintLayer =
  | (Stops & { from: Point; to: Point })
  | (Stops & { center: Point; radius: Point })
  | { image: true; bounds: Rect; inset: number; fit: 'cover' | 'contain'; opacity: number };

export interface PagePaintComposition {
  uri: string;
  fill: string;
  layers: readonly PagePaintLayer[];
}

export type PagePaintSurface = ComponentType<ViewProps & { composition: PagePaintComposition }>;

/** Keep text, focus targets and video outside the artwork layer. */
export function PagePaint({ composition, plain, children }: {
  composition?: PagePaintComposition;
  plain: ReactNode;
  children: ReactNode;
}) {
  const Surface = useOptionalHost()?.pagePaint;
  if (!Surface) return children;
  return composition ? (
    <Surface pointerEvents="none" style={StyleSheet.absoluteFill} composition={composition} />
  ) : plain;
}
