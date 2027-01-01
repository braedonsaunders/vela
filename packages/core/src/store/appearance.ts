// The server's appearance: its default skin, whether the owner forces it, and the skin documents
// it offers (its own, then the release's built-ins it does not replace). Followed live through
// the viewer's event stream when the server has one. A server without an appearance of its own
// uses the local built-in one; nothing is invented for it.
import type * as V from '../wire';
import { hasAppearance, hasEventStream, hasLiveReminders } from '../adapter/capabilities';
import { VelaError } from '../adapter/errors';
import { appearanceModel, builtInDocuments, followAppearance, type AppearanceModel } from '../appearance';
import type { Session } from './session';
import { failed, loading, ready, type Loadable, type StateBox } from './state';
import type { VelaState } from './index';
import { closeGuideUpdateStream, receiveGuideUpdate } from '../live/guide';
import { LineupInterest } from './lineup-interest';
import type { Reminders } from './reminders';

const LOCAL: V.Appearance = { revision: 0, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] };
const FOLLOW_RETRY_CAP_MS = 60_000;
/** How long a finished read still answers callers that ask again while the app starts. */
const APPEARANCE_REUSE_MS = 3000;

/** An unchanged appearance keeps its identity, so a refresh (returning to the app, coming back
 * online) does not re-resolve the skin and replay the page's entrance. */
export function settled(previous: AppearanceModel | undefined, next: AppearanceModel): AppearanceModel {
  return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

/** A background refresh of a settled appearance is invisible until it finds a real change. */
export function refreshing(current: Loadable<AppearanceModel>): Loadable<AppearanceModel> {
  return current.load === 'ready' && current.value ? current : loading(current);
}

/** Keep the whole ready slice when its value settled to the one already on show. */
export function refreshed(current: Loadable<AppearanceModel>, next: AppearanceModel): Loadable<AppearanceModel> {
  const value = settled(current.value, next);
  return current.load === 'ready' && current.value === value && !current.error ? current : ready(value);
}

function missing(error: unknown): boolean {
  if (!(error instanceof VelaError)) return false;
  return error.status === 404 || error.detail.code === 'feature_unavailable' || error.detail.code === 'unsupported';
}

/** Retry a failed GET once if the transport failed or a gateway could not reach the server. */
function retryAppearance(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && error.name === 'AbortError') ||
    (error instanceof VelaError && [502, 503, 504].includes(error.status) && error.detail.retry.allowed !== false);
}

export class Appearance {
  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly rendererVersion: number,
    /** The app's own page, which serves the release's built-in skins (/vela/skins/). Natively
     * there is none, and the built-ins come from the selected Ether server. */
    private readonly appOrigin?: string,
    private readonly waitForFollow = waitForEvents,
    private readonly reminders?: Reminders,
    private readonly onConnected?: () => void,
  ) {
    session.onReset(() => {
      this.follower?.abort();
      this.lineupInterest.reset();
      this.lineupRevision = undefined;
      void this.load();
    });
  }

  private get origin(): string {
    return this.session.hasServer() ? this.session.selected().record.origin : this.appOrigin ?? '';
  }

  /** Where the built-in skins live: the app's own page, else the selected server. */
  private get builtInOrigin(): string {
    return this.appOrigin ?? this.origin;
  }

  private catalog?: { documents: V.SkinDocumentRef[]; origin: string };
  private shownEpoch?: number;
  private reading?: { key: string; at: number; done: boolean; controller: AbortController; promise: Promise<void> };

  cancelLoad(): void {
    const reading = this.reading;
    if (!reading || reading.done) return;
    this.reading = undefined;
    reading.controller.abort();
  }

  /** Read the selected server's appearance (or the local one). Callers that ask at once while the
   * app starts (start, the host, a session reset) share one read; a later call reads again. */
  load(): Promise<void> {
    const key = `${this.session.epoch}|${this.origin}`;
    const now = Date.now();
    const last = this.reading;
    if (last && last.key === key && (!last.done || (
      this.box.get().appearance.load === 'ready' && now - last.at < APPEARANCE_REUSE_MS
    ))) return last.promise;
    this.cancelLoad();
    const entry = { key, at: now, done: false, controller: new AbortController(), promise: Promise.resolve() };
    entry.promise = this.read(entry.controller.signal).finally(() => { entry.done = true; entry.at = Date.now(); });
    this.reading = entry;
    return entry.promise;
  }

  private async read(signal: AbortSignal): Promise<void> {
    const epoch = this.session.epoch;
    this.box.update('appearance', refreshing);
    try {
      const adapter = this.session.hasServer() ? this.session.selected().adapter : undefined;
      let appearance = LOCAL;
      if (adapter && hasAppearance(adapter)) {
        for (let attempt = 0; ; attempt++) {
          try {
            appearance = await adapter.appearance(signal);
            break;
          } catch (error) {
            if (missing(error)) break;
            if (attempt > 0 || signal.aborted || epoch !== this.session.epoch || !retryAppearance(error)) throw error;
          }
        }
      }
      if (signal.aborted || epoch !== this.session.epoch) return;
      const builtIns = await builtInDocuments(this.builtInOrigin, this.rendererVersion);
      if (signal.aborted || epoch !== this.session.epoch) return;
      this.catalog = { documents: builtIns, origin: this.builtInOrigin };
      const model = appearanceModel(appearance, this.origin, builtIns, this.builtInOrigin);
      this.show(model, epoch);
    } catch (error) {
      if (!signal.aborted && epoch === this.session.epoch) this.box.update('appearance', appearance => failed(error, appearance));
    }
  }

  /** The stream opens by repeating the revision a finished read already shows: only a newer one is
   * news. A read replaces an equal one, having the built-in skins the stream may not know yet. */
  private show(model: AppearanceModel, epoch: number, streamed = false): void {
    const sameScope = this.shownEpoch === epoch;
    this.shownEpoch = epoch;
    this.box.update('appearance', current => {
      const shown = sameScope ? current.value?.revision : undefined;
      if (shown !== undefined && (model.revision < shown || streamed && model.revision === shown && current.load === 'ready')) return current;
      return refreshed(current, model);
    });
  }

  private follower?: AbortController;
  private following?: Promise<void>;
  private connection?: AbortController;
  private readonly lineupInterest = new LineupInterest(() => this.connection?.abort());

  private lineupRevision?: { scope: string; revision: string };
  private readonly lineupListeners = new Set<() => void>();

  /** A visible channel consumer can opt the shared stream into lineup events. */
  watchLineup(changed?: () => void): () => void {
    const release = this.lineupInterest.acquire();
    if (changed) {
      this.lineupListeners.add(changed);
      if (this.lineupRevision) changed();
    }
    return () => {
      if (changed) this.lineupListeners.delete(changed);
      release();
    };
  }

  /** One foreground owner, with appearance and lineup handlers on the same connection. */
  follow(): () => void {
    this.follower?.abort();
    const owner = this.follower = new AbortController();
    const epoch = this.session.epoch;
    const current = () => !owner.signal.aborted && epoch === this.session.epoch;
    const loop = async () => {
      let failures = 0;
      let afterLoss = false;
      while (current()) {
        const connection = this.connection = new AbortController();
        let lineupScope: string | undefined;
        let followsReminders = false;
        const disconnect = () => {
          if (lineupScope !== undefined) closeGuideUpdateStream(lineupScope);
          lineupScope = undefined;
          if (followsReminders) this.reminders?.disconnected();
          followsReminders = false;
        };
        const stop = () => connection.abort();
        connection.signal.addEventListener('abort', disconnect, { once: true });
        owner.signal.addEventListener('abort', stop, { once: true });
        let receivedOptInFrame = false;
        try {
          try {
            const selected = await this.session.ready();
            if (!current() || connection.signal.aborted) continue;
            const { adapter, record } = selected;
            if (!hasEventStream(adapter)) return;
            const lineup = record.kind === 'ether' && this.lineupInterest.enabled;
            if (record.kind === 'ether' && this.reminders && hasLiveReminders(adapter)) {
              await this.session.knowFeatures(adapter);
              if (!current() || connection.signal.aborted) continue;
              followsReminders = this.session.features?.liveReminders?.available === true;
            }
            if (!lineup && !followsReminders && !hasAppearance(adapter)) return;
            const tokens = lineup ? await this.session.tokens(selected) : undefined;
            if (!current() || connection.signal.aborted) continue;
            const scope = `${record.id}|${tokens?.viewer.id ?? ''}`;
            const floor = this.shownEpoch === epoch ? this.box.get().appearance.value?.revision ?? 0 : 0;
            let connected = false;
            const open = (onEvent: Parameters<typeof adapter.streamViewerEvents>[0]) =>
              adapter.streamViewerEvents(event => {
                if (current() && !connection.signal.aborted && !connected) {
                  connected = true;
                  this.onConnected?.();
                }
                onEvent(event);
              }, connection.signal, lineup, followsReminders);
            await followAppearance(record.origin, open, floor,
              model => {
                if (!current() || connection.signal.aborted) return;
                failures = 0;
                receivedOptInFrame ||= lineup;
                if (hasAppearance(adapter)) this.show(model, epoch, true);
              },
              () => this.catalog?.origin === this.builtInOrigin ? this.catalog : { documents: [], origin: this.builtInOrigin },
              lineup ? (event, snapshot) => {
                if (!current() || connection.signal.aborted) return;
                lineupScope = scope;
                receivedOptInFrame = true;
                failures = 0;
                receiveGuideUpdate(scope, event, snapshot, snapshot && !afterLoss);
                const previous = this.lineupRevision;
                this.lineupRevision = { scope, revision: event.channelsRevision };
                if (previous?.scope !== scope || previous.revision !== event.channelsRevision) {
                  for (const listener of this.lineupListeners) listener();
                }
              } : undefined,
              followsReminders ? snapshot => {
                if (!current() || connection.signal.aborted) return;
                failures = 0;
                this.reminders?.receive(snapshot);
              } : undefined);
          } catch (error) {
            if (connection.signal.aborted) continue;
            if (!current() || error instanceof VelaError && [401, 403, 404].includes(error.status)) return;
          } finally {
            disconnect();
            connection.signal.removeEventListener('abort', disconnect);
          }
          if (current() && !connection.signal.aborted) {
            afterLoss ||= receivedOptInFrame;
            const cap = Math.min(FOLLOW_RETRY_CAP_MS, 2000 * 2 ** failures++);
            await this.waitForFollow(cap * (0.5 + Math.random() * 0.5), connection.signal);
          }
        } finally {
          owner.signal.removeEventListener('abort', stop);
          if (this.connection === connection) this.connection = undefined;
          if (connection.signal.aborted) { failures = 0; afterLoss = false; }
        }
      }
    };
    // Cleanup and re-entry can happen in the same app state transition.
    // Start only once the previous transport has released its response body.
    this.following = (this.following ?? Promise.resolve()).then(loop);
    return () => owner.abort();
  }

  /** Credentials are returned only for this server's appearance assets. */
  async assetHeaders(url: string): Promise<Record<string, string>> {
    const parsed = new URL(url, `${this.origin}/`);
    if (parsed.origin !== this.origin || !parsed.pathname.startsWith('/vela/v0/appearance/') || parsed.search || parsed.hash) return {};
    const tokens = await this.session.selected().credentials.get();
    return tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {};
  }

  /**
   * A skin document as the server serves it, unresolved: a built-in under /vela/skins/, or the
   * server's own under its appearance tree. Anything else is refused.
   */
  async document(url: string): Promise<unknown> {
    const parsed = new URL(url, `${this.origin}/`);
    if (parsed.origin !== this.origin && parsed.origin !== this.builtInOrigin) throw new Error('Foreign skin origin');
    const path = parsed.pathname;
    if (path.startsWith('/vela/skins/') && path.endsWith('/document.json')) {
      const url = `${this.builtInOrigin}${path}`;
      const decode = async (response: Response) => {
        if (!response.ok) throw new Error(`Built-in skin document ${path}: ${response.status}`);
        const value = await response.json();
        if (value?.schema !== 1) throw new SyntaxError('Unreadable skin document');
        return value;
      };
      const response = await fetch(url);
      if (!response.ok) return decode(response);
      try { return await decode(response); } catch {
        return decode(await fetch(url, { cache: 'reload' }));
      }
    }
    if (!path.startsWith('/vela/v0/appearance/skins/')) throw new Error('Skin document outside the appearance tree');
    const adapter = this.session.selected().adapter;
    if (!hasAppearance(adapter)) throw new Error('This server publishes no skin documents');
    return adapter.skinDocument(path.slice('/vela/v0'.length));
  }
}

function waitForEvents(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}
