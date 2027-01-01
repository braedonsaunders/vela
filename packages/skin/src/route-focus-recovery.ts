type Schedule = (delay: number, check: () => void) => () => void;

/** Check after mount and again, settled, after an outgoing scene has left the native hierarchy. */
export function checkRouteFocusOnEntry(active: boolean, transitionMs: number, schedule: Schedule, check: (settled: boolean) => void) {
  if (!active) return;
  const cancelFirst = schedule(0, () => check(transitionMs <= 0));
  const cancelSettled = transitionMs > 0 ? schedule(transitionMs, () => check(true)) : undefined;
  return () => {
    cancelFirst();
    cancelSettled?.();
  };
}
