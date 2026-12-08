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
  Object.defineProperty(media, 'muted', {
    configurable: true,
    get() { return true; },
    set() { muted?.set?.call(this, true); },
  });
  const play = media.play;
  media.play = function () {
    this.muted = true;
    return play.call(this);
  };
  Object.defineProperty(media, 'volume', {
    configurable: true,
    get() { return 0; },
    set() { volume?.set?.call(this, 0); },
  });
}

export function mutedBrowser(browser: 'chromium' | 'firefox' | 'webkit', options: {
  allowSoftwareVisualizer?: boolean;
  connect?: WebOptions['connect'];
} = {}) {
  const engine = web({
    browser,
    connect: options.connect,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    // The e2e runner disables service workers whenever it injects headers.
    // The mock proxy supplies the same headers while keeping the worker enabled.
    ...(options.allowSoftwareVisualizer ? { locale: 'en-US' } : {
      headers: { 'X-Vela-Language': 'en', 'X-Vela-Screen-Renderer': String(RENDERER_VERSION) },
    }),
    initScripts: [mutePageMedia, ...(options.allowSoftwareVisualizer ? [() => {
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
  if (!surface || process.env.VELA_E2E_PLAYWRIGHT_TRACE !== '1') return engine;

  return traceBrowserAttempts(engine, () => surface.context().tracing);
}

export function traceBrowserAttempts(
  engine: ReturnType<typeof web>,
  getTracing: () => Pick<ReturnType<NonNullable<ReturnType<typeof surfaceOf>>['context']>['tracing'], 'start' | 'stop'>,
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
      await engine.startAttempt?.(context);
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
        screenshot(label, operation) {
          if (label === 'failure' && attempt) attempt.retain = true;
          return engine.artifacts!.screenshot(label, operation);
        },
      },
    } : {}),
    session: { ...engine.session, ...(engine.session?.reset ? { reset: traceReplacement(engine.session.reset) } : {}) },
    ...(engine.state ? { state: { ...engine.state, restore: traceReplacement(engine.state.restore) } } : {}),
  };
  return traced;
}
