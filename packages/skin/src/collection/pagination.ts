const retryDelay = 1500;

/** A settled failure can retry on fresh edge input, never on a passive range report. */
export class CollectionPageRequests {
  private readonly attempts = new Map<string, { loaded: number; at: number }>();

  take(lane: string, loaded: number, edge: boolean, now: number): boolean {
    const previous = this.attempts.get(lane);
    if (previous?.loaded === loaded && (!edge || now - previous.at < retryDelay)) return false;
    this.attempts.set(lane, { loaded, at: now });
    return true;
  }
}
