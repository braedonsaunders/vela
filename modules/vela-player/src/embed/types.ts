// VelaEmbedView: one embedded web player (a trailer in YouTube's privacy-enhanced embed) in a frame the
// app sized. The caller validates every URL it passes (packages/core/src/trailer-embed.ts); the view only
// loads that player and relays what the player posts. It never navigates anywhere else.
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';

export interface VelaEmbedViewProps {
  /** The player URL: the iframe on the web, the one frame the native host page may load. */
  playerUrl: string;
  /** Interactive apps use an opaque web iframe or a dedicated native webview document. */
  interactive?: boolean;
  /** The most recent request, carrying its own unique bridge ID. */
  command?: string;
  /** Latest layout event, with a host-only key for deduplicating delivery. */
  layout?: { key: string; message: string };
  /** Optional best-effort final notification from a browser host during pagehide. */
  pageHideMessage?: string;
  /** Public controller hints a LAN listener sends to paired phones. */
  companionBundle?: string;
  /** The host forwards physical controller actions only during active use. */
  inputActive?: boolean;
  /** On the web, physical keys the player declared for its own input handling. */
  keyboardCodes?: readonly string[];
  /** The app is hidden. Close native pairings and suspend physical input immediately. */
  suspended?: boolean;
  /** Open or close the app's own menu. This does not go through the player. */
  onMenuRequest?(): void;
  /** Posted to the player frame (to its origin) every 250 ms until it first answers (the web). */
  handshake: string;
  /** Native: the host page that frames the player, and the origin it loads under. */
  page: string;
  pageOrigin: string;
  /** A string message from the player frame. */
  onMessage(data: string): void;
  /** The view could not show the player (its page failed to load, or the web view process ended). */
  onFailure(reason: string): void;
  onLayout?(event: LayoutChangeEvent): void;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}
