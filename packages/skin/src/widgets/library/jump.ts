// Letter-jump focus handoff for the library toolbar: moves focus straight to the jumped window's
// first poster once it has loaded and drawn.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';
import type { LibraryJumpBucket } from '@vela/core';
import type { SkinHost } from '../../host';
import { focusPressDoing } from '../../escape';
import type { RouteLayoutValue } from '../../render-shared';
import { RETURN_FOCUS_MS } from '../common/keyboard-return';
import { firstPosterTarget, jumpFocusLoop } from './jump-model';
import type { LibraryPage } from './model';

export { activeJumpBucket, firstPosterTarget, JUMP_TILE_GAP, jumpGridColumns, jumpGridRows } from './jump-model';

export function jumpTo(host: SkinHost, bucket: LibraryJumpBucket): number {
  const offset = bucket.startOffset;
  host.dispatch('libraryFilter', offset > 0 ? `start|${offset}` : 'start|');
  return offset;
}

/** A newly loaded window opens at its top: no visible row carried over from the last one.
 * `reset` runs first, before the scroll to the top. */
export function useWindowReset(layout: RouteLayoutValue, loadedStart: number, reset: () => void) {
  const latest = useRef(reset);
  latest.current = reset;
  const previous = useRef(loadedStart);
  useLayoutEffect(() => {
    if (previous.current === loadedStart) return;
    previous.current = loadedStart;
    latest.current();
    layout.resetFastScroll?.();
    layout.visibleItem.set(0);
    layout.scrollToTop?.();
  }, [layout, loadedStart]);
}

const STEP_MS = 100;
const GIVE_UP_MS = 8000;

/** Moves focus straight to the first poster after the viewer picks a letter and the panel closes.
 * A grid that draws only the rows near focus takes the request itself (`focusFirst`), so a first
 * card that is not drawn yet is drawn and then focused. */
export function useJumpFocus(page: LibraryPage | undefined, layout?: RouteLayoutValue | null): {
  focusAfterJump(targetStart: number, settled?: (focused: boolean) => void, confirm?: () => boolean): void; cancel(): void;
} {
  const latest = useRef(page);
  latest.current = page;
  const route = useRef(layout);
  route.current = layout;
  const loop = useRef<{ cancel(): void } | undefined>(undefined);
  const cancel = () => {
    loop.current?.cancel();
    loop.current = undefined;
    // A first card still drawing is not focused after all.
    route.current?.dropFocusFirst?.();
  };
  useEffect(() => cancel, []);
  const focusAfterJump = (targetStart: number, settled?: (focused: boolean) => void, confirm?: () => boolean) => {
    cancel();
    const press = (target: string[]) => !!route.current?.focusFirst?.() || focusPressDoing(target);
    // A caller with no confirmation of its own (the Jump panel) retries until a grid that takes the
    // request itself sees focus land, as the strip does.
    const confirmed = confirm ?? (route.current?.focusFirstAnswered ? () => route.current?.focusFirstAnswered?.() ?? true : undefined);
    loop.current = jumpFocusLoop(() => firstPosterTarget(latest.current, targetStart), press, {
      first: Platform.isTV ? RETURN_FOCUS_MS + 50 : 50, step: STEP_MS, giveUp: GIVE_UP_MS, confirm: confirmed,
      settled: focused => {
        loop.current = undefined;
        // Given up: a first card that mounts later does not take focus.
        if (!focused) route.current?.dropFocusFirst?.();
        settled?.(focused);
      },
    });
  };
  return { focusAfterJump, cancel };
}
