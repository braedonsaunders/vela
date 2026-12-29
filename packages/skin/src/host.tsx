// What every skin node and widget reads: the host (document, view state, actions, images), the
// inherited text rows, and the nearest group's hover and focus. Widgets import these hooks; the
// renderer provides them.
import type { ImageSource } from 'expo-image';
import { createContext, use, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Action } from '@vela/protocol/skin';
import type { Measure, Viewport } from './css';
import type { ResolvedDocument } from './resolve';
import { textStyle } from './translate';
import { ROOT_TEXT, type InheritedText } from './text-inheritance';
import type { Ctx, Env } from './vocabulary';
import { HostReader, HostSource } from './host-source';
import type { groupLookStore } from './group-look';
export { HostReader, HostSource } from './host-source';

export type PrimaryInput = 'touch' | 'pointer' | 'remote';

export interface TileArtwork {
  download(uri: string): Promise<boolean>;
  View: React.ComponentType<import('react-native').ViewProps & { uri: string; contain: boolean; cornerRadius: number; onLoadError?: (event: { nativeEvent: { uri: string } }) => void }>;
}

/** What the app gives the renderer. Areas add their capabilities (a live controller, the player
 * view) by augmenting this interface from their own files. */
export interface SkinHost {
  tileArtwork?: TileArtwork;
  pagePaint?: import('./page-paint').PagePaintSurface;
  nativeCollections?: import('./collection/contract').NativeCollections;
  collectionDiagnostics?: boolean;
  doc: ResolvedDocument;
  /** Native font registration changes styles even when the document and viewport match. */
  fontRevision?: number;
  env: Env;
  viewport: Viewport;
  playerPointer?: boolean;
  /** Select files when this host has a document picker. */
  pickMusicImportFiles?(formats: readonly import('@vela/core').PlaylistImportFormat[]): Promise<import('@vela/core').PickedPlaylistImportFile[]>;
  /** The host's primary input: `touch` (a finger on the screen), `pointer` (a mouse or trackpad) or
   * `remote` (a television's). The player's phone geometry keys on it; absent, a pointer. */
  primaryInput?: PrimaryInput;
  /** Native focus events are delivered to a UI worklet. */
  nativeFocusPaint?: boolean;
  /** The host forwards reserved directional keys from a windowed grid. */
  nativeGridIntent?: boolean;
  /** Views receive pointer events (onPointerDown, onPointerCancel with a pointer type). */
  pointerEvents?: boolean;
  dispatch(action: Action, arg: string): void;
  reportImpression?(receipt: string, visibleMilliseconds: number): void;
  stepHero?(direction: -1 | 1): void;
  /** Screens (renderer 19): a press inside a screen or surface document, its arguments filled.
   * When present it receives every press drawn with a screen scope instead of `dispatch`. */
  screenPress?(press: ScreenPress): void;
  pinScreenParam?(name: string, value: string): void;
  allowScreenActivation?(): boolean;
  /** Refusal reason for an external link, using the control's tracked record reader when drawing. */
  screenLinkRefusal?(href: string | undefined, read?: NonNullable<Ctx['screen']>['record']): string | null;
  /** A canonical web destination for a navigation action; absent for non-navigation actions. */
  href?(action: Action, arg: string): string | undefined;
  /** An image source for a document path. A grouped result's artwork is scoped to its server. */
  image(src: string, searchServerId?: string): ImageSource | number | undefined;
  openRow?(row: import('@vela/core').Row): void;
  rowHref?(row: import('@vela/core').Row): string;
  refreshHeroArtwork?(id: string): Promise<{ backdrop: string; poster: string } | undefined>;
  setQuery(query: string): void;
  submitSearch?(query: string): void;
  setFlag(flag: string, on: boolean): void;
  /** Ask for the next page of a row, home, a library or a collection (the `sentinel` widget). */
  loadMore(on: 'row' | 'home' | 'library' | 'collection', id: string): void;
  /** A pointer is over, focus is on or a press began on a control with this press: the app may
   * read ahead what it will open (a section's first page). Never navigates. */
  prefetch?(action: Action, arg: string): void;
  /** Native touch pull-to-refresh for the current route, when it has a refreshable answer. */
  refresh?(): void;
  refreshing?: boolean;
  /** Where the shell draws the route (slot `children`). */
  children?: ReactNode;
  /** App-supplied controls beside the media title frame's own Close. */
  mediaTitleActions?: ReactNode;
}

/** A press argument as a plugin action takes it (protocol ScreenActionArg). */
export type ScreenArg = string | number | boolean | string[];

/** A screen document's press, filled where it was drawn (docs/plugin-screens.md: Actions). */
export interface ScreenPress {
  action: Action;
  arg: string;
  /** Text, or the raw value of an argument written as one hole (a boolean, a number, a list of text). */
  args: Record<string, ScreenArg>;
  optimistic?: { record?: string; source?: string; path: string; value: unknown };
  /** The pressed control's identity (its id, test id or label), for its busy state. */
  control: string;
}

export type { InheritedText } from './text-inheritance';
export interface GroupState {
  hover: boolean;
  focus: boolean;
  /** A nested control may still report group focus through React. */
  childFocused?: boolean;
  /** A menu in another window can obscure the card without sending a native blur. */
  hideFocus?: boolean;
}

/** A route tree's host as its nodes read it (TrackedHost); any other provider gives a plain host. */
export const HostContext = createContext<SkinHost | HostSource | null>(null);
/** The app's viewport is available to chrome outside a resolved skin route. */
export const AppViewportContext = createContext<Viewport | null>(null);

export const InheritedContext = createContext<InheritedText>(ROOT_TEXT);
export const GroupContext = createContext<ReturnType<typeof groupLookStore> | null>(null);

/** Subscribe only to the interaction used by a node's authored look. */
export function useGroupState(mask: number): GroupState | null {
  const group = mask ? use(GroupContext) : null;
  const subscribe = useCallback((listener: Listener) => group?.subscribe(mask, listener) ?? unsubscribed, [group, mask]);
  const snapshot = useCallback(() => group?.snapshot(mask) ?? null, [group, mask]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useHost(): SkinHost {
  const value = useContext(HostContext);
  const tracked = useTrackedHost(value instanceof HostSource ? value : null);
  if (tracked) return tracked;
  if (!value) throw new Error('Skin nodes draw inside <SkinRoot>');
  return value as SkinHost;
}

/** As useHost, or null outside any host (a guide over the player). */
export function useOptionalHost(): SkinHost | null {
  const value = useContext(HostContext);
  const tracked = useTrackedHost(value instanceof HostSource ? value : null);
  return tracked ?? (value as SkinHost | null);
}

type Listener = () => void;
const unsubscribed = () => {};
const noVersion = () => 0;

function useTrackedHost(source: HostSource | null): SkinHost | null {
  const reader = useRef<HostReader | null>(null);
  if (source && reader.current?.source !== source) reader.current = new HostReader(source);
  const current = source ? reader.current : null;
  const subscribe = useCallback((notify: Listener) => (current ? current.source.subscribe(notify) : unsubscribed), [current]);
  const snapshot = current ? current.snapshot : noVersion;
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return current ? current.host : null;
}

/** Gives a tree its host through a tracked source (see useHost). */
export function TrackedHost({ host, children }: { host: SkinHost; children: ReactNode }) {
  const [source] = useState(() => new HostSource(host));
  // Nodes drawn in this pass read the host being drawn; the rest hear of it once it is committed.
  source.latest = host;
  useLayoutEffect(() => source.publish(host), [source, host]);
  return <HostContext.Provider value={source}>{children}</HostContext.Provider>;
}

/** The text rows in force where a widget draws, translated: colour, font, size, spacing. */
export function useInheritedText() {
  const host = useHost();
  const text = useContext(InheritedContext);
  return textStyle(text.rows, measure(host.viewport, text.fontSize));
}

export function measure(viewport: Viewport, fontSize: number): Measure {
  return { viewport, fontSize, axis: 'x' };
}

/** A widget: its document parameters (strings already filled) and the binding context it sits in.
 * The renderer draws the node's own box (style, motion, inherited text) around it. */
export interface WidgetProps {
  params: Record<string, string>;
  ctx: Ctx;
}
export type { Ctx, Env };

/** A widget's own hover and focus, which its node's hover and focus looks follow (a text field's
 * focus ring, say). Call report from the widget's own onFocus/onBlur and hover handlers. */
export interface WidgetInteraction { report(kind: 'hover' | 'focus', on: boolean): void }
export const WidgetInteractionContext = createContext<WidgetInteraction>({ report: () => undefined });
export function useWidgetInteraction(): WidgetInteraction {
  return useContext(WidgetInteractionContext);
}
