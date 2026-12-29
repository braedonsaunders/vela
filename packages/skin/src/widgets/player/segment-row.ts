/** The most choices a segment row fits across the menu. */
const MAX_ONE_LINE = 5;

/** Whether a segment row scrolls sideways. At large text sizes a row wraps instead. */
export function segmentsScroll(choices: number, largeText: boolean): boolean {
  return !largeText && choices > MAX_ONE_LINE;
}
