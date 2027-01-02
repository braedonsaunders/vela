// When the player's controls may skip a redraw (bars.tsx): one that only moved the clock. Pure.
import type { PlayerChromeState } from './context';
import type { PlayerView } from './present';
import type { LiveWatch } from './live';
import { chapterAt } from './paused-rails-model';

/** The controls' props as far as this needs them (bars.tsx BottomProps). */
export interface ControlProps {
  view: PlayerView;
  state: PlayerChromeState;
  live: Pick<LiveWatch, 'live'> & Partial<Pick<LiveWatch,
    'archive' | 'channelId' | 'canZap' | 'paused' | 'behind' | 'window' | 'startOver' | 'rewinds'>>;
  opened: string | null;
  [prop: string]: unknown;
}

/** What of the view only the clock moves: the timeline and the info card read these, the controls do not. */
const CLOCK_VIEW = new Set<keyof PlayerView>(['position', 'progress', 'elapsed', 'remaining', 'buffered', 'stats']);
/** What of the chrome's state the controls read. */
const CONTROL_STATE: (keyof PlayerChromeState)[] = ['plan', 'switchVersion', 'pendingVersionId', 'versionMessage', 'pendingQualityId',
  'streaming', 'autoplay', 'playbackChoices', 'setPlaybackChoice', 'episode', 'sleep', 'nextEpisode', 'picture', 'refreshVersions',
  'NativePlayerControls', 'NativeControlsButton', 'NativeControlsVolume', 'nativePlayIntent'];

/** The native toolbar reads only the live facts that change a button or its destination. */
function sameLiveButtons(a: ControlProps['live'], b: ControlProps['live']): boolean {
  return a.live === b.live && a.archive === b.archive && a.channelId === b.channelId && a.canZap === b.canZap &&
    a.paused === b.paused && ((a.behind ?? 0) > 0) === ((b.behind ?? 0) > 0) &&
    !!a.startOver === !!b.startOver && a.rewinds === b.rewinds && a.window?.seekable === b.window?.seekable &&
    a.window?.delayed === b.window?.delayed && a.window?.startOver === b.window?.startOver &&
    (a.archive !== 'startOver' || a.window?.start === b.window?.start);
}

/** Keep the React menu mounted on the same data as the native timeline advances. */
export function sameControls(a: ControlProps, b: ControlProps): boolean {
  const native = !!a.state.NativePlayerControls && !!b.state.NativePlayerControls;
  if (a.live.live || b.live.live || a.live.archive || b.live.archive) {
    if (!native || !sameLiveButtons(a.live, b.live)) return false;
  }
  if (b.opened === 'chapters' && (!native ||
    chapterAt(a.view.chapters, a.view.position) !== chapterAt(b.view.chapters, b.view.position))) return false;
  for (const key of Object.keys(b) as (keyof ControlProps)[]) {
    if (key === 'view' || key === 'state' || key === 'live') continue;
    if (!Object.is(a[key], b[key])) return false;
  }
  for (const key of Object.keys(b.view) as (keyof PlayerView)[]) {
    if (!CLOCK_VIEW.has(key) && !Object.is(a.view[key], b.view[key])) return false;
  }
  return CONTROL_STATE.every(key => Object.is(a.state[key], b.state[key]));
}

