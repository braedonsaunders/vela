import { createElement, memo, useMemo, type ComponentType } from 'react';
import { I18nManager, Platform, processColor, useWindowDimensions, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import type { ListEvent, ListRow, ListWindow, NativeListProps } from '@vela/skin/src/native-list';

type ViewEvent<T> = (event: NativeSyntheticEvent<T>) => void;

interface WireProps extends ViewProps {
  data: string;
  updates: string;
  palette: string;
  selected: string;
  initialFocus: string;
  autoFocus: boolean;
  trap: boolean;
  columns: number;
  active: boolean;
  still: boolean;
  rtl: boolean;
  fontScale: number;
  bottomPadding: number;
  statusBarTop: boolean;
  toTop: number;
  diagnostics: boolean;
  dismissible: boolean;
  observeFocus: boolean;
  observeWindow: boolean;
  hasRowMenu: boolean;
  onPick: ViewEvent<ListEvent>;
  onRowFocus?: ViewEvent<ListEvent>;
  onRowMenu?: ViewEvent<ListEvent>;
  onRowAction?: ViewEvent<ListEvent & { action: 'album' | 'favorite' }>;
  onClose?: ViewEvent<unknown>;
  sideKeys: boolean;
  immediateFocus: boolean;
  onSide?: ViewEvent<{ side: 'left' | 'right' }>;
  onWindow?: ViewEvent<ListWindow>;
}

const native = (Platform.OS === 'android' || Platform.OS === 'ios') && requireOptionalNativeModule('VelaList');
const Surface = native ? requireNativeViewManager<WireProps>('VelaList') : undefined;
const colours = ['ink', 'secondary', 'accent', 'warning', 'focus', 'focusInk', 'focusEdge', 'selected', 'background', 'separator', 'imageBackground'] as const;
const diagnostics = process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1';
let generation = 0;

function encodeRow(row: ListRow) {
  const { status } = row;
  return status ? { ...row, status: { ...status, fill: processColor(status.fill), ink: processColor(status.ink) } } : row;
}

export const NativeList: ComponentType<NativeListProps> | undefined = Surface ? memo(function List({
  rows, updates, look, selected = '', initialFocus = selected, autoFocus = false, trap = autoFocus, columns = 1, active = true, still = false,
  bottomPadding = 0, statusBarTop = false, toTop = 0, onPick, onRowMenu, onRowAction, onRowFocus, onClose, onSide, immediateFocus = false, onWindow, ...view
}: NativeListProps) {
  const { fontScale } = useWindowDimensions();
  const lineup = useMemo(() => {
    const serial = ++generation;
    return { serial, data: JSON.stringify({ generation: serial, rows: rows.map(encodeRow) }) };
  }, [rows]);
  const patch = useMemo(() => JSON.stringify({ base: lineup.serial, generation: ++generation, updates: updates?.map(update => ({ ...update, row: encodeRow(update.row) })) ?? [] }), [lineup.serial, updates]);
  const palette = useMemo(() => {
    const paint: Record<string, unknown> = { ...look };
    for (const key of colours) if (look[key] !== undefined) paint[key] = processColor(look[key]);
    return JSON.stringify(paint);
  }, [look]);
  return createElement(Surface, {
    ...view, data: lineup.data, updates: patch, palette, selected, initialFocus, trap, columns, active, still, autoFocus, bottomPadding, statusBarTop, toTop,
    rtl: I18nManager.isRTL, fontScale, diagnostics, dismissible: !!onClose, observeFocus: !!onRowFocus, observeWindow: !!onWindow, hasRowMenu: !!onRowMenu,
    onPick: event => onPick(event.nativeEvent),
    onRowMenu: onRowMenu && (event => onRowMenu(event.nativeEvent)),
    onRowAction: onRowAction && (event => onRowAction(event.nativeEvent)),
    onRowFocus: onRowFocus && (event => onRowFocus(event.nativeEvent)),
    // Without the event: a caller may take an optional argument of its own.
    onClose: onClose && (() => onClose()), immediateFocus, sideKeys: !!onSide, onSide: onSide && (event => onSide(event.nativeEvent.side)),
    onWindow: onWindow && (event => onWindow(event.nativeEvent)),
  });
}) : undefined;
