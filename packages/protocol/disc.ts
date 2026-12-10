// Disc menus, contract v1 (docs/disc-menus.md). Ether runs the disc; clients draw and send input.
import type { Feature, ID, PlaybackPlan, ProtocolError } from './types';

export type DiscFormat = 'dvd' | 'hdmv' | 'bdj';

/** features.discMenus */
export interface DiscMenusFeature extends Feature { version: 1; formats: DiscFormat[] }

/** Title.disc: the title has a version whose disc menus can run (set even when Auto plays another version). */
export interface TitleDisc { format: 'dvd' | 'bluray'; menus: 'scene' | 'stream' | 'none';
  /** The menu engine required by this offer. Omitted when unknown. */
  menuFormat?: DiscFormat;
  /** The disc version (TitleVersions id), if known. An unverified offer may omit it. */
  versionId?: ID }

export interface DiscSessionRequest {
  idempotencyKey: string;
  titleId: ID;
  /** An explicit title version (TitleVersions). When omitted, the server chooses a disc backup
   * for this title and can try another backup. */
  versionId?: ID;
  /** `firstPlay` runs the disc from insertion (warnings, trailers, then the menu), as a player would.
   * `topMenu` jumps straight to the main menu. */
  start: 'firstPlay' | 'topMenu';
  /** The client's drawing surface in device-independent pixels, so `stream` mode renders at the right size. */
  viewport: { width: number; height: number };
  /** The client can hit-test pointer and touch input (desktop, phone, tablet, web). */
  pointer: boolean;
  /** The disc's preferred menu and audio language (ISO 639-1), when the viewer has one. */
  language?: string;
}

export interface DiscSession {
  id: ID;
  titleId: ID;
  format: DiscFormat;
  /** Increases on every state change. Input carries the revision it was decided against. */
  revision: number;
  state: DiscState;
  /** Chapters of the disc's current title, when known (a menu's "scene selection" still comes from the disc). */
  title?: { number: number; chapters: number; name?: string };
}

export type DiscState = {
  /** The session is polling toward its first interactive state. */
  preparing?: boolean;
  progressHint?: 'indexing_disc' | 'opening_disc' | (string & {});
  /** Fraction of disc preparation completed, from 0 to 1. */
  progress?: number;
  /** The Vela error returned when asynchronous preparation ends in failure. */
  error?: ProtocolError & { detail?: Record<string, unknown> };
} & (
  | { mode: 'scene'; scene: MenuScene }
  | { mode: 'stream'; stream: DiscStream }
  | { mode: 'play'; plan: PlaybackPlan;
      /** The disc has a menu the viewer can call up during playback. */
      menus: { top: boolean; popup: boolean } }
  | { mode: 'ended'; reason: 'stopped' | 'error'; message?: string });

export interface Rect { x: number; y: number; width: number; height: number }

/** A frame list in one PNG atlas. A single still is one frame. */
export interface Sprite {
  atlas: string;
  frames: { rect: Rect; durationMs: number }[];
  /** Repeat the frames; otherwise hold the last one. */
  loop: boolean;
}

export interface MenuScene {
  /** Stable for a menu page across revisions; a new id means a new page (clients may cross-fade). */
  id: string;
  /** The disc's coordinate space: 720x480 or 720x576 (DVD), 1920x1080 (Blu-ray). */
  width: number;
  height: number;
  /** The display aspect ratio of that space. */
  aspect: '4:3' | '16:9';
  /** Popup or menu drawn over the playing title: no background, the video keeps playing beneath. */
  overlay: boolean;
  background?:
    | { kind: 'video'; plan: PlaybackPlan; loop: boolean; still?: string }
    | { kind: 'still'; url: string };
  /** Menu audio that isn't part of the background video. */
  audio?: { url: string; loop: boolean };
  /** Non-button graphics in paint order (HDMV IG objects, DVD subpicture text), each at its own position. */
  layers: { id: string; rect: Rect; sprite: Sprite }[];
  buttons: MenuButton[];
  /** The button that has focus when the scene appears. */
  focus?: string;
  /** Button sounds (HDMV sound.bdmv), short clips played by the client. */
  sounds?: Record<string, string>;
}

export interface MenuButton {
  id: string;
  rect: Rect;
  normal?: Sprite;
  selected?: Sprite;
  activated?: Sprite;
  neighbours: { up?: string; down?: string; left?: string; right?: string };
  /** Activates as soon as it is selected (HDMV auto-action). */
  autoActivate?: boolean;
  disabled?: boolean;
  /** Keys into MenuScene.sounds. */
  selectSound?: string;
  activateSound?: string;
  /** The number key that selects it (DVD/HDMV button numbers start at 1). */
  number?: number;
  /** Accessible name when the disc gives one; clients fall back to "Button <number>". */
  label?: string;
}

export interface DiscStream {
  /** A live, low-latency rendering of the disc's own graphics and video, through the normal player. */
  plan: PlaybackPlan;
  width: number;
  height: number;
  /** The viewer and disc runtime can exchange pointer input. */
  pointer: boolean;
  /** The authored page's pointer support and most recent tap outcome, when the runtime knows them. */
  touch?: {
    planeWidth: number;
    planeHeight: number;
    targets?: Rect[];
    pointerUnsupported: boolean;
    lastTap?: { number: number; strategy: 'pointer' | 'focus-component' | 'focus-walk' | 'unsupported' };
  };
}

export type DiscKey =
  | 'up' | 'down' | 'left' | 'right' | 'ok' | 'back'
  | 'topMenu' | 'popupMenu' | 'red' | 'green' | 'yellow' | 'blue'
  | 'play' | 'pause' | 'stop' | 'next' | 'previous'
  | `digit${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

export type DiscInput = { idempotencyKey: string; revision: number } & (
  | { action: 'select'; button: string }
  | { action: 'activate'; button: string }
  | { action: 'key'; key: DiscKey }
  /** Stream mode: x and y in 0..1 of the stream's frame. */
  | { action: 'pointer'; x: number; y: number; kind: 'move' | 'press' }
  /** Play mode: the title reached its end, or the viewer stopped at a position. The VM continues from there. */
  | { action: 'playback'; event: 'ended' | 'stopped'; positionSeconds: number }
);
