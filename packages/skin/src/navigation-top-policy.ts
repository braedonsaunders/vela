/** A navigation entry identifies a route, and sometimes a specific library or plugin screen. */
export function reselectsPage(
  current: { route: string; entry: string },
  destination: { route: string; entry?: string },
): boolean {
  return current.route === destination.route && (destination.entry === undefined || current.entry === destination.entry);
}
