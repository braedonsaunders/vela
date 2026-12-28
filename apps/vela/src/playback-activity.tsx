import { useSegments } from 'expo-router';
import { Activity, type ReactNode } from 'react';
import { coveredByPlayback } from './covered-by-playback';

/** Keep route state and host views while disconnecting the covered content's effects.
 * State owned by the route for its whole visit belongs above this boundary. */
export function PlaybackActivity({ route, children, retain = false }: { route: string; children: ReactNode; retain?: boolean }) {
  const covered = coveredByPlayback(route, useSegments());
  return <Activity mode={covered && !retain ? 'hidden' : 'visible'}>{children}</Activity>;
}
