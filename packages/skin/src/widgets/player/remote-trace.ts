// Lab remote trace (EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE=1). Input handlers only append an entry;
// the lines are printed once input has been quiet for a moment, so building and logging them stays
// off the press path. Each flush starts with the native clock read between two JavaScript clock reads.
const PREFIX = '[vela-player-remote]';
const QUIET_MS = 400;
const MAX_PENDING = 200;

export const REMOTE_TRACE = process.env.EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE === '1';

type Entry = { src: string; at?: number } & Record<string, unknown>;
const pending: Entry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let nativeClock: (() => number | undefined) | undefined;

/** The host's native trace clock in ms (Apple TV: system uptime), for aligning the two traces. */
export function setRemoteTraceClock(clock: () => number | undefined): void {
  nativeClock = clock;
}

/** Keeps one trace entry, stamped with `performance.now()` unless it carries its own `at`. */
export function traceRemoteEntry(entry: Entry): void {
  if (!REMOTE_TRACE) return;
  if (entry.at === undefined) entry.at = performance.now();
  pending.push(entry);
  if (timer !== undefined) clearTimeout(timer);
  // A full buffer still prints from its own task, never inside the handler that filled it.
  timer = setTimeout(flushRemoteTrace, pending.length >= MAX_PENDING ? 0 : QUIET_MS);
}

export function flushRemoteTrace(): void {
  timer = undefined;
  const entries = pending.splice(0);
  const jsBefore = performance.now();
  const native = nativeClock?.();
  const jsAfter = performance.now();
  if (native !== undefined) console.warn(PREFIX, JSON.stringify({ src: 'js-clock', jsBefore, native, jsAfter }));
  for (const entry of entries) console.warn(PREFIX, JSON.stringify(entry));
}
