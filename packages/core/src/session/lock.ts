/**
 * Runs `work` while holding a lock shared by every window of this origin (the Web Locks API), so
 * two tabs of the web app never rotate the same refresh token at once: the second waits, then
 * finds the rotated tokens in shared storage. Where there are no Web Locks (native), it just runs.
 */
export function acrossWindows<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: { request(name: string, run: () => Promise<T>): Promise<T> } } }).navigator?.locks;
  return locks ? locks.request(name, work) : work();
}
