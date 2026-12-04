import { expect, test } from 'bun:test';
import { startClientAppRenewal } from '../src/interactive/renewal';

function fixture(ttl = 70_000) {
  let now = 0;
  let planned: { run: () => void; delay: number } | undefined;
  let attempt: { accepted: (expiresAt: string) => void; retry: () => void } | undefined;
  const clock = {
    now: () => now,
    schedule(run: () => void, delay: number) {
      planned = { run, delay };
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    cancel() { planned = undefined; },
  };
  const stop = startClientAppRenewal(new Date(ttl).toISOString(), (accepted, retry) => { attempt = { accepted, retry }; }, clock);
  return {
    stop,
    nextDelay: () => planned?.delay,
    run() {
      const job = planned!;
      planned = undefined;
      now += job.delay;
      job.run();
      return attempt!;
    },
    advance(ms: number) { now += ms; },
  };
}

test('a lost acknowledgement and a rejected renewal both retry against the current ticket', () => {
  const test = fixture();
  expect(test.nextDelay()).toBe(10_000);
  const first = test.run();
  test.advance(15_000);
  first.retry(); // Host command timeout.
  expect(test.nextDelay()).toBe(2_000);
  test.run().retry(); // Player rejection.
  expect(test.nextDelay()).toBe(4_000);
  test.run().accepted(new Date(110_000).toISOString());
  expect(test.nextDelay()).toBe(19_000);
  test.run().retry();
  expect(test.nextDelay()).toBe(2_000);
});

test('renewal retries stop when the acknowledged ticket expires or the player leaves', () => {
  const expired = fixture(2_500);
  const { retry } = expired.run();
  expired.advance(2_000);
  retry();
  expect(expired.nextDelay()).toBeUndefined();
  const closed = fixture();
  closed.run().retry();
  closed.stop();
  expect(closed.nextDelay()).toBeUndefined();
});

test('default renewal timers preserve the browser receiver when scheduling and cancelling', async () => {
  const originalSchedule = globalThis.setTimeout;
  const originalCancel = globalThis.clearTimeout;
  let scheduled = false;
  let cancelled = false;
  const id = 42 as unknown as ReturnType<typeof setTimeout>;
  // Browser timer methods reject being called as a method of an unrelated clock object.
  const checkReceiver = (receiver: unknown) => {
    if (receiver !== undefined && receiver !== globalThis) throw new TypeError('Illegal invocation');
  };
  globalThis.setTimeout = function (this: unknown) {
    checkReceiver(this);
    scheduled = true;
    return id;
  } as unknown as typeof setTimeout;
  globalThis.clearTimeout = function (this: unknown, handle: unknown) {
    checkReceiver(this);
    if (handle === id) cancelled = true;
  } as typeof clearTimeout;
  try {
    // Load a fresh copy so even a clock that caches timer methods is tested.
    const source = '../src/interactive/renewal.ts?browser-timers';
    const { startClientAppRenewal: withBrowserTimers } = await import(source) as typeof import('../src/interactive/renewal');
    const stop = withBrowserTimers(new Date(Date.now() + 90_000).toISOString(), () => {});
    expect(scheduled).toBe(true);
    stop();
    expect(cancelled).toBe(true);
  } finally {
    globalThis.setTimeout = originalSchedule;
    globalThis.clearTimeout = originalCancel;
  }
});
