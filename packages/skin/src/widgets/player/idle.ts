// Auto-hide: the chrome stands while holdsChrome (hold.ts) says so (paused, ended, failed, not yet
// started, or being worked: a menu open, a scrub, a drag), and fades out after a few idle seconds
// otherwise, a live channel included. Any pointer movement,
// key or remote press brings it back.
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { PLAYER_CHROME_IDLE_MS, useIdleVisibility, type Idle } from './idle-visibility';
import { pictureTouch } from './picture-tap';
import { fromViewer, pressed, useRemote } from './remote';

/** A television is watched from across the room and worked with a remote: it waits longer. */
const IDLE_MS = Platform.isTV ? 6000 : PLAYER_CHROME_IDLE_MS;

export function useIdle(hold: boolean): Idle {
  const idle = useIdleVisibility(hold, IDLE_MS);
  const { wake, stir } = idle;

  // The web: any pointer movement or key over the page.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 250) return;
      last = now;
      wake();
    };
    // A finger on the picture is left to the picture's own tap (picture-tap.ts).
    const onPointer = (event: PointerEvent) => {
      // Showing the controls moves Skip above the bottom bar. A press on the
      // floating button must finish before it can move away from the pointer.
      if (event.target instanceof Element && event.target.closest('[data-testid="player-skip"]')) {
        stir();
        return;
      }
      if (!pictureTouch(event)) onActivity();
    };
    window.addEventListener('pointermove', onPointer);
    window.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onActivity);
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onActivity);
    };
  }, [wake, stir]);

  // TV: any remote press or swipe the app sees. Presses that move focus along the chrome are taken
  // by the focus engine and never arrive here (nor, on the new architecture, do focus changes):
  // the chrome wakes on its bars' focus for those. A focus event that does arrive counts only while
  // the chrome stands (hiding moves focus to the stage, which would otherwise wake it at once).
  // Only a completed press counts: a chrome brought up on Android's key-down would take the native
  // focus from the picture before the key-up, which the shortcuts read (remote-actions.ts).
  useRemote(event => {
    if (!pressed(event)) return;
    if (fromViewer(event)) wake();
    else stir();
  });

  return idle;
}
