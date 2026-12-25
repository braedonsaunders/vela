// Brain rot mode's attention span: the clip appears only after the viewer has spent that many minutes
// on what is playing. Time counts while the title is playing on this watch screen; it starts again on
// the next screen. 0 shows the clip right away.
import { useVelaState } from '@vela/core/react';
import { useEffect, useRef, useState } from 'react';

/** Whether the clip is due, given the viewer's attention span in minutes. */
export function useSideClipDue(delayMinutes: number): boolean {
  const playing = useVelaState(state => state.playback.phase === 'playing');
  const spent = useRef(0);
  const [due, setDue] = useState(delayMinutes <= 0);
  useEffect(() => {
    if (delayMinutes <= 0) { setDue(true); return; }
    if (spent.current >= delayMinutes * 60_000) { setDue(true); return; }
    setDue(false);
    if (!playing) return;
    const started = Date.now();
    const timer = setTimeout(() => { spent.current = delayMinutes * 60_000; setDue(true); }, delayMinutes * 60_000 - spent.current);
    return () => { clearTimeout(timer); spent.current += Date.now() - started; };
  }, [delayMinutes, playing]);
  return due;
}
