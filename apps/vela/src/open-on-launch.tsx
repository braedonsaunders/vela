import { usePathname } from 'expo-router';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { readLaunchSettings, saveLaunchSettings, type LaunchSettings } from '@vela/core';
import { LaunchInteractive } from '@vela/skin/src/launch-signal';
import type { LiveController } from '@vela/skin/src/widgets/guide';
import { preferences } from './data/preferences';
import { router } from './router';
import { switchSection } from './section-route';

export const launchLiveGuide = { pathname: '/live', params: { launch: '1' } } as const;

export function useLaunchSettings() {
  const [value, setValue] = useState(() => readLaunchSettings(preferences));
  return useMemo(() => ({
    value,
    set(next: LaunchSettings) {
      saveLaunchSettings(preferences, next);
      setValue(next);
    },
  }), [value]);
}

/** Apply the opening preference once, from Home. Explicit entry routes keep their destination. */
export function OpenOnLaunch({ settings, live, viewerReady }: {
  settings: LaunchSettings;
  live: LiveController | null;
  viewerReady: boolean;
}) {
  const path = usePathname();
  const interactive = useContext(LaunchInteractive);
  const openingSettings = useRef(settings).current;
  // A host may mount on the sign-in route before restoring its saved viewer.
  const pending = useRef(openingSettings.destination === 'live');

  useEffect(() => {
    // Restore the saved viewer first, then warm listings behind the launch screen.
    if (!pending.current || openingSettings.resumeLastChannel || interactive || !viewerReady || !live) return;
    if (path === '/' || path === '/sign-in') return live.open('guide', false);
  }, [path, interactive, viewerReady, live, openingSettings]);

  useEffect(() => {
    if (path !== '/' && path !== '/sign-in' && path !== '/connect') pending.current = false;
    if (!pending.current || path !== '/' || !interactive || !viewerReady || !live) return;
    let current = true;
    void live.launchDestination(openingSettings).then(destination => {
      if (!current) return;
      pending.current = false;
      if (destination.kind === 'channel') {
        router.push({ pathname: '/watch/[id]', params: { id: destination.id, kind: 'channel', launch: '1' } });
      } else if (destination.kind === 'guide') {
        switchSection(options => router.push(launchLiveGuide, options));
      }
    });
    return () => { current = false; };
  }, [path, interactive, viewerReady, live, openingSettings]);
  return null;
}
