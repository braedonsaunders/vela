// Which key presses belong to a focused control and which to the page's player shortcuts.
/** Whether a keydown's target is a control the viewer reached with the keyboard (focus-visible).
 * A control focused by a click is not: the browser keeps focus on a clicked button, but a Space
 * press there means the page's play and pause. */
export function keyboardControl(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; getAttribute?(name: string): string | null; matches?(selector: string): boolean } | null;
  if (!el) return false;
  const control = el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'button';
  if (!control) return false;
  try { return el.matches?.(':focus-visible') ?? true; } catch { return true; }
}

export function focusZoneProps(platform: string, visible: boolean): {
  inert?: boolean;
  dataSet?: { playerFocusZone: string };
} {
  return platform === 'web' ? { inert: !visible, dataSet: { playerFocusZone: 'true' } } : {};
}

/** Keyboard navigation reveals the chrome. Back, media keys and modifiers keep their own handlers. */
export function chromeKeyAction({ key, target }: Pick<KeyboardEvent, 'key' | 'target'>, visible: boolean): 'wake' | 'wake-and-consume' | undefined {
  const element = target as { closest?(selector: string): unknown } | null;
  if (key === 'Enter' || key === ' ') {
    if (element?.closest?.('[data-player-focus-zone][inert]')) return 'wake-and-consume';
    if (visible && element?.closest?.('[data-player-focus-zone]')) return 'wake';
    // Floating controls remain usable while the bars fade, and Skip moves when the bars wake.
    if (element?.closest?.('button, [role="button"], a[href]')) return;
    return 'wake';
  }
  if (key === 'Tab') return visible ? 'wake' : 'wake-and-consume';
  if (key.startsWith('Arrow')) return 'wake';
  if (!visible) return;
  if (/^[kjlmif]$/i.test(key)) return 'wake';
  if (['Home', 'End', 'PageUp', 'PageDown'].includes(key) && element?.closest?.('[data-testid="player-scrub"]')) return 'wake';
}
