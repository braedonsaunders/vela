import type { InputModality, TvHostFacts } from '../../tv-focus';

export function entersSheet(input: InputModality) {
  return input === 'keyboard' || input === 'remote';
}

export function sheetFocusChange(armed: boolean, inside: boolean, top: boolean) {
  return { armed: armed || (top && inside), contain: top && armed && !inside };
}

export function sheetDismisses(top: boolean, key: string, prevented: boolean, composing: boolean) {
  return top && key === 'Escape' && !prevented && !composing;
}

export function restoreSheetFocus(focusMoved: boolean, node: () => boolean, sameId: () => boolean, fallback: () => boolean) {
  return focusMoved || node() || sameId() || fallback();
}

export function sheetReturnTarget(mode: TvHostFacts['modalFocus'], opener: string | undefined, fallback: string) {
  return opener ?? (mode === 'document' ? fallback : undefined);
}
