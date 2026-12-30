// A plugin updated while its page is open gets a new document address. The page keeps drawing the
// document it has until the new one is here, so nothing blinks and focus stays; a new one that
// fails to load leaves the old one too, as a failed revalidation does (core's readDocument).
import { sameTarget, type ScreenTarget } from '@vela/core';

export interface HeldDocument<T> { target: ScreenTarget; value: T }

/** What to hold after this render: the page's newest document, never another page's. */
export function holdDocument<T>(held: HeldDocument<T> | undefined, target: ScreenTarget, value: T | undefined): HeldDocument<T> | undefined {
  if (value !== undefined) return held?.value === value && sameTarget(held.target, target) ? held : { target, value };
  return held && sameTarget(held.target, target) ? held : undefined;
}
