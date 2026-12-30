import type { ScreenPageState } from './types';

type Page = ScreenPageState | undefined;
const answerWindowMs = 16;

/** Keep the store current for actions and dependent reads. Route rendering consumes
 * one snapshot for nearby answers, with a fixed deadline even on a busy stream. */
export function screenPageFeed(read: () => Page, listen: (changed: () => void) => () => void) {
  let shown = read();
  return {
    snapshot: () => shown,
    subscribe(notify: () => void) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const publish = () => {
        clearTimeout(timer);
        timer = undefined;
        const next = read();
        if (next === shown) return;
        shown = next;
        notify();
      };
      const stop = listen(() => {
        const next = read();
        if (next === shown) return;
        if (!shown || !next || next.load !== 'ready' || next.changing !== shown.changing && next.changing?.some(name => !shown?.changing?.includes(name))) {
          publish();
        } else {
          timer ??= setTimeout(publish, answerWindowMs);
        }
      });
      publish();
      return () => { stop(); clearTimeout(timer); };
    },
  };
}
