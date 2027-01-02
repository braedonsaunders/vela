// Choosing Live TV inside the app (the menu, a home tile, a Live library): the guide, or the
// last-watched channel full screen when this device's saved choice says so. The startup choice
// (open-on-launch.tsx) is separate. Hosts only supply the controller; this path is shared.
import { useMemo, useState } from 'react';
import { readLiveTvEntry, saveLiveTvEntry, type LiveTvEntry } from '@vela/core';
import type { LiveController } from '@vela/skin/src/widgets/guide';
import { preferences } from './data/preferences';
import { router } from './router';
import { switchSection } from './section-route';

export function useLiveTvEntry() {
  const [value, setValue] = useState(() => readLiveTvEntry(preferences));
  return useMemo(() => ({
    value,
    set(next: LiveTvEntry) {
      saveLiveTvEntry(preferences, next);
      setValue(next);
    },
  }), [value]);
}

let attempts = 0;
/** How long the guide's page may take to come on show before the channel is given up and the guide drawn. */
const GUIDE_ON_SHOW_MS = 2500;

/**
 * Open Live TV from an in-app entry that today opens the plain guide. The current screen stays
 * on show while the channel is decided (within the core bound); then the channel opens full
 * screen through the controller, so a preview session hands over instead of tuning twice.
 * The guide is pushed underneath it, so Back/Menu from the channel shows the guide and Back
 * from there behaves as it does today. Without a usable channel the guide opens as today.
 * Entries that name a target never come through here, nor does a channel row's See all.
 *
 * `here` is the path on show: a viewer who went elsewhere, or chose Live TV again, while the
 * channel was being decided is not taken to it.
 */
export function openLiveTv(live: LiveController | null, entry: LiveTvEntry, here: () => string): void {
  const guide = () => {
    live?.enterGuide();
    switchSection(options => router.push('/live', options));
  };
  const attempt = ++attempts;
  if (!live || entry !== 'last-channel') { guide(); return; }
  const from = here();
  const open = (channel?: string) => {
    if (attempt !== attempts || here() !== from) return;
    if (!channel) { guide(); return; }
    // The guide's page is on show, still empty, before the channel covers it: closing the channel then
    // never uncovers the page Live TV was chosen from.
    live.holdGuide();
    guide();
    const until = Date.now() + GUIDE_ON_SHOW_MS;
    const cover = () => {
      const path = here();
      if (attempt !== attempts || (path !== from && path !== '/live') || Date.now() > until) return;
      if (path === '/live') requestAnimationFrame(() => { if (attempt === attempts && here() === '/live') live.watchOverGuide(channel); });
      else requestAnimationFrame(cover);
    };
    requestAnimationFrame(cover);
  };
  void live.liveTvDestination(entry).then(destination => open(destination.kind === 'channel' ? destination.id : undefined), () => open());
}
