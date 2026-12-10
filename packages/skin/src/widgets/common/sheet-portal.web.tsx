import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalEscape } from './modal-escape';
import { restoreSheetFocus, sheetFocusChange } from './sheet-focus';
import type { SheetPortalProps } from './sheet-portal';

const modal = '[aria-modal="true"]';
const blocked = '[inert], [aria-hidden="true"], :disabled, [aria-disabled="true"]';
const control = 'button, [tabindex], a[href], input, select, textarea, [contenteditable="true"]';
// Match the framework's visible modal layer. Its portal is a sibling in the body.
const modalLayer = 9999;

function visible(node: Element) {
  return node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
}

// Portals at the same level stack in presentation order, including remaining RN Web modals.
function topSheet(root: HTMLDivElement | null) {
  const scope = document.fullscreenElement ?? document;
  const top = Array.from(scope.querySelectorAll(modal)).findLast(node => visible(node) && !node.closest('[inert]'));
  return !!root && !!top && root.contains(top);
}

function focusNode(node: HTMLElement | null | undefined) {
  if (node === document.body && document.activeElement !== node) {
    (document.activeElement as HTMLElement | null)?.blur();
  } else if (node?.isConnected && !node.closest(blocked) && document.activeElement !== node) {
    node.focus({ preventScroll: true });
  }
  return !!node && document.activeElement === node && !node.closest(blocked);
}

function testElement(id: string) {
  return document.querySelector<HTMLElement>(`[data-testid=${JSON.stringify(id)}]`);
}

export function SheetPortal(props: SheetPortalProps) {
  const { open, mounted, label, enter, initialFocus, onRequestClose, restore, children } = props;
  const [host] = useState(() => typeof document === 'undefined' ? null : document.createElement('div'));
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<{ node: HTMLElement; id: string | null } | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const isTop = () => topSheet(dialog.current);
  useModalEscape(open && mounted, onRequestClose, { isTop, release: true });

  useLayoutEffect(() => {
    if (!mounted || !host) return;
    const root = dialog.current;
    const mount = () => {
      const fullscreen = document.fullscreenElement;
      const parent = fullscreen && !fullscreen.contains(document.body) ? fullscreen : document.body;
      if (host.parentNode !== parent) parent.appendChild(host);
    };
    mount();
    document.addEventListener('fullscreenchange', mount);
    return () => {
      const wasTop = root?.isConnected && topSheet(root);
      host.remove();
      document.removeEventListener('fullscreenchange', mount);
      // Some sheets are removed by their caller rather than receiving open=false.
      if (wasTop && latest.current.open) queueMicrotask(() => {
        if (!host.isConnected) restore.current?.();
      });
    };
  }, [host, mounted, restore]);

  useLayoutEffect(() => {
    const root = dialog.current;
    if (!open || !root) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !root.contains(active)) {
      opener.current = { node: active, id: active.getAttribute('data-testid') || active.id || null };
    }

    restore.current = () => {
      const prior = opener.current;
      const fallback = latest.current.returnFocus;
      opener.current = null;
      const active = document.activeElement;
      return restoreSheetFocus(
        !!active?.isConnected && active !== document.body && !root.contains(active),
        () => focusNode(prior?.node),
        () => !!prior?.id && focusNode(testElement(prior.id) ?? document.getElementById(prior.id)),
        () => !!fallback && focusNode(document.getElementById(fallback) ?? testElement(fallback)),
      );
    };

    const controls = () => Array.from(root.querySelectorAll<HTMLElement>(control))
      .filter(node => node.tabIndex >= 0 && !node.closest(blocked) && visible(node));
    const enterAt = () => {
      const target = initialFocus?.current;
      const stops = controls();
      const entry = stops.find(node => node === target) ?? stops[0] ?? root;
      if (!root.contains(document.activeElement) || entry === target) entry.focus();
    };
    let armed = root.contains(active);
    const contain = (event: FocusEvent) => {
      const next = sheetFocusChange(armed, root.contains(event.target as Node), isTop());
      armed = next.armed;
      if (next.contain) enterAt();
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || !isTop()) return;
      const active = document.activeElement;
      if (event.key === 'Tab') {
        const stops = controls();
        const current = stops.indexOf(active as HTMLElement);
        event.preventDefault();
        event.stopPropagation();
        if (!root.contains(active)) enterAt();
        else {
          const next = current < 0 ? (event.shiftKey ? stops.length - 1 : 0)
            : (current + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
          (stops[next] ?? root).focus();
        }
      } else if ((event.key === 'Enter' || event.key === ' ') && !root.contains(active)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', key, true);
    document.addEventListener('focusin', contain);
    if (enter && isTop()) enterAt();
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', contain);
    };
  }, [open, mounted, enter, initialFocus, restore]);

  return mounted && host ? createPortal(
    <div ref={dialog} role={open ? 'dialog' : undefined} aria-modal={open || undefined} aria-label={open ? label : undefined}
      aria-hidden={!open || undefined} inert={!open} tabIndex={-1}
      style={{ position: 'fixed', inset: 0, zIndex: modalLayer, pointerEvents: open ? undefined : 'none',
        overflow: 'hidden', overscrollBehavior: 'contain', outline: 'none' }}>
      {children}
    </div>, host) : null;
}
