export const GUIDE_HOLD_MS = 350;

export function guideBackAction(heldFor: number, phases: boolean, playingPreview: boolean): 'back' | 'watchPreview' {
  return phases && playingPreview && heldFor >= GUIDE_HOLD_MS ? 'watchPreview' : 'back';
}

export function guideSelectAction(heldFor: number, optionsKey = false): 'select' | 'options' {
  return optionsKey || heldFor >= GUIDE_HOLD_MS ? 'options' : 'select';
}

export function guidePanelAction(panel: 'groups' | 'settings', key: 'left' | 'right' | 'back' | 'select') {
  if (panel === 'settings') return key === 'right' || key === 'back' ? 'groups' : 'stay';
  if (key === 'left') return 'settings';
  if (key === 'right' || key === 'select') return 'commit';
  return 'restore';
}

/** The current cell can begin well before the cursor's clock minute. */
export function opensTvGuideGroups(cursor: number, now: number, airing = false): boolean {
  return now >= 0 && (airing || cursor <= now);
}
