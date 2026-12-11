export type PlayerBackAction = 'menu' | 'info' | 'controls' | 'exit';

interface WatchBackState {
  tv: boolean;
  routeFocused: boolean;
  upNext: boolean;
  menuOpen: boolean;
  info: boolean;
  failed: boolean;
  disc: boolean;
  controlsVisible: boolean;
}

export function watchBackAction({ tv, routeFocused, upNext, menuOpen, info, failed, disc, controlsVisible }: WatchBackState): PlayerBackAction {
  if (upNext && routeFocused) return 'menu';
  // Disc transport and hosts without native TV focus keep the existing menu fallback.
  if (!info && (!tv || disc)) return menuOpen && !disc ? 'menu' : 'exit';
  if (!routeFocused) return 'exit';
  if (menuOpen) return 'menu';
  if (failed) return 'exit';
  if (info) return 'info';
  return tv && controlsVisible ? 'controls' : 'exit';
}
