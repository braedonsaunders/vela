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

const bindings = {
  touch: { enter: false, restore: false },
  pointer: { enter: false, restore: true },
  keyboard: { enter: true, restore: true },
  remote: { enter: true, restore: true },
};

export function infoAccess(state: InfoState, event: InfoEvent) {
  if (event.type === 'close' || (state && event.type === 'shortcut')) {
    return { state: null, consumed: !!state, returnFocus: state?.returnFocus };
  }
  if (state) return { state, consumed: false };
  const input = event.type === 'shortcut' ? 'keyboard' : event.input;
  const opener = event.opener || INFO_BUTTON;
  const { enter, restore } = bindings[input];
  return { state: { entryFocus: enter ? INFO_CLOSE : undefined, returnFocus: restore ? opener : undefined }, consumed: true };
}
