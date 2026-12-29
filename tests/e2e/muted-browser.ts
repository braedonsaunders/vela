import { RENDERER_VERSION } from '../../packages/skin/src/resolve/version';
import { surfaceOf, web, type WebOptions } from '@e2e-dev/web';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';

const surfaces = new Set<NonNullable<ReturnType<typeof surfaceOf>>>();

/** Use Playwright for context-wide controls the e2e browser fixture doesn't expose. */
export function runningBrowserPage(origin: string) {
  for (const surface of surfaces) {
    try {
      if (new URL(surface.page().url()).origin === origin) return surface.page();
    } catch {
      // This engine has no active page in the current worker.
    }
  }
  throw new Error('No active browser context for the mock app');
}

export function mutePageMedia() {
  const media = HTMLMediaElement.prototype;
  const muted = Object.getOwnPropertyDescriptor(media, 'muted');
  const volume = Object.getOwnPropertyDescriptor(media, 'volume');
  // Mock specs can observe the real mute state while the volume remains physically zero.
  const reportMute = () => Reflect.get(globalThis, Symbol.for('vela.e2e.reportMediaMute')) === true;
  const requestedVolume = new WeakMap<HTMLMediaElement, number>();
  Object.defineProperty(media, 'muted', {
    configurable: true,
    get() { return reportMute() ? muted?.get?.call(this) : true; },
    set(value) { muted?.set?.call(this, reportMute() ? value : true); },
  });
  const play = media.play;
  media.play = function () {
    if (!reportMute()) this.muted = true;
    volume?.set?.call(this, 0);
    return play.call(this);
  };
  Object.defineProperty(media, 'volume', {
    configurable: true,
    get() { return reportMute() ? requestedVolume.get(this) ?? 1 : 0; },
    set(value) { requestedVolume.set(this, value); volume?.set?.call(this, 0); },
  });
}

function observeWindowFocus() {
  // Store only browser state. This runs in the lab too, so exclude text, URLs,
  // input values and keys typed by the viewer.
  const history: { event: string; at: number; focused: boolean; visibility: DocumentVisibilityState }[] = [];
  const record = (event: string) => {
    history.push({ event, at: Math.round(performance.now()), focused: document.hasFocus(), visibility: document.visibilityState });
    if (history.length > 32) history.shift();
  };
  Reflect.set(globalThis, Symbol.for('vela.e2e.windowFocus'), history);
  for (const event of ['focus', 'blur', 'pageshow', 'pagehide']) {
    window.addEventListener(event, () => record(event));
  }
  document.addEventListener('visibilitychange', () => record('visibilitychange'));
  record('init');
}

export function mutedBrowser(browser: 'chromium' | 'firefox' | 'webkit', options: {
  allowSoftwareVisualizer?: boolean;
  disableWebGpu?: boolean;
  headersAtProxy?: boolean;
  connect?: WebOptions['connect'];
} = {}) {
  const tracingEnabled = process.env.VELA_E2E_PLAYWRIGHT_TRACE === '1';
  const engine = web({
    browser,
    connect: options.connect,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    ...(options.allowSoftwareVisualizer ? { locale: 'en-US' } : {}),
    // @e2e-dev/web sets Playwright's serviceWorkers: 'block' when headers are
    // configured. Keep intercepted requests deterministic in the default context.
    ...(options.headersAtProxy ? {} : {
      headers: { 'X-Vela-Language': 'en', 'X-Vela-Screen-Renderer': String(RENDERER_VERSION) },
    }),
    initScripts: [mutePageMedia, ...(options.disableWebGpu ? [() => {
      Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
    }] : []), ...(tracingEnabled ? [observeWindowFocus] : []), ...(options.allowSoftwareVisualizer ? [() => {
      // Headless CI exposes WebGL through a software adapter. Exercise the actual scene renderer,
      // picker, persistence and fallback, but do not treat its frame timings as production data.
      const getContext = HTMLCanvasElement.prototype.getContext;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        writable: true,
        value(this: HTMLCanvasElement, id: string, attributes?: WebGLContextAttributes) {
          return Reflect.apply(getContext, this, [id, id === 'webgl2'
            ? { ...attributes, failIfMajorPerformanceCaveat: false } : attributes]);
        },
      });
      const context = globalThis.WebGL2RenderingContext;
      if (!context) return;
      // The visualizer uses this fence only to benchmark its first frame.
      // Keep drawing real frames without applying the device budget to a shared runner.
      context.prototype.fenceSync = () => null;
      const getParameter = context.prototype.getParameter;
      context.prototype.getParameter = function(parameter: number) {
        const debug = this.getExtension('WEBGL_debug_renderer_info');
        if (debug && parameter === debug.UNMASKED_RENDERER_WEBGL) return 'Vela e2e WebGL adapter';
        return getParameter.call(this, parameter);
      };
    }] : [])],
  });
  const surface = surfaceOf(engine);
  if (surface) surfaces.add(surface);
  if (!surface || !tracingEnabled) return engine;

  return traceBrowserAttempts(engine, () => surface.context().tracing, () =>
    // Playwright records the result in the action timeline, even with snapshots off.
    surface.page().evaluate(() => ({
      windowFocusHistory: Reflect.get(globalThis, Symbol.for('vela.e2e.windowFocus')),
      focused: document.hasFocus(),
      visibility: document.visibilityState,
      activeTag: document.activeElement?.tagName,
      focusVisible: document.activeElement?.matches(':focus-visible'),
    })));
}

export function traceBrowserAttempts(
  engine: ReturnType<typeof web>,
  getTracing: () => Pick<ReturnType<NonNullable<ReturnType<typeof surfaceOf>>['context']>['tracing'], 'start' | 'stop'>,
  captureFailureFocus?: () => Promise<unknown>,
): ReturnType<typeof web> {
  type Attempt = {
    directory: string;
    trace?: ReturnType<typeof getTracing>;
    segments: string[];
    retain: boolean;
  };
  let attempt: Attempt | undefined;
  const startTrace = async (active: Attempt) => {
    try {
      const tracing = getTracing();
      // The runner captures the screen separately on failure.
      await tracing.start({ screenshots: false, snapshots: false, sources: false });
      active.trace = tracing;
    } catch {
      // Diagnostics must not change the attempt result.
    }
  };
  const stopTrace = async (active: Attempt, save: boolean) => {
    const tracing = active.trace;
    if (!tracing) return;
    active.trace = undefined;
    const path = save ? join(active.directory, `playwright-${active.segments.length + 1}.zip`) : undefined;
    if (path) active.segments.push(path);
    try { await tracing.stop(path ? { path } : undefined); }
    catch { /* The browser or context can already be gone after a failed attempt. */ }
  };
  const traceReplacement = <Args extends unknown[], Result>(replace: (...args: Args) => Promise<Result>) =>
    async (...args: Args) => {
      const active = attempt;
      if (active) await stopTrace(active, true);
      try { return await replace(...args); }
      finally { if (active && attempt === active) await startTrace(active); }
    };
  const { observe } = engine;
  const traced: typeof engine = {
    ...engine,
    async startAttempt(context) {
      const active: Attempt = { directory: context.artifactsDir, segments: [], retain: false };
      attempt = active;
      // Use the Playwright action trace here. The runner's per-action screen
      // capture adds an awaited DOM scan to every input. Its failure
      // observation and explicit screenshots still use the normal engine APIs.
      await engine.startAttempt?.({ ...context, screen: undefined });
      await startTrace(active);
    },
    async endAttempt(context) {
      const active = attempt;
      attempt = undefined;
      try {
        if (active) {
          await stopTrace(active, active.retain);
          if (!active.retain) await Promise.allSettled(active.segments.map(path => rm(path, { force: true })));
        }
      } finally {
        await engine.endAttempt?.(context);
      }
    },
    ...(observe ? {
      async observe(operation, options) {
        const active = attempt;
        const { signal } = operation;
        // e2e's failure observation uses AbortSignal.timeout. If it consumes that budget,
        // the runner skips the reserved failure screenshot.
        const onAbort = () => {
          const reason = signal.reason;
          // The engine protocol can decode the timeout as a plain Error with its original stack.
          if (active && (reason?.name === 'TimeoutError' ||
              (reason instanceof Error && reason.stack?.startsWith('TimeoutError:')))) active.retain = true;
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
        try { return await observe(operation, options); }
        finally { signal.removeEventListener('abort', onAbort); }
      },
    } : {}),
    ...(engine.artifacts ? {
      artifacts: {
        ...engine.artifacts,
        async screenshot(label, operation) {
          // e2e requests the reserved failure screenshot before teardown.
          if (label === 'failure' && attempt) {
            attempt.retain = true;
            try { await captureFailureFocus?.(); }
            catch { /* The page may already have closed. */ }
          }
          return engine.artifacts!.screenshot(label, operation);
        },
      },
    } : {}),
    session: { ...engine.session, ...(engine.session?.reset ? { reset: traceReplacement(engine.session.reset) } : {}) },
    ...(engine.state ? { state: { ...engine.state, restore: traceReplacement(engine.state.restore) } } : {}),
  };
  return traced;
}
