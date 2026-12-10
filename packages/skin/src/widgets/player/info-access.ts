import type { FocusMove, InputModality } from '../../tv-focus';
import { entersSheet } from '../common/sheet-focus';

export const INFO_BUTTON = 'player-info-button';
export const INFO_CLOSE = 'player-info-close';
export const INFO_ROW_DESTINATION = 'player-info-entry';
export const ROW_INFO_MOVE_MAX_AGE_MS = 500;

export type RowInfoTiming = { reportedAt: number; arrivedAt: number; now: number };
export type InfoInput = InputModality;
export type InfoState = { openedBy: InputModality; returnFocus?: string } | null;
type InfoEvent =
  | { type: 'activate'; input: InfoInput; opener?: string }
  | { type: 'shortcut'; opener?: string }
  | { type: 'close' };

export function rowInfoAllowed(state: { visible: boolean; presented: boolean; upNext: boolean; failed: boolean; active: boolean }) {
  return state.visible && state.active && !state.presented && !state.upNext && !state.failed;
}

export function rowInfoFromMove(move: FocusMove, state: {
  supported: boolean;
  available: boolean;
  origin: string | undefined;
  controls: ReadonlySet<string>;
  timing?: RowInfoTiming;
}) {
  const { timing } = state;
  const fresh = !timing || (timing.now >= Math.max(timing.reportedAt, timing.arrivedAt)
    && timing.now - Math.min(timing.reportedAt, timing.arrivedAt) <= ROW_INFO_MOVE_MAX_AGE_MS);
  if (state.supported && state.available && fresh
    && move.direction === 'down' && move.to === INFO_ROW_DESTINATION
    && move.from === state.origin && state.controls.has(move.from)) return move.from;
  return undefined;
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
