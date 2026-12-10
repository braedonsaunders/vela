import type { InputModality, TvHostFacts } from '../../tv-focus';

export function entersSheet(input: InputModality) {
  return input === 'keyboard' || input === 'remote';
}

export function sheetEntry(mode: TvHostFacts['modalFocus'], input: InputModality, hasInitialFocus: boolean) {
  const documentFocus = mode === 'document';
  const enter = entersSheet(input);
  const windowEntry = !documentFocus && (!enter || hasInitialFocus)
    ? enter ? 'target' : 'skip-target'
    : undefined;
  return { documentFocus, enter, windowEntry } as const;
}

export function sheetEntryFocusable(entry: ReturnType<typeof sheetEntry>['windowEntry'], target: boolean, editor = false) {
  if (entry === 'target') return target;
  if (entry === 'skip-target' && (target || editor)) return false;
  return undefined;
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
