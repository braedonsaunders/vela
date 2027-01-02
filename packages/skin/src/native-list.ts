import type { GuideChannelFailure } from './widgets/guide/channel-failure';
import type { GuideChannelStar } from './widgets/guide/channel-star';
import { createContext, useContext, type ComponentType } from 'react';
import type { ViewProps } from 'react-native';

export interface ListRow {
  id: string;
  title: string;
  kind?: 'choice' | 'action' | 'channel' | 'track' | 'heading';
  detail?: string;
  extra?: string;
  leading?: string;
  icon?: { paths: readonly string[]; stroke?: boolean };
  trailing?: string;
  image?: string;
  checked?: boolean;
  marked?: boolean;
  status?: Pick<GuideChannelFailure, 'label' | 'text' | 'sign' | 'fill' | 'ink' | 'pill' | 'minSize' | 'tileFraction' | 'inset'>;
  warning?: boolean;
  pending?: boolean;
  disabled?: boolean;
  progress?: number;
  label?: string;
  testID?: string;
  accessory?: string;
  album?: string;
  favoriteAction?: string;
}

export interface ListLook {
  height: number;
  ink: string;
  secondary: string;
  accent: string;
  warning?: string;
  focus: string;
  focusInk?: string;
  focusEdge?: string;
  selected?: string;
  background?: string;
  separator?: string;
  imageBackground?: string;
  font?: string;
  titleSize: number;
  titleWeight?: string;
  titleLines?: number;
  nameMotion?: { rest: number; pause: number; minimum: number; speed: number; again: number };
  detailSize?: number;
  padding?: number;
  gap?: number;
  radius?: number;
  inset?: number;
  imageWidth?: number;
  imageHeight?: number;
  imageRadius?: number;
  logoStar?: GuideChannelStar;
  centred?: boolean;
  check?: 'leading' | 'trailing';
}

export interface ListUpdate {
  index: number;
  row: ListRow;
}

export interface ListWindow {
  first: number;
  last: number;
  offset: number;
  height: number;
}

export interface ListEvent {
  id: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeListProps extends ViewProps {
  rows: readonly ListRow[];
  /** Overrides over the current lineup. Each window is complete, so React may skip an intermediate one. */
  updates?: readonly ListUpdate[];
  look: ListLook;
  selected?: string;
  initialFocus?: string;
  autoFocus?: boolean;
  trap?: boolean;
  columns?: number;
  active?: boolean;
  still?: boolean;
  bottomPadding?: number;
  statusBarTop?: boolean;
  toTop?: number;
  onPick(event: ListEvent): void;
  onRowFocus?(event: ListEvent): void;
  onRowMenu?(event: ListEvent): void;
  onRowAction?(event: ListEvent & { action: 'album' | 'favorite' }): void;
  onClose?(): void;
  onSide?(direction: 'left' | 'right'): void;
  immediateFocus?: boolean;
  onWindow?(window: ListWindow): void;
}

export const NativeListContext = createContext<ComponentType<NativeListProps> | undefined>(undefined);
export const useNativeList = () => useContext(NativeListContext);

/**
 * The list for pop-ups, and for pages that set choices or tracks beside buttons and fields. A host whose remote
 * can't get into its native list there supplies none, and every row is a plain control.
 */
export const NativeMixedListContext = createContext<ComponentType<NativeListProps> | undefined>(undefined);
export const useNativeMixedList = () => useContext(NativeMixedListContext);
