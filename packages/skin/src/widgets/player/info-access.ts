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

type RowInfoPending =
  | { type: 'blur' | 'arrival'; at: number }
  | { type: 'report'; at: number; move: FocusMove }
  | { type: 'settled' };

export type RowInfoHandoff = { opener: string; pending?: RowInfoPending } | null;
export type RowInfoHandoffEvent =
  | { type: 'row focus'; id: string }
  | { type: 'opener blur'; id: string; at: number }
  | { type: 'report'; move: FocusMove; at: number }
  | { type: 'arrival'; at: number }
  | { type: 'expiry'; at: number }
  | { type: 'destination blur' | 'availability'; origin: string | undefined }
  | { type: 'unmount' };

export function rowInfoDeadline(state: RowInfoHandoff): number | undefined {
  const pending = state?.pending;
  return pending && pending.type !== 'settled' ? pending.at + ROW_INFO_MOVE_MAX_AGE_MS : undefined;
}

export function advanceRowInfoHandoff(
  state: RowInfoHandoff,
  event: RowInfoHandoffEvent,
  { supported, available, controls }: { supported: boolean; available: boolean; controls: ReadonlySet<string> },
): { state: RowInfoHandoff; action?: { type: 'open'; opener: string } | { type: 'recover'; opener: string | undefined } } {
  const pending = state?.pending;
  const opener = state?.opener;
  switch (event.type) {
    case 'row focus':
      return { state: available ? { opener: event.id } : null };
    case 'opener blur':
      return { state: state?.opener === event.id && !pending ? { ...state, pending: { type: 'blur', at: event.at } } : state };
    case 'availability':
      if (available) return { state: event.origin ? { opener: event.origin } : null };
      return { state: null, action: pending?.type === 'arrival' ? { type: 'recover', opener } : undefined };
    case 'destination blur':
      return { state: event.origin === undefined ? null : state };
    case 'unmount':
      return { state: null };
    case 'expiry': {
      const deadline = rowInfoDeadline(state);
      if (deadline === undefined || event.at < deadline) return { state };
      if (state && pending?.type === 'arrival') {
        // Keep the destination mounted until focus moves away or the sheet opens.
        return { state: { ...state, pending: { type: 'settled' } }, action: { type: 'recover', opener } };
      }
      return { state: null };
    }
    case 'report':
      if (event.move.from !== opener && event.move.from !== INFO_ROW_DESTINATION) return { state };
      if (event.move.to !== INFO_ROW_DESTINATION) {
        return { state: state && controls.has(event.move.to) ? { opener: state.opener } : null };
      }
      if (!available) return { state };
      break;
  }
  if (!state || !available || (pending?.type === 'blur' && event.at - pending.at > ROW_INFO_MOVE_MAX_AGE_MS)) {
    return { state: null, action: event.type === 'arrival' ? { type: 'recover', opener } : undefined };
  }
  if (pending?.type === 'settled') return { state };
  const report = event.type === 'report' ? event : pending?.type === 'report' ? pending : undefined;
  const arrivedAt = pending?.type === 'arrival' ? pending.at : event.type === 'arrival' ? event.at : undefined;
  if (!report || arrivedAt === undefined) {
    // Repeated notifications cannot renew the first pairing event's deadline.
    return { state: pending && pending.type !== 'blur' ? state : { ...state, pending: event } };
  }

  const from = rowInfoFromMove(report.move, {
    supported, available, origin: opener, controls, timing: { reportedAt: report.at, arrivedAt, now: event.at },
  });
  return {
    state: { ...state, pending: { type: 'settled' } },
    action: from ? { type: 'open', opener: from } : { type: 'recover', opener },
  };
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
