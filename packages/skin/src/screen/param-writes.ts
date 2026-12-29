// A page's params live in the route, so a write is only seen once the route has moved. Two
// writes in one commit (two tab strips pinning their defaults as they mount) would each start
// from the params drawn before them, and the last would undo the others.

export type Params = Record<string, string>;

/** The param writes asked for and not yet drawn. */
export class ParamWrites {
  private readonly pending = new Map<string, string>();

  /** The route's params were drawn. A write they carry has landed; params that carry none of them came
   * from elsewhere (Back, another page), and what was asked before them no longer applies. */
  drawn(params: Params): void {
    let landed = false;
    for (const [name, value] of [...this.pending]) {
      if ((params[name] ?? '') !== value) continue;
      this.pending.delete(name);
      landed = true;
    }
    if (!landed) this.pending.clear();
  }

  /** The params to go to: the drawn ones, the writes still on their way, and this one ('' removes a param). */
  next(params: Params, name: string, value: string, clear: readonly string[] = []): Params {
    for (const cleared of clear) this.pending.set(cleared, '');
    // A page may name the param it sets among those it clears: the clear wins, as it always has.
    if (!clear.includes(name)) this.pending.set(name, value);
    const next = { ...params };
    for (const [key, to] of this.pending) {
      if (to) next[key] = to;
      else delete next[key];
    }
    return next;
  }
}
