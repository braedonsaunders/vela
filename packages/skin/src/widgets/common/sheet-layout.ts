import type { Viewport } from '../../css';

export function usesInlineSheet(inlineWeb: boolean | undefined, hasDocument: boolean) {
  return inlineWeb === true && hasDocument;
}

/** Modal windows extend past the system bars already consumed by a screen's navigator. */
export function sheetInsets({ insets, windowInsets }: Pick<Viewport, 'insets' | 'windowInsets'>) {
  return windowInsets ?? insets;
}
