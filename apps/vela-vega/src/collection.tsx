import { memo, useMemo, useRef, useState, type ComponentProps, type ComponentType, type RefAttributes } from 'react';
import { I18nManager, PixelRatio, View, useWindowDimensions, type NativeSyntheticEvent } from 'react-native';
import register from '@amazon-devices/react-native-kepler/Libraries/Utilities/registerGeneratedViewConfig';
import type { NativeCollectionProps, NativeCollections } from '@vela/skin/src/collection/contract';
import type { ListEvent, ListWindow, NativeListProps } from '@vela/skin/src/native-list';
import { sendSurfaceCommand, useSurfaceArtwork, type ArtworkRequest } from './surface-artwork';
import { hasVegaSurface } from './surface-availability';

type WireEvent<T> = (event: NativeSyntheticEvent<T>) => void;
type ArtworkEvents = { onVelaArtwork?: WireEvent<ArtworkRequest> };
type CollectionWire = Omit<NativeCollectionProps, 'layout' | 'patches' | 'command' | 'diagnostics' | 'refreshing' | 'pullEnabled' | 'onPull'> & ArtworkEvents & {
  layoutJSON: string;
  patchesJSON: string;
  commandJSON: string;
  hostFocus: number;
  headerHeight: number;
};
type ListWire = Omit<NativeListProps, 'rows' | 'updates' | 'look' | 'selected' | 'initialFocus' | 'autoFocus' |
  'trap' | 'columns' | 'active' | 'still' | 'bottomPadding' | 'statusBarTop' | 'toTop' | 'onPick' |
  'onRowFocus' | 'onRowMenu' | 'onRowAction' | 'onClose' | 'onWindow'> & ArtworkEvents & {
  listDataJSON: string;
  listUpdatesJSON: string;
  listPaletteJSON: string;
  listOptionsJSON: string;
  hostFocus: number;
  surfaceActive: boolean;
  onPick?: WireEvent<ListEvent>;
  onRowFocus?: WireEvent<ListEvent>;
  onRowMenu?: WireEvent<ListEvent>;
  onRowAction?: WireEvent<ListEvent & { action: 'album' | 'favorite' }>;
  onClose?: WireEvent<unknown>;
  onWindow?: WireEvent<ListWindow>;
};

const artwork = ['velaArtwork', 'onVelaArtwork'] as const;

const available = hasVegaSurface('collectionAvailable');

function surface<P extends object>(name: string, attrs: string[], eventNames: ReadonlyArray<readonly [string, string]>) {
  if (!available) return undefined;
  const bubblingEventTypes = Object.fromEntries([...eventNames, artwork].flatMap(([event, prop]) => {
    const registration = { phasedRegistrationNames: { bubbled: prop, captured: prop + 'Capture' } };
    return [[event, registration], ['top' + event[0]!.toUpperCase() + event.slice(1), registration]];
  }));
  register(name, {
    uiViewClassName: name,
    validAttributes: Object.fromEntries(attrs.map(attr => [attr, true])),
    bubblingEventTypes,
  });
  return name as unknown as ComponentType<P & RefAttributes<View>>;
}

const Collection = surface<CollectionWire>('VelaCollection', ['layoutJSON', 'patchesJSON', 'commandJSON',
  'hostFocus', 'headerHeight'], [
  ['collectionApplied', 'onApplied'], ['collectionRange', 'onRange'], ['collectionItemFocus', 'onItemFocus'],
  ['collectionItemBlur', 'onItemBlur'], ['collectionItemPress', 'onItemPress'], ['collectionItemLongPress', 'onItemLongPress'],
  ['collectionLanePress', 'onLanePress'], ['collectionReachEdge', 'onReachEdge'], ['collectionScroll', 'onCollectionScroll'],
]);

const List = surface<ListWire>('VelaList', ['listDataJSON', 'listUpdatesJSON', 'listPaletteJSON',
  'listOptionsJSON', 'hostFocus', 'surfaceActive'], [
  ['collectionPick', 'onPick'], ['collectionRowFocus', 'onRowFocus'], ['collectionRowMenu', 'onRowMenu'],
  ['collectionRowAction', 'onRowAction'], ['collectionClose', 'onClose'], ['collectionWindow', 'onWindow'],
]);

const HomeScroll = surface<ComponentProps<NonNullable<NativeCollections['HomeScroll']>>>('VelaHomeScroll', [], []);

const CollectionSurface = memo(function CollectionSurface({
  layout, patches, command, diagnostics: _diagnostics, refreshing: _refreshing, pullEnabled: _pullEnabled,
  onPull: _onPull, children, onItemLongPress, ...props
}: NativeCollectionProps) {
  const ref = useRef<View>(null);
  const onArtwork = useSurfaceArtwork(ref);
  const [headerHeight, setHeaderHeight] = useState(0);
  const focusRequest = useMemo(() => {
    if (!command) return -1;
    const parsed = JSON.parse(command) as { serial: number; focus?: boolean };
    return parsed.focus ? parsed.serial : -1;
  }, [command]);
  if (!Collection) return null;
  return <Collection {...props} ref={ref}
    layoutJSON={layout} patchesJSON={patches ?? ''} commandJSON={command ?? ''}
    hostFocus={focusRequest} headerHeight={children ? headerHeight : 0}
    accessible={props.accessible ?? true} accessibilityRole={props.accessibilityRole ?? 'button'}
    onAccessibilityTap={props.onAccessibilityTap ?? (() => sendSurfaceCommand(ref, 'activate'))}
    onItemLongPress={onItemLongPress} onVelaArtwork={onArtwork}>
    {children && <View collapsable={false} style={{ position: 'absolute', top: 0, left: 0, right: 0 }}
      onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}>{children}</View>}
  </Collection>;
});

export const nativeCollections: NativeCollections | undefined = Collection
  ? { NativeRows: CollectionSurface, NativeGrid: CollectionSurface, HomeScroll, clampHomeScroll: true, windowHomeShelves: true } : undefined;

let generation = 0;
export const NativeList: ComponentType<NativeListProps> | undefined = List && memo(function NativeList({
  rows, updates, look, selected = '', initialFocus = selected, autoFocus = false, trap = autoFocus,
  columns = 1, active = true, still = false, bottomPadding = 0, statusBarTop: _statusBarTop, toTop = 0,
  onPick, onRowFocus, onRowMenu, onRowAction, onClose, onWindow, ...view
}: NativeListProps) {
  const ref = useRef<View>(null);
  const onArtwork = useSurfaceArtwork(ref);
  const { fontScale } = useWindowDimensions();
  const data = useMemo(() => {
    const base = ++generation;
    return { base, json: JSON.stringify({ generation: base, rows }) };
  }, [rows]);
  const patch = useMemo(() => JSON.stringify({ base: data.base, generation: ++generation, updates: updates ?? [] }), [data.base, updates]);
  const palette = useMemo(() => JSON.stringify(look), [look]);
  const options = useMemo(() => JSON.stringify({
    selected, initialFocus, trap, columns, active, still, bottomPadding, toTop, rtl: I18nManager.isRTL,
    fontScale: fontScale || PixelRatio.getFontScale(), hasRowMenu: !!onRowMenu, dismissible: !!onClose,
    observeFocus: !!onRowFocus, observeWindow: !!onWindow,
  }), [selected, initialFocus, trap, columns, active, still, bottomPadding, toTop,
    fontScale, !!onRowMenu, !!onClose, !!onRowFocus, !!onWindow]);
  if (!List) return null;
  return <List {...view} ref={ref} listDataJSON={data.json} listUpdatesJSON={patch} listPaletteJSON={palette}
    listOptionsJSON={options} surfaceActive={active} hostFocus={autoFocus && active ? data.base : -1}
    accessible={view.accessible ?? active} accessibilityRole={view.accessibilityRole ?? 'button'}
    onAccessibilityTap={view.onAccessibilityTap ?? (() => sendSurfaceCommand(ref, 'activate'))}
    onPick={event => onPick(event.nativeEvent)} onVelaArtwork={onArtwork}
    onRowFocus={onRowFocus && (event => onRowFocus(event.nativeEvent))}
    onRowMenu={onRowMenu && (event => onRowMenu(event.nativeEvent))}
    onRowAction={onRowAction && (event => onRowAction(event.nativeEvent))}
    onClose={onClose} onWindow={onWindow && (event => onWindow(event.nativeEvent))} />;
});
