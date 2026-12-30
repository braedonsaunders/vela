// The store's state: one immutable snapshot, replaced slice by slice. React reads it through
// useSyncExternalStore (`@vela/core/react`); each slice keeps its identity until it changes, so a
// selector that returns a slice re-renders only when that slice does.
import { msg } from '../i18n';
import { VelaError } from '../adapter/errors';

export type Load = 'idle' | 'loading' | 'ready' | 'failed';
/** `preview-expired`: a Studio preview token Ether no longer honours ("reload from Studio"). */
export type FailureKind = 'not-found' | 'temporary' | 'preview-expired' | 'other';

/** A value read from the server: its load state, the value once read, and why it failed. */
export interface Loadable<T> {
  load: Load;
  value?: T;
  error: string;
  failure?: FailureKind;
  /** The server's refusal code ("unsupported_link") when it gave one. */
  code?: string;
  status?: number;
}

export const idle = <T>(): Loadable<T> => ({ load: 'idle', error: '' });
export const loading = <T>(previous?: Loadable<T>): Loadable<T> => ({ load: 'loading', value: previous?.value, error: '' });
export const ready = <T>(value: T): Loadable<T> => ({ load: 'ready', value, error: '' });
export const failed = <T>(error: unknown, previous?: Loadable<T>, fallback?: string): Loadable<T> => ({
  load: 'failed',
  value: previous?.value,
  error: message(error, fallback),
  failure: previewExpired(error)
    ? 'preview-expired'
    : error instanceof VelaError && (error.status === 404 || error.detail.class === 'not-found')
    ? 'not-found'
    : error instanceof VelaError && (error.status >= 500 || error.detail.class === 'transient' || error.detail.retry.allowed)
      ? 'temporary'
      : 'other',
  ...(error instanceof VelaError ? { status: error.status, ...(error.detail.code ? { code: error.detail.code } : {}) } : {}),
});

/** Ether refused a Studio preview token (401/403 with problem code preview_expired). */
export function previewExpired(error: unknown): boolean {
  return error instanceof VelaError && (error.status === 401 || error.status === 403) && error.detail.code === 'preview_expired';
}

const ENGINE_ERROR = /^(Syntax|Type|Range|Reference|Eval|URI|Aggregate|Abort)Error$/;

/** An error the JavaScript engine, the browser or a native module raised: its text is for the log. */
function technical(error: Error): boolean {
  return ENGINE_ERROR.test(error.name) || (typeof DOMException !== 'undefined' && error instanceof DOMException)
    || typeof (error as { code?: unknown }).code === 'string';
}

/** What a viewer reads about a failure: a server's or Vela's own words, never an engine's. */
export function message(error: unknown, fallback = msg('media.ui.loadFailed')): string {
  if (error instanceof Error && error.message && (error instanceof VelaError || !technical(error))) return error.message;
  console.warn('Vela request failed', error);
  return fallback;
}

type Listener = () => void;

/** Holds one state object and tells subscribers when it is replaced. */
export class StateBox<S extends object> {
  private listeners = new Set<Listener>();

  constructor(private state: S) {}

  get = (): S => this.state;

  /** Replace a coherently updated snapshot and announce it once. */
  replace(next: S): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  /** Update fields against the latest snapshot and announce the change once. */
  updateState(change: (state: S) => S): void {
    this.replace(change(this.state));
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Replace one slice. Nothing is announced when the slice comes back unchanged. */
  update<K extends keyof S>(key: K, change: (slice: S[K]) => S[K]): void {
    const next = change(this.state[key]);
    if (next === this.state[key]) return;
    this.replace({ ...this.state, [key]: next });
  }
}
