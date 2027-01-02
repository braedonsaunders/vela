// What the player chrome reads from the watch route that hosts it: the session's plan and the
// view's latest snapshot, why a start failed, and the few things the chrome can ask for. The
// chrome never sees media credentials, URLs or the server: it sends view commands and asks the
// route to close or retry.
import type { Person, PlaybackChoices, Sleep, SleepMode, StreamingSettings, TrickplayFrame } from '@vela/core';
import { createContext, useContext } from 'react';
import type { Command, Failure, PlaybackPlan, PlaybackSound, Snapshot } from '@vela/player-api';
import type { PlayingTitleFacts } from './paused-info-model';
import type { SeekReason } from '@vela/protocol/types';

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** A view command before the route numbers it. */
export type CommandInput = WithoutId<Command> & { bufferedStep?: boolean; reason?: SeekReason };

/** Why playback could not start: all streams in use (capacity), a refusal, or no server. */
export interface StartFailure {
  starting?: boolean;
  serverNeedsUpdating?: boolean;
  streamingCap?: boolean;
  unreleased?: boolean;
  versionUnavailable?: boolean;
  switchLoop?: boolean;
  capacity: boolean;
  message: string;
}

/** A refused start the server allows retrying, while the next attempt is awaited. */
export interface StartRetrying {
  /** Seconds the client waits before asking again. */
  seconds: number;
  /** Why the last attempt was refused, in the server's words ("" when it gave none). */
  message: string;
  /** The server is still preparing the title (finding a source, a download queued): a wait, not a refusal. */
  preparing?: boolean;
}

/** What the route asked to play: a channel or a live library plays live before (or without) a plan. */
export interface ChromeTarget {
  kind: 'title' | 'extra' | 'channel' | 'library-live' | 'programme';
  id: string;
  /** A programme's channel (catch-up and Start over), and whether it plays from the start of one on air. */
  channelId?: string;
  from?: 'start';
}

/** The episode after the one playing, which the chrome offers to start. */
export interface NextEpisode {
  episode: import('@vela/core').Card;
  /** Its name in the viewer's words ("S1 · E3 · Name"). */
  label: string;
  /** Leave this episode and start that one. */
  play(completeEpisode?: boolean): void;
}

/** Upcoming episodes in the series, which the paused Play Queue rail offers to start. */
export interface PlayQueue {
  episodes: readonly import('@vela/core').Card[];
  /** Leave this episode and start the chosen one. */
  play(episode: import('@vela/core').Card): void;
}

export interface PlayerChromeState {
  NativeControlsVolume?: React.ComponentType<import('./native-controls-contract').NativeControlsVolumeProps> & { remoteAdjustable?: true };
  NativeControlsLayer?: React.ComponentType<import('./native-controls-contract').NativeControlsLayerProps>;
  NativeControlsButton?: import('./native-controls-contract').ControlsButtonView;
  NativePlayerControls?: React.ComponentType<import('./native-controls-contract').NativePlayerControlsProps & React.RefAttributes<React.ComponentRef<typeof import('react-native').View>>>;
  timeline?: import('./timeline').PlaybackTimeline;
  /** The same watch is waiting for its server-shaped replacement plan. */
  audioShapingReplacing?: boolean;
  audioShaping?: {
    values: import('@vela/protocol/types').AudioShaping;
    paths: import('@vela/core').AudioShapingRoutes;
    choose(changes: Partial<import('@vela/protocol/types').AudioShaping>): void;
  };
  /** The heading: the title, or "Season 1, Episode 2: Name". */
  title: string;
  playingTitle?: PlayingTitleFacts;
  /** Whether a pushed watch can take Back; another watch may cover it. */
  routeFocused?: boolean;
  backExits?: boolean;
  cast?: { people: readonly Person[]; openPerson?(person: Person): void };
  /** The playback host supports low-cost seeks during a VOD drag. */
  liveScrubSeek?: boolean;
  /** Host PiP support before the first media snapshot. */
  pipSupported?: boolean;
  /** What the route asked to play (absent for a host that only has a plan). */
  target?: ChromeTarget;
  plan: PlaybackPlan | null;
  sessionCompleted?: boolean;
  snapshot: Snapshot | null;
  localSeekInProgress?: boolean;
  /** The watch's sound intent remains available while the next player's snapshot is pending. */
  sound?: PlaybackSound;
  startFailure: StartFailure | null;
  /** A refused start being asked again on the server's terms (never an endless wait). */
  retrying?: StartRetrying | null;
  /** A failure the view reported through onError. */
  failure: Failure | null;
  /** The last command the engine or the server refused, in words ("" when none). */
  actionError: string;
  liveRecoveryNotice?: string;
  reconnectingPicture?: boolean;
  /** The session stepped down to a server transcode the network can carry (delivery.ts), for a moment. */
  qualityNotice?: string;
  /** Only the quality command currently awaiting acknowledgement. */
  pendingQualityId?: string;
  pendingVersionId?: string;
  versionMessage: string;
  automaticPath?: boolean;
  /** The viewer paused, also while the title still loads or buffers. */
  heldPaused?: boolean;
  pictureInPictureWindow?: boolean;
  restoringVersionCursor?: { position: number; duration?: number };
  /** Increments when an explicitly pinned original disappears; the chrome opens version choices. */
  /** The chrome rests out of sight (no bars, menu or info card): the clock need not be drawn every second. */
  chromeQuiet?(quiet: boolean): void;
  /** The engine's latest report, drawn or not: a chrome coming back up shows the clock as it is now. */
  latestSnapshot?(): Snapshot | null;
  /** Seek landings observed before clock-only snapshots are paced for chrome. */
  landedSeeks?: number;
  /** The viewer pinned the performance stats over the picture: kept through auto-hide, source changes and
   * the next episode, cleared when the watch is left. */
  statsPinned?: boolean;
  pinStats?(pinned: boolean): void;
  nativePlayIntent?(paused: boolean): void;
  nativeSeekIntent?(seconds: number, reason?: SeekReason): void;
  send(command: CommandInput): void;
  switchVersion(versionId: string): void;
  useAutomaticVersion?(): void;
  /** A title still waiting for a playback plan can start a new request with a different version. */
  startVersion?: { selected?: string; choose(versionId: string): void };
  /** The quality menu opened: re-read the session's versions (the plan prop shows the result). */
  refreshVersions?(): void;
  close(): void;
  /** Video title facts and the route's navigation for returning to detail at EOF. */
  endReturn?: {
    title: Pick<import('@vela/core').Card, 'id' | 'kind' | 'media' | 'showId'>;
    nextKnown: boolean;
    open(titleId: string, sessionId: string): void;
  };
  disc?: { topMenu?: () => void; popupMenu?: () => void; stop(): void };
  retry(): void;
  useAutomatic?(): void;
  /** Counts a live channel's returns to the foreground that should play at the edge again (0 until one). */
  returnedLive?: number;
  /** The timeline reads and follows trickplay sheets while a preview is visible. A new value for
   * another source, or once they are no longer offered: what came from the old one is no longer shown. */
  thumbnail?: {
    frame(seconds: number): TrickplayFrame | null;
    /** This very place's frame, never an earlier one: null where there is none, else its sheet, the
     * frame if that is held, and whether the sheet is being read. `read` has it read if needed. */
    own(seconds: number, read: boolean): { sheet: number; frame: TrickplayFrame | null; reading: boolean } | null;
    /** The viewer rests here: have the frames made if there are none. The milliseconds after which
     * that may be asked, if it is too early now, else 0. */
    ask?(seconds: number): number;
    subscribe(listener: () => void): () => void;
  };
  /** This device's streaming cap on each network and whether the network is metered now; a change
   * applies from the next start. */
  streaming?: { settings: StreamingSettings; metered: boolean; set(next: Partial<StreamingSettings>): void };
  /** The watch's sleep timer: pause after some minutes, or at the end of what is playing. */
  sleep?: { value: Sleep; set(mode: SleepMode, minutes?: number): void };
  /** What is playing is an episode (its sleep choice names the episode). */
  episode?: boolean;
  /** A phone's or tablet's picture fits the screen or fills it (this device's setting); absent elsewhere. */
  picture?: { fill: boolean; set(fill: boolean): void };
  /** An episode's next one, once known (null: none, or not an episode). */
  nextEpisode?: NextEpisode | null;
  nextEpisodePending?: boolean;
  /** Upcoming episodes for the paused Play Queue rail (absent when not an episode or none follow). */
  playQueue?: PlayQueue | null;
  autoplaySleepEnded?: boolean;
  playbackChoices?: PlaybackChoices;
  setPlaybackChoice?<K extends keyof PlaybackChoices>(key: K, value: PlaybackChoices[K]): void;
  autoplay?: {
    enabled: boolean;
    promptAfter: number;
    setEnabled(enabled: boolean): void;
    setPromptAfter(count: 0 | 3 | 5): void;
  };
}

export const PlayerChromeContext = createContext<PlayerChromeState | null>(null);

/** The chrome's state, or null outside a watch route (the widget then draws nothing). */
export function usePlayerChrome(): PlayerChromeState | null {
  return useContext(PlayerChromeContext);
}
