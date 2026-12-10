import type { Viewport } from '../../css';

/** Modal windows extend past the system bars already consumed by a screen's navigator. */
export function sheetInsets({ insets, windowInsets }: Pick<Viewport, 'insets' | 'windowInsets'>) {
  return windowInsets ?? insets;
}
