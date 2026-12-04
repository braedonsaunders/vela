import { msg, VelaError } from '@vela/core';

/** Retry a cold launch at the server's requested time, within the host's wait budget. */
export function clientLaunchRetryDelay(error: unknown, retries: number, now = Date.now()): number | undefined {
  if (!(error instanceof VelaError) || error.status !== 503 || error.detail.code !== 'preparing' || retries >= 30) return;
  const header = error.retryAfter?.trim() ?? '';
  const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - now) / 1000;
  const hinted = error.detail.retry.afterSeconds;
  const delay = Math.max(1, Number.isFinite(seconds) ? seconds : (hinted ?? 2));
  if (delay <= 60) return Math.ceil(delay * 1000);
}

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
