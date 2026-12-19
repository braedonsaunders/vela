// The player chrome, for the watch route: the surface that draws the view under the chrome and
// the session hook that drives them over core's playback slice.
export { PlayerChrome } from './chrome';
export { WatchSurface } from './surface';
export { usePlaybackSession, type PlaybackSession } from './session';
export { nextTitleLabel, playQueueEpisodes, useNextEpisodes, useNextTitle } from './next-title';
export type { CommandInput, NextEpisode, PlayQueue, PlayerChromeState, StartFailure } from './context';
// While a player menu is open, Back (Menu on tvOS) closes it: the watch route keeps the native
// stack from popping meanwhile.
export { backFromNavigation, ScopedBackProvider, useBackHeld, useScopedBack, useScopedBackHost } from '../../menu-key';
