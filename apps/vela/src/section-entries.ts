/** The control each mounted section scene offers as its way in from the header. */
export class SectionEntries<T> {
  private readonly targets = new Map<string, T>();
  private readonly listeners = new Set<() => void>();
  readonly set = (sceneKey: string, target: T | null): void => {
    if (this.get(sceneKey) === target) return;
    if (target === null) this.targets.delete(sceneKey);
    else this.targets.set(sceneKey, target);
    for (const listener of [...this.listeners]) listener();
  };
  get(sceneKey: string): T | null { return this.targets.get(sceneKey) ?? null; }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}
