/** The opening select can be delivered again after the destination gains focus. */
const SELECT_QUIET_MS = 500;

export function allowsScreenActivation(now: number, openedAt: number, repeatedAt: number): boolean {
  return now - Math.max(openedAt, repeatedAt) >= SELECT_QUIET_MS;
}
