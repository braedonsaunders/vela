/** A notice over the page has the focus. What an opening page asks for meanwhile is kept, not done. */
let noticeHolds = false;
let kept: (() => void) | undefined;
export function holdOpeningFocus(): void {
  noticeHolds = true;
}
/** The notice let go. `place`: it went with the focus, so what was kept is due now; true when there was something. */
export function releaseOpeningFocus(place: boolean): boolean {
  const due = place ? kept : undefined;
  noticeHolds = false;
  kept = undefined;
  due?.();
  return !!due;
}
export function deferOpeningFocus(request: () => void): boolean {
  if (noticeHolds) kept = request;
  return noticeHolds;
}
