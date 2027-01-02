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

/** The options button of a TV remote. It opens a programme's menu, and closes it again. */
export function isOptionsKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  return event.key === 'ContextMenu' || event.key === 'Menu' || event.key === 'F10' && event.shiftKey;
}

/** A hold has acted while its key is still down. What is left of that press, its repeats and its release,
 * belongs to nobody: the screen the hold opened must not read it as a press of its own. */
export function spendPress(view: Window, key: string): void {
  const take = (event: KeyboardEvent) => {
    if (event.key !== key) return;
    const newPress = event.type === 'keydown' && !event.repeat;
    if (newPress || event.type === 'keyup') {
      view.removeEventListener('keydown', take, true);
      view.removeEventListener('keyup', take, true);
    }
    if (newPress) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  view.addEventListener('keydown', take, true);
  view.addEventListener('keyup', take, true);
}
