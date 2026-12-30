/** Native touch screens must not move TV focus back over a newly focused input. */
export function restoreRouteFocus(platform: string, tv: boolean): boolean {
  return tv || platform === 'web';
}

/** The shared navigation keeps the focus it already owns when a TV opens All books. */
export function readLibraryOpeningFocus(tv: boolean, view: string | undefined): boolean {
  return !(tv && view === 'all-books');
}

const CONTENT_ACTIONS = new Set(['select', 'playExtra', 'openDiscMenu', 'navigate', 'plugin', 'setParam', 'stop', 'retry']);

/** A primary title action can replace provisional focus while its details are arriving. */
export function openingFocusPriority(action: string, titlePrimary = false): number {
  if (titlePrimary) return 3;
  if (action === 'play') return 2;
  return CONTENT_ACTIONS.has(action) ? 1 : 0;
}

const DIRECTIONAL_EVENTS = new Set(['up', 'down', 'left', 'right', 'swipeUp', 'swipeDown', 'swipeLeft', 'swipeRight']);

export function isOpeningDirection(event: string): boolean {
  return DIRECTIONAL_EVENTS.has(event);
}

/** The Back/Menu gesture closing a route can reach the TV listener after the route has changed. */
export function interruptsReturnFocus(event: string): boolean {
  return event !== 'back' && event !== 'menu' && event !== 'focus' && event !== 'blur';
}

/** Ignore the opener's delayed Select and the preceding modal's delayed Back. */
export function openingPressSince(opened: number, direction: number, press: number): boolean {
  return direction > opened || press > opened + 400;
}

export function mayRetryOpeningFocus(viewerMoved: boolean, focusChanged: boolean): boolean {
  return !viewerMoved && !focusChanged;
}

/** Only a control within the opening route can claim its initial focus. */
export function routeOwnsFocus<T>(route: { contains(control: T): boolean } | null | undefined, control: T | null | undefined): boolean {
  return !!route && !!control && route.contains(control);
}

/** Whether focus already belongs where the opening route must not take it: inside that route, or in an
 * overlay (dialog, menu, Now Playing) drawn over it outside the route. A plain control elsewhere, such as
 * the header button that opened Search or a retained covered route, does not hold it. */
export function openingFocusHeld(ownedByRoute: boolean, inOverlay: boolean): boolean {
  return ownedByRoute || inOverlay;
}

/** Shared dialog semantics for overlays that stay in the view tree. */
export const MODAL_DIALOG_PROPS = { role: 'dialog', 'aria-modal': true, accessibilityViewIsModal: true } as const;

/** Overlays that keep focus while a route opens beneath them. */
export const FOCUS_OVERLAY_SELECTOR = '[aria-modal="true"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

export function takesOpeningFocus(priority: number, current: number, viewerMoved: boolean): boolean {
  return !viewerMoved && priority > current;
}

/** Whether a route may still place its first focus. Its window is time-boxed so late content never pulls
 * focus from where the route already put it; while it has placed none (`current` 0), a late arrival can only
 * help. A slow TV box drew Home's hero long after the window: its Home opened with nothing focused. */
export function openingWindowOpen(now: number, deadline: number, current: number): boolean {
  return now < deadline || current === 0;
}

/** The pressed button if it is still drawn, else a drawn button that does the same. */
export function returnFocusTarget<T>(pressed: { target: T; does: string }, mounted: ReadonlyMap<T, string>): T | undefined {
  if (mounted.has(pressed.target)) return pressed.target;
  for (const [target, does] of mounted) if (does === pressed.does) return target;
  return undefined;
}

/** What takes focus as a route comes back: the control that opened the route above it, unless the
 * viewer has since chosen a section in the navigation. That choice brought the page back, and focus
 * stays on it rather than on the section they left through. */
export function returnFocusOpener<T extends { does: string; page?: unknown }>(opener: T | null, latest: T | null): T | null {
  return opener && latest && !latest.page && /^(?:home|library|live):/.test(latest.does) ? latest : opener;
}

export interface PageFocusPosition {
  id?: string;
  action?: string;
  row?: object;
  section?: object;
  index: number;
}

/** Restore the same control by identity, then look locally for the closest remaining control. */
export function pageFocusTarget<T>(
  origin: T, position: PageFocusPosition, controls: ReadonlyMap<T, PageFocusPosition>,
  viewerMoved: boolean, allowNeighbour = true,
): T | undefined {
  if (viewerMoved) return;
  const current = controls.get(origin);
  if (current && (position.id ? current.id === position.id : current.action === position.action)) return origin;
  let identity: T | undefined;
  let action: T | undefined;
  let neighbour: T | undefined;
  let nearestInRow = false;
  let distance = Infinity;
  for (const [target, candidate] of controls) {
    const row = !!position.row && position.row === candidate.row;
    if (position.id && candidate.id === position.id) {
      if (row) return target;
      identity ??= target;
    }
    if (!position.id && position.action && candidate.action === position.action) {
      if (row) return target;
      action ??= target;
    }
    if (!allowNeighbour || !row && (nearestInRow || !position.section || candidate.section !== position.section)) continue;
    const next = Math.abs(candidate.index - position.index);
    if (row && !nearestInRow || next < distance) {
      neighbour = target;
      nearestInRow = row;
      distance = next;
    }
  }
  return identity ?? action ?? neighbour;
}
