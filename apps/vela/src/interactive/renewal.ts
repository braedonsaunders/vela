const renewBeforeExpiry = 60_000;
const minimumDelay = 1_000;
const maximumRetry = 15_000;

interface RenewalClock {
  now(): number;
  schedule(run: () => void, delay: number): ReturnType<typeof setTimeout>;
  cancel(timer: ReturnType<typeof setTimeout>): void;
}

const clock: RenewalClock = {
  now: Date.now,
  // Call DOM timers on the global receiver, including inside desktop WebViews.
  schedule: (run, delay) => setTimeout(run, delay),
  cancel: timer => clearTimeout(timer),
};

/** Keep using the last acknowledged ticket until the player accepts a replacement. */
export function startClientAppRenewal(
  expiresAt: string,
  renew: (accepted: (expiresAt: string) => void, retry: () => void) => void,
  time = clock,
): () => void {
  let expires = Date.parse(expiresAt);
  let failures = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const plan = (delay: number) => {
    if (timer !== undefined) time.cancel(timer);
    const remaining = expires - time.now();
    if (stopped || !(remaining > minimumDelay)) return;
    timer = time.schedule(() => {
      timer = undefined;
      if (!stopped && time.now() < expires) renew(accepted, retry);
    }, Math.min(delay, remaining - 1));
  };
  const accepted = (next: string) => {
    expires = Date.parse(next);
    failures = 0;
    plan(Math.max(minimumDelay, expires - time.now() - renewBeforeExpiry));
  };
  const retry = () => plan(Math.min(maximumRetry, 2_000 * 2 ** failures++));
  accepted(expiresAt);
  return () => {
    stopped = true;
    if (timer !== undefined) time.cancel(timer);
  };
}
