/** Whether a native editor has the focus because typing was asked for. On a TV whose fields are a
 * D-pad destination around the editor, the platform's focus search also offers the bare editor
 * line inside it; a move that lands there belongs to the destination. */
export interface AskedEditor {
  /** Typing was asked for: the next focus is the editor's own. */
  ask(): void;
  /** The editor took the focus. True when it was asked to. */
  landed(): boolean;
}

export function askedEditor(): AskedEditor {
  let asked = false;
  return {
    ask() { asked = true; },
    // Leaving the editor does not take a request back: reopening the keyboard blurs the editor
    // first, and the blur may be reported after the next request.
    landed() {
      const own = asked;
      asked = false;
      return own;
    },
  };
}
