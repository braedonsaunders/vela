import { DEFAULT_SIDE_CLIP_LINK, sideClipVideoId, type SideClipSettings } from '@vela/core';

/** The clip a viewer chose: their link, the default gameplay clip when it is empty, null when it is not YouTube. */
export function sideClipIdOf(settings: SideClipSettings): string | null {
  if (settings.mode === 'off') return null;
  return sideClipVideoId(settings.link.trim() || DEFAULT_SIDE_CLIP_LINK);
}
