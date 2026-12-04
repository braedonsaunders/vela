import { msg, VelaError } from '@vela/core';

/** Copy for a failed launch. The scoped player and server may report viewer-facing reasons. */
export function clientLaunchFailure(error: unknown): string {
  if (error instanceof VelaError) {
    if (error.detail.code === 'preparing') return msg('ui.clientLaunchStillPreparing');
    const reason = error.detail.message?.trim();
    if (reason && error.detail.code !== 'http_error') return reason.slice(0, 400);
  }
  if (error instanceof TypeError || error instanceof VelaError && error.status >= 500) {
    return msg('ui.clientLaunchServerUnavailable');
  }
  return msg('ui.clientLaunchFailed');
}
