import { useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import type { View } from 'react-native';
import { restingGuideName } from './name-motion';
import { railId } from './geometry';
import { WebGuideNameMotion } from './web/name-motion';

/** The DOM guide is used on narrow screens and hosts opting out of the canvas. */
export function useSharedGuideNameMotion(rootRef: RefObject<ComponentRef<typeof View> | null>, active: boolean, selected: string, rail: number) {
  const latest = useRef({ selected, rail });
  latest.current = { selected, rail };
  const refresh = useRef<(() => void) | undefined>(undefined);
  useEffect(() => { refresh.current?.(); }, [selected, rail]);

  useEffect(() => {
    const root = rootRef.current as unknown as HTMLElement | null;
    const doc = root?.ownerDocument, view = doc?.defaultView;
    if (!active || !root || !doc || !view) return;
    const names = new WebGuideNameMotion(root);
    const reduce = view.matchMedia('(prefers-reduced-motion: reduce)');
    const selector = '[id^="guide-rail-"]';
    const held = new Set<string>();
    let mouseY: number | undefined, pointer = false, scrolling = false, touchChoice = false;
    let candidate: string | undefined, idle: number | undefined;

    function readName() {
      if (!candidate) return;
      const row = root!.querySelector<HTMLElement>(`#${CSS.escape(candidate)}`);
      const source = row?.querySelector<HTMLElement>('[id^="guide-name-"]');
      if (!source || !root!.contains(source)) return;
      const bounds = root!.getBoundingClientRect(), box = source.getBoundingClientRect();
      if (box.top < bounds.top || box.bottom > bounds.bottom || !box.width) return;
      // The rail can be clipped beneath the sticky ruler or outside its scroll container.
      if (!row!.contains(doc!.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) return;
      const style = view!.getComputedStyle(source);
      return {
        source, name: source.textContent ?? '', left: box.left - bounds.left, top: box.top - bounds.top,
        width: box.width, height: box.height, font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
        colour: style.color, alignRight: style.direction === 'rtl',
        wrap: { lineHeight: style.lineHeight, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap },
      };
    }

    function rest() {
      if (held.size || pointer || scrolling || reduce.matches) { names.stop(); return; }
      let hover: string | undefined;
      if (mouseY !== undefined) {
        const box = root!.getBoundingClientRect();
        const rtl = view!.getComputedStyle(root!).direction === 'rtl';
        const inset = latest.current.rail / 2;
        const hit = doc!.elementFromPoint(rtl ? box.right - inset : box.left + inset, mouseY)?.closest(selector);
        if (hit && root!.contains(hit)) hover = hit.id;
      }
      const chosen = touchChoice || root!.contains(doc!.activeElement) ? railId(latest.current.selected) : undefined;
      candidate = restingGuideName(hover, chosen, true, false, false);
      names.rest(candidate, readName);
    }

    function scroll() {
      scrolling = true;
      names.stop();
      view!.clearTimeout(idle);
      idle = view!.setTimeout(() => { scrolling = false; rest(); }, 100);
    }
    function move(event: PointerEvent) {
      if (event.pointerType === 'mouse') { mouseY = event.clientY; rest(); }
    }
    function leave() { mouseY = undefined; rest(); }
    function down(event: PointerEvent) {
      pointer = true;
      touchChoice = event.pointerType !== 'mouse';
      names.stop();
    }
    function up() { pointer = false; rest(); }
    function keyDown(event: KeyboardEvent) {
      if (!event.key.startsWith('Arrow')) return;
      held.add(event.key);
      names.stop();
    }
    function keyUp(event: KeyboardEvent) { if (held.delete(event.key)) rest(); }
    function blur() { held.clear(); pointer = false; mouseY = undefined; names.stop(); }

    refresh.current = rest;
    root.addEventListener('scroll', scroll, true);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerleave', leave);
    root.addEventListener('pointerdown', down);
    root.addEventListener('keydown', keyDown);
    root.addEventListener('focusin', rest);
    root.addEventListener('focusout', namesOnFocusOut);
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
    view.addEventListener('keyup', keyUp);
    view.addEventListener('blur', blur);
    view.addEventListener('resize', scroll);
    reduce.addEventListener?.('change', rest);
    function namesOnFocusOut(event: FocusEvent) {
      if (!root!.contains(event.relatedTarget as Node)) blur();
    }
    return () => {
      refresh.current = undefined;
      names.dispose();
      view.clearTimeout(idle);
      root.removeEventListener('scroll', scroll, true);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerleave', leave);
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('keydown', keyDown);
      root.removeEventListener('focusin', rest);
      root.removeEventListener('focusout', namesOnFocusOut);
      view.removeEventListener('pointerup', up);
      view.removeEventListener('pointercancel', up);
      view.removeEventListener('keyup', keyUp);
      view.removeEventListener('blur', blur);
      view.removeEventListener('resize', scroll);
      reduce.removeEventListener?.('change', rest);
    };
  }, [active, rootRef]);
}
