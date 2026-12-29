/** Debounce opening past the first guide paint and reuse the subscription between nearby visits. */
export class LineupInterest {
  private count = 0;
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  enabled = false;

  constructor(
    private readonly change: () => void,
    // Called through `this`, a browser's own timer functions throw: they only accept the window.
    private readonly set = (run: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(run, ms),
    private readonly clear = (timer?: ReturnType<typeof setTimeout>): void => clearTimeout(timer),
  ) {}

  acquire(): () => void {
    const epoch = this.epoch;
    this.count++;
    this.schedule();
    let released = false;
    return () => {
      if (released || epoch !== this.epoch) return;
      released = true;
      this.count--;
      this.schedule();
    };
  }

  reset(): void {
    this.epoch++;
    this.count = 0;
    this.clear(this.timer);
    this.timer = undefined;
    this.enabled = false;
  }

  private schedule(): void {
    this.clear(this.timer);
    this.timer = undefined;
    const wanted = this.count > 0;
    if (wanted === this.enabled) return;
    this.timer = this.set(() => {
      this.timer = undefined;
      this.enabled = wanted;
      this.change();
    }, wanted ? 300 : 60_000);
  }
}
