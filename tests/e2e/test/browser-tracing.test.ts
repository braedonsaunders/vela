import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { traceBrowserAttempts } from '../muted-browser';

type Engine = ReturnType<typeof traceBrowserAttempts>;
type Operation = Parameters<NonNullable<Engine['observe']>>[0];

async function attempt(run: (engine: Engine) => Promise<void>, captureFailureFocus?: () => Promise<unknown>) {
  const artifactsDir = await mkdtemp(join(tmpdir(), 'vela-browser-tracing-'));
  const engine = traceBrowserAttempts({
    artifacts: { screenshot: async () => 'failure.png' },
    session: { reset: async () => {} },
    state: { restore: async () => {} },
    observe: () => new Promise(() => {}),
  } as unknown as Engine, () => ({
    async start() { return { async dispose() {}, async [Symbol.asyncDispose]() {} }; },
    async stop(options) { if (options?.path) await writeFile(options.path, 'trace'); },
  }), captureFailureFocus);
  try {
    await engine.startAttempt!({ artifactsDir } as Parameters<NonNullable<Engine['startAttempt']>>[0]);
    await run(engine);
    await engine.endAttempt!({ signal: new AbortController().signal, timeoutMs: 1000 });
    return (await readdir(artifactsDir)).sort();
  } finally {
    await rm(artifactsDir, { recursive: true, force: true });
  }
}

function operation(signal = new AbortController().signal): Operation {
  return { signal, timeoutMs: 5000, runId: 'run', attemptId: 'attempt', origin: 'test' };
}

test('a failure retains the trace from before reset and restore as well as the final segment', async () => {
  expect(await attempt(async engine => {
    await engine.session!.reset!(operation());
    await engine.state!.restore({ format: 'test', version: 1, data: null }, operation());
    await engine.artifacts!.screenshot('failure', operation());
  })).toEqual(['playwright-1.zip', 'playwright-2.zip', 'playwright-3.zip']);
});

test('an aborted failure observation retains traces even when the runner skips the screenshot', async () => {
  const timeout = new DOMException('Evidence budget exhausted', 'TimeoutError');
  // The e2e engine protocol decodes a DOMException as Error while preserving the stack.
  const forwardedTimeout = Object.assign(new Error(timeout.message), { stack: `TimeoutError: ${timeout.message}` });
  for (const reason of [timeout, forwardedTimeout]) {
    expect(await attempt(async engine => {
      const controller = new AbortController();
      void engine.observe!(operation(controller.signal));
      controller.abort(reason);
    })).toEqual(['playwright-1.zip']);
  }
});

test('a failure observation with an expired budget retains the trace', async () => {
  const signal = AbortSignal.abort(new DOMException('Evidence budget exhausted', 'TimeoutError'));
  expect(await attempt(async engine => {
    void engine.observe!(operation(signal));
  })).toEqual(['playwright-1.zip']);
});

test('a passing attempt removes all trace segments despite a reset and a normal screenshot', async () => {
  expect(await attempt(async engine => {
    await engine.session!.reset!(operation());
    await engine.artifacts!.screenshot('passing', operation());
  })).toEqual([]);
});

test('focus diagnostics run only on failure and a closed page still leaves a trace and screenshot', async () => {
  let samples = 0;
  expect(await attempt(async engine => {
    await engine.artifacts!.screenshot('passing', operation());
    expect(samples).toBe(0);
    expect(await engine.artifacts!.screenshot('failure', operation())).toBe('failure.png');
    expect(samples).toBe(1);
  }, async () => {
    samples++;
    throw new Error('Page closed');
  })).toEqual(['playwright-1.zip']);
});
