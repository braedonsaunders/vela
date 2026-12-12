import { useEffect } from 'react';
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

function move(event: KeyboardEvent) {
  if (!isDirection(event.key) || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const current = document.activeElement;
  const scope: Document | Element = Array.from(document.querySelectorAll('[aria-modal="true"]')).reverse()
    .find(el => !el.closest(blocked) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
    ?? document;
  if (current?.closest(editing) && scope.contains(current)) {
    if (!(current instanceof HTMLInputElement)
      || textKeepsDirection(event.key, current.selectionStart, current.selectionEnd, current.value.length)) return;
  }
  const targets = Array.from(scope.querySelectorAll<HTMLElement>(focusable)).filter(el => el !== current && directionTargetEligible(el));
  const target = current && current !== document.body && scope.contains(current)
    ? nextDirectionalTarget(center(current), event.key, targets, center)
    : targets[0];
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

export function useInstalledWebInput() {
  useEffect(() => {
    const host = webAppHost();
    if (!host) return;
    const back = () => {
      if (router.canGoBack()) router.back();
      else host.exit();
    };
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
      } else move(event);
    };
    document.addEventListener('keydown', editorKey, true);
    // DOM controls and shortcut handlers on document get first refusal.
    window.addEventListener('vela:host-back', back);
    window.addEventListener('keydown', move);
    return () => {
      window.removeEventListener('vela:host-back', back);
      window.removeEventListener('keydown', move);
      document.removeEventListener('keydown', editorKey, true);
    };
  }, []);
}
