import type { ClientLaunch } from './wire';

const asset = /^(?=.{1,64}$)[a-zA-Z\d][\w.-]*\.(?:css|js|mjs|json)$/;
const identifier = /^[a-z][a-z\d_]{0,63}$/;
const ticketPath = /^[a-zA-Z\d._~-]+$/;
const invalid = () => new Error('Invalid client launch');

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function integer(value: unknown, low: number, high: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high;
}

function label(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0 && new TextEncoder().encode(value).length <= 480
    && !/[\x00-\x1f\x7f-\x9f]/.test(value);
}

export function clientLaunchEligible(value: { version?: number } | undefined, hostAvailable: boolean): boolean {
  return hostAvailable && value?.version === 1;
}

/** Holds one unconsumed launch ticket from an explicitly opened title. */
export class ClientLaunchPreparation {
  private pending?: { key: string; controller: AbortController; result: Promise<ClientLaunch | undefined>; claimed: boolean };

  prepare(key: string, request: (signal: AbortSignal) => Promise<ClientLaunch>): (() => void) | undefined {
    if (this.pending?.key === key || this.pending?.claimed) return;
    this.clear();
    const controller = new AbortController();
    const pending = { key, controller, result: request(controller.signal).catch(() => undefined), claimed: false };
    this.pending = pending;
    return () => {
      if (this.pending === pending && !pending.claimed) this.clear();
    };
  }

  clear(): void {
    this.pending?.controller.abort();
    this.pending = undefined;
  }

  claim(key: string): void {
    if (this.pending?.key === key) this.pending.claimed = true;
  }

  async take(key: string, signal?: AbortSignal): Promise<ClientLaunch | undefined> {
    const pending = this.pending;
    if (pending?.key !== key) return;
    this.pending = undefined;
    const abort = () => pending.controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const launch = await pending.result;
      if (launch && launch.prefetchOnly !== true && !signal?.aborted && Date.parse(launch.expiresAt) > Date.now()) return launch;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }
}

/** Only ordinary web origins and Vela's registered Electron origin may embed a player. */
export function clientLaunchOrigin(origin: string): string | undefined {
  if (origin === 'vela-app://app') return origin;
  const url = parseURL(origin);
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin) return origin;
  return undefined;
}

/** Bind both documents to the configured origin, prefix and one expiring credential. */
export function parseClientLaunch(value: unknown, server: string, titleId: string, now = Date.now()): ClientLaunch {
  const launch = record(value);
  if (launch.version !== 1 || launch.titleId !== titleId || !Object.hasOwn(launch, 'payload') ||
      typeof launch.expiresAt !== 'string' || !(Date.parse(launch.expiresAt) > now)) throw invalid();
  if (launch.supportsSuspend !== undefined && launch.supportsSuspend !== true) throw invalid();
  if (launch.prefetchOnly !== undefined && launch.prefetchOnly !== true) throw invalid();

  const base = new URL(server);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw invalid();
  const prefix = base.pathname.replace(/\/$/, '') + '/vela/v0/launch/';
  function scopedPath(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length > 4096 || /[\x00-\x20\\]/.test(raw)) throw invalid();
    const url = parseURL(raw);
    if (!url || url.origin !== base.origin || url.username || url.password || url.hash || url.search ||
        !url.pathname.startsWith(prefix) || /%2f|%5c/i.test(url.pathname)) throw invalid();
    return url.pathname.slice(prefix.length);
  }
  const playerPath = scopedPath(launch.playerUrl);
  const ticket = playerPath.split('/')[0] ?? '';
  if (!ticketPath.test(ticket) || ticket === '.' || ticket === '..' || playerPath !== ticket + '/player/') throw invalid();
  if (launch.companion !== undefined) {
    const companion = record(launch.companion);
    if (!integer(companion.firstSlot, 2, 8) || !integer(companion.lastSlot, companion.firstSlot, 8) ||
        scopedPath(companion.pageUrl) !== ticket + '/companion/index.html' || !Array.isArray(companion.assets) ||
        companion.assets.length > 16 || companion.assets.some(name => typeof name !== 'string' || !asset.test(name)) ||
        new Set(companion.assets).size !== companion.assets.length) throw invalid();
  }
  if (launch.menuActions !== undefined) {
    if (!Array.isArray(launch.menuActions) || launch.menuActions.length > 16) throw invalid();
    const ids = new Set<string>();
    for (const item of launch.menuActions) {
      const action = record(item);
      if (typeof action.id !== 'string' || !identifier.test(action.id) || ids.has(action.id) || !label(action.label) ||
          (action.successLabel !== undefined && !label(action.successLabel))) throw invalid();
      ids.add(action.id);
      if (action.parameter === undefined) continue;
      const parameter = record(action.parameter);
      if (!label(parameter.label) || !integer(parameter.min, -2_147_483_648, 2_147_483_647) ||
          !integer(parameter.max, parameter.min, Math.min(parameter.min + 1000, 2_147_483_647)) ||
          !integer(parameter.default, parameter.min, parameter.max)) throw invalid();
    }
  }
  return value as ClientLaunch;
}

function parseURL(value: string): URL | null {
  try { return new URL(value); } catch { return null; }
}
