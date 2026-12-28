// A retained guide and its watch route use different player views for the
// same live session. The next view waits for the previous SDK player to retire.
const disposing = new Map<string, Promise<void>>();

export function vegaDisposalOf(session: string): Promise<void> | undefined {
  return disposing.get(session);
}

export function trackVegaDisposal(session: string, done: Promise<void>): void {
  const previous = disposing.get(session);
  const settled = Promise.allSettled([previous, done]).then(() => {});
  disposing.set(session, settled);
  void settled.then(() => { if (disposing.get(session) === settled) disposing.delete(session); });
}
