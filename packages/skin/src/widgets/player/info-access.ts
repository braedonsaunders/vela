import type { InputModality } from '../../tv-focus';
import { entersSheet } from '../common/sheet-focus';

export const INFO_BUTTON = 'player-info-button';
export const INFO_CLOSE = 'player-info-close';

export type InfoInput = InputModality;
export type InfoState = { openedBy: InputModality; returnFocus?: string } | null;
type InfoEvent =
  | { type: 'activate'; input: InfoInput; opener?: string }
  | { type: 'shortcut'; opener?: string }
  | { type: 'close' };

export function rowInfoAllowed(state: { visible: boolean; presented: boolean; upNext: boolean; failed: boolean; active: boolean }) {
  return state.visible && state.active && !state.presented && !state.upNext && !state.failed;
}

export function restoreInfoFocus(focus: (id: string) => boolean, opener?: string) {
  if (opener && focus(opener)) return;
  if (opener !== INFO_BUTTON && focus(INFO_BUTTON)) return;
  if (!focus('player-more-button')) focus('player-toggle');
}

export function infoAccess(state: InfoState, event: InfoEvent) {
  if (event.type === 'close' || (state && event.type === 'shortcut')) {
    return { state: null, consumed: !!state, returnFocus: state?.returnFocus };
  }
  if (state) return { state, consumed: false };
  const input = event.type === 'shortcut' ? 'keyboard' : event.input;
  const opener = event.opener ?? (entersSheet(input) ? INFO_BUTTON : undefined);
  return { state: { openedBy: input, returnFocus: opener }, consumed: true };
}
