// Done on Vela's TV keyboard over a search (search-field.tsx, search-input.tsx): the sheet closes
// and focus goes to what was found, the first result, once the answer to the text typed has drawn;
// to the field when nothing was found. Android hands focus back to the activity's window as the
// sheet's dialog closes, and the page redrawn under the sheet left it on the shell's first tab.
import { useContext, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { focusPressDoing, type Focusable } from '../../escape';
import { RouteLayout } from '../../render-shared';
import { afterKeyboardReturn } from '../common/keyboard-return';
import { jumpFocusLoop } from '../library/jump-model';
import { searchDoneFocus } from './focus-policy';
import type { SearchView } from './model';

/** How often, and for how long, the answer is looked for before focus settles on the field. */
const STEP_MS = 100;
const GIVE_UP_MS = 8000;

/** Answers the keyboard's Done: call it as the sheet closes. */
export function useSearchDoneFocus(field: { current: Focusable | null }, query: string, search: SearchView | undefined): () => void {
  const latest = useRef({ query, search });
  latest.current = { query, search };
  const layout = useContext(RouteLayout);
  const route = useRef(layout);
  route.current = layout;
  const pending = useRef<(() => void) | undefined>(undefined);
  const cancel = () => {
    pending.current?.();
    pending.current = undefined;
    route.current?.dropFocusFirst?.();
  };
  useEffect(() => cancel, []);
  return () => {
    if (!Platform.isTV) return;
    cancel();
    // A grid that draws only what is near focus has no button to find: it takes the request itself.
    let asked = false;
    const press = (does: string[]) => (asked = !!route.current?.focusFirst?.()) || focusPressDoing(does);
    pending.current = afterKeyboardReturn(() => {
      const loop = jumpFocusLoop(() => {
        const next = searchDoneFocus(latest.current.query, latest.current.search);
        return next.to === 'result' ? next.does : next.to === 'field' ? [] : undefined;
      }, press, {
        first: 0, step: STEP_MS, giveUp: GIVE_UP_MS,
        confirm: () => !asked || (route.current?.focusFirstAnswered?.() ?? true),
        settled: focused => {
          pending.current = undefined;
          if (focused) return;
          route.current?.dropFocusFirst?.();
          focus(field.current);
        },
      });
      pending.current = loop.cancel;
    });
  };
}

function focus(target: Focusable | null): void {
  if (!target) return;
  if (target.requestTVFocus) target.requestTVFocus();
  else target.focus?.();
}
