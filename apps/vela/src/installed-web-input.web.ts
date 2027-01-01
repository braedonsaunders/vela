import { useEffect, useRef } from 'react';
import { usePathname } from 'expo-router';
import { router } from './router';
import { webAppHost } from './data/web-app-host';
import { directionTargetEligible } from '@vela/skin/src/web-direction';
import { isDirection, nextDirectionalTarget, textKeepsDirection } from './installed-web-focus';

const focusable = 'a[href], button, input, select, textarea, [tabindex]';
const editing = 'input:not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="submit"]), select, textarea, [contenteditable]:not([contenteditable="false"])';
const blocked = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled';

function center(el: Element) {
  const rect = el.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function searchDirection(key: string, current: Element, scope: Document | Element): HTMLElement | undefined {
  const row = current.closest('[data-vela-search-row]');
  const result = current.closest('[data-vela-search-result]');
  if (!row && !result) return;
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return;
  if (key === 'ArrowUp' && !result || key === 'ArrowDown' && !row) return;
  const page = current.closest('main') ?? scope;
  const firstResult = Array.from(page.querySelectorAll<HTMLElement>('[data-vela-search-result]'))
    .find(control => scope.contains(control) && directionTargetEligible(control));
  if (!firstResult) return;
  if (row) return firstResult;
  const first = firstResult.getBoundingClientRect();
  const rect = result!.getBoundingClientRect();
  if (rect.top >= first.bottom || rect.bottom <= first.top) return;
  const input = page.querySelector<HTMLElement>('[data-vela-search-row] #vela-search');
  if (input && directionTargetEligible(input)) return input;
  return page.querySelector<HTMLElement>('[data-vela-search-row] [data-testid="vela-search-keyboard-button"]') ?? undefined;
}

/** Stepping sideways from the page into its menu lands on the page's own entry, not on what happens to
 * stand level with it (Index keeps the profile there). */
function currentDestination(key: string, nearest: HTMLElement, current: Element | null, targets: readonly HTMLElement[]) {
  if (!current?.closest('main') || nearest.closest('main')) return;
  const sign = key === 'ArrowLeft' ? -1 : 1;
  return targets.find(el => el instanceof HTMLAnchorElement && el.pathname === location.pathname
    && el.closest('nav, [role="navigation"]') && sign * (center(el).x - center(current).x) > 0);
}

function move(event: KeyboardEvent, tv = false) {
  if (!isDirection(event.key) || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const current = document.activeElement;
  const scopes = tv ? '[aria-modal="true"], [data-vela-direction-scope]' : '[aria-modal="true"]';
  const scope: Document | Element = Array.from(document.querySelectorAll(scopes)).reverse()
    .find(el => !el.closest(blocked) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
    ?? document;
  if (current?.closest(editing) && scope.contains(current)) {
    if (!(current instanceof HTMLInputElement)
      || textKeepsDirection(event.key, current.selectionStart, current.selectionEnd, current.value.length)) return;
  }
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  // A header or a paired editor and action moves along its own row. A nearby control on
  // the page underneath must not win on geometry alone.
  const row = tv && horizontal ? current?.closest('nav, [role="navigation"], [data-vela-direction-row]') : null;
  const candidates = row && scope.contains(row) ? row : scope;
  const targets = Array.from(candidates.querySelectorAll<HTMLElement>(focusable)).filter(el => el !== current
    && (!tv || !el.matches('[data-vela-tab-only], [data-vela-pointer-only]')) && directionTargetEligible(el));
  const searchTarget = tv && current && scope.contains(current) ? searchDirection(event.key, current, scope) : undefined;
  const nearest = searchTarget ?? (current instanceof HTMLElement && current !== document.body && scope.contains(current)
    && (!tv || directionTargetEligible(current))
    ? nextDirectionalTarget(center(current), event.key, targets, center)
    : targets[0]);
  const target = tv && horizontal && nearest ? currentDestination(event.key, nearest, current, targets) ?? nearest : nearest;
  if (target || tv && candidates !== document) event.preventDefault();
  target?.focus();
}

export function useInstalledWebInput() {
  const currentPath = usePathname();
  const pathname = useRef(currentPath);
  pathname.current = currentPath;
  useEffect(() => {
    const host = webAppHost();
    if (!host) return;
    const tv = host.tv.tvFormFactor === true;
    const root = document.documentElement;
    const back = () => {
      if (router.canGoBack()) router.back();
      else if (tv && pathname.current !== '/') router.replace('/');
      else host.exit();
    };
    const markDirection = (event: KeyboardEvent) => {
      if (isDirection(event.key) && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        root.dataset.velaDirectionalInput = '';
      }
    };
    const clearDirection = () => { delete root.dataset.velaDirectionalInput; };
    const arrow = (event: KeyboardEvent) => move(event, tv);
    // RN Web text fields stop keydown propagation. Offer editor navigation before
    // it reaches the field, after the modal's window-capture Escape handler.
    const editorKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const editor = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(editing);
      if (!editor) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        editor.blur();
      } else arrow(event);
    };
    document.addEventListener('keydown', editorKey, true);
    // DOM controls and shortcut handlers on document get first refusal.
    window.addEventListener('vela:host-back', back);
    window.addEventListener('keydown', arrow);
    if (tv) {
      window.addEventListener('keydown', markDirection, true);
      window.addEventListener('pointerdown', clearDirection, true);
    }
    return () => {
      window.removeEventListener('vela:host-back', back);
      window.removeEventListener('keydown', arrow);
      window.removeEventListener('keydown', markDirection, true);
      window.removeEventListener('pointerdown', clearDirection, true);
      document.removeEventListener('keydown', editorKey, true);
    };
  }, []);
}
