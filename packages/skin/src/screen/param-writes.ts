// A page's params live in the route. Keep writes that have been sent but have not
// drawn yet, including their origin, so a default cannot race a viewer's choice.
export type Params = Record<string, string>;

interface Write { value: string; pin?: true }
interface Address { params: Params; pins: string[] }

function sameParams(a: Params, b: Params): boolean {
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([name, value]) => b[name] === value);
}

export class ParamWrites {
  private readonly pending = new Map<string, Write>();
  private readonly sent: Address[] = [];

  pinsFor(params: Params): readonly string[] | undefined {
    return this.sent.findLast(address => sameParams(address.params, params))?.pins;
  }

  drawn(params: Params): void {
    const landed = this.sent.findLastIndex(address => sameParams(address.params, params));
    if (landed < 0) {
      this.pending.clear();
      this.sent.length = 0;
      return;
    }
    this.sent.splice(0, landed + 1);
    for (const [name, write] of this.pending) {
      if ((params[name] ?? '') === write.value) this.pending.delete(name);
    }
  }

  pin(params: Params, name: string, value: string): Params | undefined {
    if (!value || params[name] || this.pending.has(name)) return;
    this.pending.set(name, { value, pin: true });
    return this.address(params);
  }

  next(params: Params, name: string, value: string, clear: readonly string[] = []): Params {
    this.pending.set(name, { value });
    for (const cleared of clear) this.pending.set(cleared, { value: '' });
    return this.address(params);
  }

  private address(params: Params): Params {
    const next = { ...params };
    const pins: string[] = [];
    for (const [name, write] of this.pending) {
      if (write.value) next[name] = write.value;
      else delete next[name];
      if (write.pin) pins.push(name);
    }
    // No route commit is guaranteed when the viewer selects the drawn value again.
    if (sameParams(next, params) && !this.sent.length) this.pending.clear();
    else this.sent.push({ params: next, pins });
    return next;
  }
}
