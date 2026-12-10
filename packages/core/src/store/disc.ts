import type { Connection } from '../adapter/connection';
import { hasDiscMenus, type DiscMenus, type UnloadRequest } from '../adapter/capabilities';
import { VelaError } from '../adapter/errors';
import { serverWait } from '../adapter/ether/transport';
import { discPreparationMs, preflightDiscStream } from '../disc/stream-preflight';
import { nextButton } from '../disc/scene';
import type { DiscInput, DiscKey, DiscSession, DiscSessionRequest, DiscState, ProtocolError, Sprite } from '../wire';
import type { VelaState } from './index';
import type { Session } from './session';
import { msg } from '../i18n';
import type { StateBox } from './state';

export interface DiscStoreState {
  status: 'idle' | 'starting' | 'active' | 'error';
  session?: DiscSession;
  focus?: string;
  streamAttempt?: number;
  featureFailure?: boolean;
  retryAllowed?: boolean;
  error?: string;
}

export type DiscOpenOptions = Pick<DiscSessionRequest, 'start' | 'versionId' | 'language'>
  & Partial<Pick<DiscSessionRequest, 'viewport' | 'pointer'>>;
type Intent<T = DiscInput> = T extends DiscInput ? Omit<T, 'idempotencyKey' | 'revision'> : never;

type MenuStep = { scene: string; intent: Extract<Intent, { action: 'select' | 'activate' }> };
interface MenuReturn { scene: string; button: string; steps: MenuStep[] }

interface Run {
  connection: Connection;
  options: DiscOpenOptions;
  menuPaths: Map<string, MenuStep[]>;
  menuReturn?: MenuReturn;
  menuInput?: MenuStep;
  menuExitRequested?: boolean;
  ended?: boolean;
  abort: AbortController;
  api?: DiscMenus;
  id?: string;
  closeKey?: string;
  creation?: Promise<DiscSession>;
  writes: Promise<void>;
  playbackId?: string;
  stream?: StreamAttempt;
  focus?: { scene: string; button: string };
}

interface StreamAttempt {
  key: string;
  id: number;
  abort: AbortController;
  ready: boolean;
  retried: boolean;
}

const menuReturnMs = 5000;
const streamedMenuReturnMs = 25_000;
const capacityWaitMs = 5000;

export const initialDisc: DiscStoreState = { status: 'idle' };

export class Disc {
  private run?: Run;
  private streamSequence = 0;
  private cleanup?: { connection: Connection; done: Promise<void>; unload(): UnloadRequest | null };

  constructor(private readonly box: StateBox<VelaState>, private readonly session: Session) {
    session.onReset(() => { void this.close(); });
    session.beforeEndSession = connection => this.closeFor(connection);
  }

  async open(titleId: string, options: DiscOpenOptions): Promise<void> {
    const previous = this.close();
    let connection: Connection;
    try {
      connection = this.session.selected();
    } catch {
      this.fail('ui.discSignIn');
      return;
    }
    const run: Run = { connection, options, menuPaths: new Map(), abort: new AbortController(), writes: Promise.resolve() };
    this.run = run;
    const opening = previous.then(() => this.start(run, titleId, options));
    this.box.update('disc', () => ({ status: 'starting' }));
    await opening;
  }

  private async start(run: Run, titleId: string, options: DiscOpenOptions): Promise<void> {
    if (this.run !== run) return;
    try {
      const { adapter } = await this.session.ready();
      if (this.run !== run) return;
      await this.session.knowFeatures(adapter);
      if (this.run !== run) return;
      if (!hasDiscMenus(adapter, this.session.features?.discMenus)) {
        void this.close();
        this.fail('ui.discUnavailable');
        return;
      }
      await this.session.negotiate(adapter);
      if (this.run !== run) return;
      run.api = adapter;
      const request = {
        viewport: { width: 1920, height: 1080 }, pointer: false, ...options,
        idempotencyKey: this.session.key(), titleId,
      };
      // Keep the create request alive when closing, so a late reply still gives us an ID to delete.
      const create = () => run.creation = timed(signal => adapter.openDiscSession(request, signal), 90_000);
      const answer = await create().catch(async error => {
        if (!(error instanceof VelaError) || error.status !== 503 || error.detail.code !== 'disc_session_capacity'
          || error.detail.retry?.allowed === false) throw error;
        const delay = serverWait(error) || capacityWaitMs;
        if (delay > capacityWaitMs) throw error;
        await wait(delay, run.abort.signal);
        if (this.run !== run) throw error;
        return create();
      });
      run.id = answer.id;
      if (this.run !== run) return;
      this.accept(run, answer);
      if (this.run === run) void this.poll(run, adapter, answer.id);
    } catch (error) {
      if (this.run === run) {
        void this.close();
        if (error instanceof VelaError && error.status === 409 && error.detail.code === 'disc_session_viewer_limit') {
          this.box.update('disc', () => ({ status: 'error', retryAllowed: false,
            error: error.detail.message.trim() || msg('ui.discMenuViewerLimit') }));
        } else this.fail(discErrorKey(error));
      }
    }
  }

  private async poll(run: Run, api: DiscMenus, id: string): Promise<void> {
    // Bound each long poll independently. The server decides when preparation ends.
    let failures = 0;
    while (this.run === run) {
      const after = this.box.get().disc.session?.revision;
      if (after === undefined) return;
      try {
        const answer = await timed(signal => api.discSessionState(id, after, signal), 25_000, run.abort.signal);
        if (this.run !== run) return;
        this.accept(run, answer);
        failures = 0;
      } catch (error) {
        if (this.run !== run) return;
        if (error instanceof VelaError && [401, 403, 404, 410].includes(error.status)) {
          void this.close();
          this.fail(discErrorKey(error));
          return;
        }
        const delay = Math.max(Math.min(500 * 2 ** failures++, 8000), serverWait(error));
        await wait(delay, run.abort.signal);
      }
    }
  }

  private fail(key: string): void {
    this.box.update('disc', () => ({ status: 'error', error: msg(key) }));
  }

  private accept(run: Run, answer: DiscSession): void {
    const current = this.box.get().disc.session;
    if (answer.id !== run.id || (current && answer.revision <= current.revision)) return;
    if (answer.state.mode === 'ended') {
      run.ended = true;
      const unexpected = current?.state.mode === 'stream' && !run.menuExitRequested;
      void this.close();
      const message = answer.state.message?.trim();
      if (answer.state.reason === 'error') {
        const reason = discProblemKey(answer.state.error);
        if (reason !== 'ui.discOpenFailed') this.fail(reason);
        else this.failSessionEnd(message);
      } else if (unexpected) this.failSessionEnd(message);
      return;
    }
    if (answer.state.preparing || answer.state.mode !== 'stream') {
      run.stream?.abort.abort();
      run.stream = undefined;
    }
    if (answer.state.preparing) {
      this.box.update('disc', () => ({ status: 'starting', session: answer }));
      return;
    }
    const state = resolveState(run.connection, answer.state);
    const scene = state.mode === 'scene' ? state.scene : undefined;
    if (state.mode === 'play') run.playbackId = state.plan.sessionId;
    else if (!scene?.overlay) run.playbackId = undefined;
    if (state.mode === 'stream') {
      const { plan } = state.stream;
      const url = plan.paths.find(path => path.id === plan.selectedPathId)?.url;
      const key = JSON.stringify([plan.sessionId, plan.sourceGeneration, plan.selectedPathId, url]);
      if (!url) {
        this.failStream('ui.discMenuNoStream');
      } else if (run.stream?.key !== key) {
        this.prepareStream(run, { ...answer, state }, url, key, false);
      } else {
        this.box.update('disc', disc => ({ ...disc, session: { ...answer, state } }));
      }
      return;
    }
    if (scene && !scene.overlay && run.menuPaths.size === 0) run.menuPaths.set(scene.id, []);
    const input = run.menuInput;
    if (input) {
      const steps = run.menuPaths.get(input.scene);
      if (state.mode === 'play') {
        if (steps) run.menuReturn = { scene: input.scene, steps, button: input.intent.button };
        run.menuInput = undefined;
      } else if (scene && scene.id !== input.scene) {
        if (steps && !scene.overlay && !run.menuPaths.has(scene.id)) run.menuPaths.set(scene.id, [...steps, input]);
        run.menuInput = undefined;
      }
    }
    const pendingFocus = run.focus;
    const focus = pendingFocus && scene?.id === pendingFocus.scene
      && scene.buttons.some(button => button.id === pendingFocus.button && !button.disabled)
      ? pendingFocus.button : scene?.focus;
    this.box.update('disc', () => ({ status: 'active', session: { ...answer, state }, focus }));
  }

  private failSessionEnd(message?: string): void {
    this.box.update('disc', () => ({ status: 'error', error: message || msg('ui.discMenuServerEnded') }));
  }

  private prepareStream(run: Run, session: DiscSession, url: string, key: string, retried: boolean): void {
    run.stream?.abort.abort();
    const attempt = { key, id: ++this.streamSequence, abort: new AbortController(), ready: false, retried };
    run.stream = attempt;
    this.box.update('disc', () => ({ status: 'starting', session }));
    void timed(signal => preflightDiscStream(url, signal), discPreparationMs, attempt.abort.signal).then(() => {
      if (this.run !== run || run.stream !== attempt) return;
      attempt.ready = true;
      this.box.update('disc', disc => ({ ...disc, status: 'active', streamAttempt: attempt.id }));
    }, error => {
      if (this.run === run && run.stream === attempt) {
        this.failStream(error instanceof DOMException && error.name === 'TimeoutError'
          ? 'ui.discOpenTimeout' : 'ui.discMenuStreamUnavailable');
      }
    });
  }

  streamFailed(id: number, reason: 'playback' | 'timeout' = 'playback'): void {
    const run = this.run;
    const attempt = run?.stream;
    const { session } = this.box.get().disc;
    if (!run || !attempt?.ready || attempt.id !== id || session?.state.mode !== 'stream') return;
    const { plan } = session.state.stream;
    const url = plan.paths.find(path => path.id === plan.selectedPathId)?.url;
    if (attempt.retried || !url) this.failStream(reason === 'timeout' ? 'ui.discMenuNoPicture' : 'ui.discMenuCannotPlay');
    else this.prepareStream(run, session, url, attempt.key, true);
  }

  featureFailed(sessionId: string): void {
    const run = this.run;
    if (!run || run.playbackId !== sessionId) return;
    // The server can close the feature while a menu input is still on its way back.
    void run.writes.then(async () => {
      if (this.run !== run || run.playbackId !== sessionId) return;
      // A VM-driven change can retire the feature before the state poll delivers its reply.
      const { api, id } = run;
      if (api && id) {
        const latest = await timed(signal => api.discSessionState(id, 0, signal), 3000, run.abort.signal).catch(() => undefined);
        if (this.run !== run) return;
        if (latest) this.accept(run, latest);
      }
      if (this.run !== run || run.playbackId !== sessionId || this.box.get().disc.session?.state.preparing) return;
      void this.close();
      this.box.update('disc', () => ({ status: 'error', featureFailure: true, error: msg('ui.playbackCouldnTBeStarted') }));
    });
  }

  private failStream(reason: string): void {
    void this.close();
    this.fail(reason);
  }

  select(button: string): void {
    const run = this.run;
    const state = this.box.get().disc.session?.state;
    if (!run || state?.mode !== 'scene' || !applies(state, { action: 'select', button })) return;
    const focus = { scene: state.scene.id, button };
    run.focus = focus;
    this.box.update('disc', disc => ({ ...disc, focus: button }));
    void this.send({ action: 'select', button }, focus, state);
  }

  async activate(button: string): Promise<void> { await this.send({ action: 'activate', button }); }

  async key(key: DiscKey): Promise<void> {
    const { session, focus } = this.box.get().disc;
    if (session?.state.preparing) return;
    if (session?.state.mode === 'scene') {
      if (key === 'ok' && focus !== undefined) return this.activate(focus);
      if (key === 'up' || key === 'down' || key === 'left' || key === 'right') {
        const next = nextButton(session.state.scene, focus, key);
        if (next !== undefined && next !== focus) this.select(next);
        return;
      }
    }
    await this.send({ action: 'key', key });
  }

  /** Restore a feature's originating scene. A disc's Top Menu key may be masked during playback
   * or may take the VM to the root, so reopen at the root and replay confirmed menu navigation. */
  get canReturnToMenu(): boolean { return !!this.run?.playbackId; }

  menuReturnFailed(): void {
    if (this.box.get().disc.status !== 'error') this.failStream('ui.discMenuReturnFailed');
  }

  async returnToMenu(): Promise<boolean> {
    const run = this.run;
    const session = this.box.get().disc.session;
    const state = session?.state;
    if (!run?.playbackId || !session || !state || state.preparing) return false;
    if (run.menuReturn) {
      const { scene, button, steps } = run.menuReturn;
      const opening = this.open(session.titleId, { ...run.options, start: 'topMenu' });
      const reopened = this.run;
      await opening;
      if (!reopened || !await this.waitForMenu(reopened)) return false;
      for (const [index, step] of steps.entries()) {
        const next = this.box.get().disc.session?.state;
        if (this.run !== reopened || next?.mode !== 'scene' || next.scene.id !== step.scene) break;
        const destination = steps[index + 1]?.scene ?? scene;
        if (!await this.send(step.intent) || !await this.waitForMenu(reopened, destination)) break;
      }
      const restored = this.box.get().disc.session?.state;
      if (this.run !== reopened || !restored || restored.preparing) return false;
      if (restored.mode === 'scene' && restored.scene.id === scene) {
        const chosen = restored.scene.buttons.find(candidate => candidate.id === button && !candidate.disabled);
        if (chosen?.autoActivate) {
          // Highlighting an auto-action on return would start the chapter again.
          this.box.update('disc', disc => ({ ...disc, focus: button }));
        } else if (chosen) {
          this.select(button);
        }
      }
      return restored.mode === 'scene' && restored.scene.id === scene;
    }

    if (state.mode === 'scene' && state.scene.overlay) return true;
    if (state.mode !== 'play') return false;
    const bdj = session.format === 'bdj';
    const key = state.menus.top ? 'topMenu' : state.menus.popup ? 'popupMenu' : bdj ? 'back' : undefined;
    if (!key) return false;
    const accepted = await this.send({ action: 'key', key }, undefined, state);
    // Ether suspends the BD-J encoder during feature playback. The still-live VM
    // decides which menu the key opens and resumes the encoder on its own.
    if (!bdj) return accepted && this.waitForMenu(run);
    // The server waits for an authored menu event in its input response. Once
    // that event arrives, wait for the stream probe, without delaying a cold
    // fallback when the VM has stayed in play mode.
    const resumed = this.box.get().disc.session?.state;
    if (accepted && this.run === run && resumed?.mode === 'stream') return this.waitForMenu(run, undefined, true);
    if (accepted && this.run === run && resumed?.mode === 'scene' && !resumed.preparing) return true;
    if (this.run !== run && (this.run || !run.ended || this.box.get().disc.status !== 'idle')) return false;
    const opening = this.open(session.titleId, { ...run.options, start: 'topMenu' });
    const reopened = this.run;
    await opening;
    return !!reopened && this.waitForMenu(reopened, undefined, true);
  }

  private waitForMenu(run: Run, scene?: string, streamOnly = false): Promise<boolean> {
    return new Promise(resolve => {
      const finish = (returned: boolean) => {
        unsubscribe();
        clearTimeout(timer);
        resolve(returned);
      };
      const check = () => {
        const disc = this.box.get().disc;
        const next = disc.session?.state;
        if (this.run !== run || disc.status === 'error') finish(false);
        else if (disc.status === 'active' && next && !next.preparing &&
          (next.mode === 'scene' && !streamOnly && (scene === undefined || next.scene.id === scene) ||
           next.mode === 'stream' && scene === undefined)) finish(true);
      };
      const unsubscribe = this.box.subscribe(check);
      const timer = setTimeout(() => finish(false), streamOnly ? streamedMenuReturnMs : menuReturnMs);
      check();
    });
  }

  async pointer(x: number, y: number, kind: 'move' | 'press'): Promise<void> {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
    await this.send({ action: 'pointer', x, y, kind });
  }

  async playback(event: 'ended' | 'stopped', positionSeconds: number): Promise<boolean> {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return false;
    return this.send({ action: 'playback', event, positionSeconds });
  }

  private send(intent: Intent, focus?: Run['focus'], state = this.box.get().disc.session?.state): Promise<boolean> {
    const run = this.run;
    const { id, api } = run ?? {};
    if (!run || !state || !id || !api || (state.mode === 'stream' && !run.stream?.ready) || !applies(state, intent)) return Promise.resolve(false);
    const playbackId = run.playbackId;
    const buttonInput = intent.action === 'select' || intent.action === 'activate';
    const write = run.writes.then(async () => {
      try {
        let staleRetries = 0;
        while (true) {
          const current = this.box.get().disc.session;
          if (this.run !== run || !current || !applies(current.state, intent)) return false;
          if (current.state.mode === 'stream' && !run.stream?.ready) return false;
          // A popup and the feature beneath it are the same target for a playback event.
          if (intent.action === 'playback') {
            if (!playbackId || playbackId !== run.playbackId) return false;
          } else if ((staleRetries === 0 || !buttonInput) && !samePage(state, current.state)) return false;
          try {
            run.menuInput = (intent.action === 'select' || intent.action === 'activate') &&
              current.state.mode === 'scene' && !current.state.scene.overlay
              ? { scene: current.state.scene.id, intent } : undefined;
            run.menuExitRequested = current.state.mode === 'stream' && intent.action === 'key'
              && (intent.key === 'back' || intent.key === 'stop');
            const answer = await timed(signal => api.discSessionInput(id, {
              ...intent, revision: current.revision, idempotencyKey: this.session.key(),
            }, signal), 10_000, run.abort.signal);
            if (this.run === run) this.accept(run, answer);
            return true;
          } catch (error) {
            if (this.run !== run) return false;
            run.menuInput = undefined;
            const latest = staleSession(error);
            if (!latest || latest.id !== id || staleRetries++ > 0) throw error;
            this.accept(run, latest);
            // A rejected operation was never applied. Re-check its target before retrying with a fresh key.
          }
        }
      } catch {
        if (this.run === run && intent.action !== 'select') {
          this.box.update('disc', disc => ({ ...disc, error: msg('ui.discInputFailed') }));
        }
        return false;
      } finally {
        if (this.run === run && focus && run.focus === focus) {
          run.focus = undefined;
          this.box.update('disc', disc => ({
            ...disc, focus: disc.session?.state.mode === 'scene' ? disc.session.state.scene.focus : undefined,
          }));
        }
      }
    });
    run.writes = write.then(() => {});
    return write;
  }

  private unloadRequest(run: Run): UnloadRequest | null {
    if (!run.id || !run.api?.unloadDiscSession) return null;
    return run.api.unloadDiscSession(run.id, run.closeKey ??= this.session.key());
  }

  closeOnUnload(send: (request: UnloadRequest) => void): void {
    const request = this.run ? this.unloadRequest(this.run) : this.cleanup?.unload();
    if (request) send(request);
  }

  close(): Promise<void> {
    const run = this.run;
    if (!run) {
      if (this.box.get().disc.status !== 'idle') this.box.update('disc', () => initialDisc);
      return this.cleanup?.done ?? Promise.resolve();
    }
    this.run = undefined;
    run.abort.abort();
    run.stream?.abort.abort();
    const previous = this.cleanup?.done;
    const done = (async () => {
      await previous;
      const api = run.api;
      const id = run.id ?? (await run.creation?.catch(() => undefined))?.id;
      if (id && api) {
        await timed(signal => api.closeDiscSession(id, run.closeKey ??= this.session.key(), signal), 5000).catch(() => {});
      }
    })();
    this.cleanup = { connection: run.connection, done, unload: () => this.unloadRequest(run) };
    void done.then(() => { if (this.cleanup?.done === done) this.cleanup = undefined; });
    this.box.update('disc', () => initialDisc);
    return done;
  }

  private closeFor(connection: Connection): Promise<void> {
    if (this.run?.connection === connection) return this.close();
    return this.cleanup?.connection === connection ? this.cleanup.done : Promise.resolve();
  }
}

function discErrorKey(error: unknown): string {
  if (error instanceof Error && (['AbortError', 'TimeoutError'].includes(error.name) ||
    /\baborted\b|\btimed out\b/i.test(error.message))) return 'ui.discOpenTimeout';
  return error instanceof VelaError ? discProblemKey(error.detail, error.status) : 'ui.discOpenFailed';
}

function discProblemKey(problem?: ProtocolError, status?: number): string {
  if (status === 408 || status === 504 || (problem &&
    (/timeout|timed?[_ -]out|abort/i.test(problem.code) || /\baborted\b|\btimed out\b/i.test(problem.message)))) return 'ui.discOpenTimeout';
  if (problem?.code === 'disc_session_capacity') return 'ui.discMenuBusy';
  const detail = (problem as (ProtocolError & { detail?: { reason?: string } }) | undefined)?.detail;
  if (problem?.code === 'feature_unavailable' && detail?.reason === 'menu_resources_missing') {
    return 'ui.discMenuGraphicsMissing';
  }
  if (problem?.code === 'feature_unavailable' && detail?.reason === 'bdj_runtime_missing') {
    return 'ui.discMenuJavaUnavailable';
  }
  if (status === 503 || problem?.class === 'capacity') return 'ui.discMenuServerUnavailable';
  if (status === 401 || problem?.class === 'auth') return 'ui.discSignIn';
  if (status === 403 || problem?.class === 'policy') return 'ui.discForbidden';
  if (status === 404 || status === 410 || problem?.class === 'not-found') return 'ui.discUnavailable';
  return 'ui.discOpenFailed';
}

function staleSession(error: unknown): DiscSession | undefined {
  if (!(error instanceof VelaError) || error.status !== 409 || error.detail.code !== 'stale_revision') return undefined;
  const detail = error.detail as typeof error.detail & { detail?: { session?: DiscSession } };
  const session = detail.detail?.session ?? (detail.details as { session?: DiscSession } | undefined)?.session;
  return session && Number.isSafeInteger(session.revision) && session.state ? session : undefined;
}

function applies(state: DiscState, input: Intent): boolean {
  if (state.preparing) return false;
  switch (input.action) {
    case 'select':
    case 'activate':
      return state.mode === 'scene' && state.scene.buttons.some(button => button.id === input.button && !button.disabled);
    case 'pointer':
      return state.mode === 'stream' && state.stream.pointer && !state.stream.touch?.pointerUnsupported;
    case 'playback':
      return state.mode === 'play' || (state.mode === 'scene' && state.scene.overlay);
    case 'key':
      return state.mode !== 'ended';
  }
}

function samePage(a: DiscState, b: DiscState): boolean {
  if (a.mode === 'scene') return b.mode === 'scene' && a.scene.id === b.scene.id;
  if (a.mode === 'play') return b.mode === 'play' && a.plan.sessionId === b.plan.sessionId;
  if (a.mode === 'stream') return b.mode === 'stream' && a.stream.plan.sessionId === b.stream.plan.sessionId;
  return false;
}

function resolveState(connection: Connection, state: DiscState): DiscState {
  if (state.mode === 'play') return { ...state, plan: connection.plan(state.plan) };
  if (state.mode === 'stream') return { ...state, stream: { ...state.stream, plan: connection.plan(state.stream.plan) } };
  if (state.mode !== 'scene') return state;
  const origin = connection.record.origin;
  const url = (ref: string): string => {
    const parsed = new URL(ref, origin);
    if (parsed.origin !== origin || parsed.username || parsed.password) throw new Error('Disc asset outside the selected server');
    return parsed.href;
  };
  const sprite = (value: Sprite | undefined) => value && { ...value, atlas: url(value.atlas) };
  const { scene } = state;
  const bg = scene.background;
  return { ...state, scene: { ...scene,
    background: bg?.kind === 'video' ? { ...bg, plan: connection.plan(bg.plan), still: bg.still && url(bg.still) }
      : bg && { ...bg, url: url(bg.url) },
    audio: scene.audio && { ...scene.audio, url: url(scene.audio.url) },
    sounds: scene.sounds && Object.fromEntries(Object.entries(scene.sounds).map(([key, ref]) => [key, url(ref)])),
    layers: scene.layers.map(layer => ({ ...layer, sprite: { ...layer.sprite, atlas: url(layer.sprite.atlas) } })),
    buttons: scene.buttons.map(button => ({
      ...button, normal: sprite(button.normal), selected: sprite(button.selected), activated: sprite(button.activated),
    })),
  } };
}

async function timed<T>(work: (signal: AbortSignal) => Promise<T>, timeout: number, parent?: AbortSignal): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(() => controller.abort(new DOMException('Disc request timed out', 'TimeoutError')), timeout);
  parent?.addEventListener('abort', cancel, { once: true });
  try {
    return await work(controller.signal);
  } catch (error) {
    throw controller.signal.reason ?? error;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
  }
}

function wait(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
  });
}
