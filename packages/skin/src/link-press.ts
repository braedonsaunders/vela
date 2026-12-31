/** A nested card control stops the browser from following the card's link as well as its own press. */
export function cancelLinkPress(event: { preventDefault?(): void; stopPropagation?(): void } | undefined): void {
  event?.preventDefault?.();
  event?.stopPropagation?.();
}
