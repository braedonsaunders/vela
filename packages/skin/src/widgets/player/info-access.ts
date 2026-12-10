export const INFO_BUTTON = 'player-info-button';
export const INFO_CLOSE = 'player-info-close';

export type InfoInput = 'touch' | 'pointer' | 'keyboard' | 'remote';
export function pressInput(event: { pointerType?: string; touches?: unknown; detail?: number }, tenFoot: boolean): InfoInput {
  if (event.pointerType === 'touch') return 'touch';
  if (event.pointerType || event.detail) return 'pointer';
  return tenFoot ? 'remote' : event.touches ? 'touch' : 'keyboard';
}

export type InfoState = { entryFocus?: string; returnFocus?: string } | null;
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
  const opener = event.opener || INFO_BUTTON;
  const focus = input === 'keyboard' || input === 'remote';
  return { state: { entryFocus: focus ? INFO_CLOSE : undefined, returnFocus: focus ? opener : undefined }, consumed: true };
}
