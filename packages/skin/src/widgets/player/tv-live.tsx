import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { findNodeHandle, Platform, Text, View, type ViewStyle } from 'react-native';
import { guideClockChannel, guideClockEpoch, guideClockRows, guideFavouriteRows, guideGroupRows, guideRowById, msg, projectedGuideGroup, type GuideChannel } from '@vela/core';
import { useHost } from '../../host';
import { isTvFormFactor } from '../../tv-focus';
import { composite } from '../guide/contrast';
import { useLiveContext, useLiveView } from '../guide/live';
import { useGuideLook } from '../guide/look';
import { LogoTile, Press } from '../guide/parts';
import { gutter, railId } from '../guide/geometry';
import { useSharedGuideNameMotion } from '../guide/shared-name-motion';
import { restoreTvPanelFocus } from '../guide/tv-panel-focus';
import { TvLivePanel } from '../guide/tv-panel';
import type { PlayerLook } from './look';
import { TvChannelName } from './tv-channel-name';
import { focusPlayerButton, NativePlayerCard, PLAYER_CARD_OUTLINE } from './button';
import type { ControlsButtonView } from './native-controls-contract';
import { namedTarget } from '../../escape';
import { PICTURE_TEST_ID, SCRUBBER_TEST_ID } from './remote-actions';
import { recentLiveChannels, tvLivePanelKey, tvLivePlayerAction, type TvLivePanelKind } from './tv-live-keys';

const ROW_ENTRY = 'player-live-channel-0';
const TO_GUIDE = 'player-live-open-guide';
const ROW_PREFIX = 'player-live-channel-';
/** The channel row's height as a design size: what it holds scales with the screen, and so does it. */
const LIVE_ROW_HEIGHT = 74;
export const liveRowHeight = (look: Pick<PlayerLook, 'size'>) => look.size(LIVE_ROW_HEIGHT);

/** Left on the bare picture opens the channels, without the controls. */
const QUIET_KEYS = ['left'] as const;

type LiveKey = 'up' | 'down' | 'left' | 'right' | 'select';

export function useTvLivePlayer(channel: string, enabled: boolean) {
  const active = isTvFormFactor() && enabled && !!channel;
  const [panel, setPanel] = useState<TvLivePanelKind | null>(null);
  const [group, setGroup] = useState<string>();
  const [listFocus, setListFocus] = useState<string>();
  const returnFocus = useRef<string | undefined>(undefined);
  const controlsFocus = useRef('player-toggle');
  const rowFocus = useRef(ROW_ENTRY);
  const rowPlace = useRef(ROW_ENTRY);
  const nativeFocus = useRef<string | undefined>(undefined);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const side = useCallback((key: 'left' | 'right' | 'back') => {
    const next = tvLivePanelKey(panelRef.current, key);
    panelRef.current = next;
    setPanel(next);
  }, []);
  const restore = useCallback((visible: boolean, picture: () => void, hasFocus: (id: string) => boolean) => {
    if (panel || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = undefined;
    let requested = target;
    let attempts = 0;
    return restoreTvPanelFocus(() => {
      if (target === PICTURE_TEST_ID || !visible) {
        requested = PICTURE_TEST_ID;
        picture();
      } else {
        // The channel tiles can remount one frame after the panel closes.
        const found = focusPlayerButton(target);
        if (!found && ++attempts >= 3) {
          requested = 'player-toggle';
          focusPlayerButton(requested);
        } else requested = target;
      }
    }, () => nativeFocus.current === requested || hasFocus(requested));
  }, [panel]);
  useLayoutEffect(() => {
    if (active) return;
    setPanel(null);
    setGroup(undefined);
    setListFocus(undefined);
    returnFocus.current = undefined;
  }, [active]);
  function key(key: LiveKey, focus: string | null | undefined, visible: boolean, controls: ReadonlySet<string>,
    show: () => void, tune: (key: string) => boolean, timeline?: () => boolean) {
    if (!active || panelRef.current) return false;
    const id = focus || nativeFocus.current;
    const where = !visible || id === PICTURE_TEST_ID ? 'picture'
      : id === SCRUBBER_TEST_ID ? 'timeline' : id === ROW_ENTRY ? 'row-start'
      : id?.startsWith(ROW_PREFIX) || id === TO_GUIDE ? 'row'
      : id && controls.has(id) ? 'controls' : 'other';
    // The timeline lies between them, so each keeps the place it is left from.
    if (id && key === 'up' && where === 'controls') controlsFocus.current = id;
    if (id && key === 'down' && (where === 'row' || where === 'row-start')) rowFocus.current = id;
    switch (tvLivePlayerAction(key, where, !!timeline)) {
      case 'show': show(); return true;
      case 'channels':
        returnFocus.current = id && id !== 'none' ? id : visible ? 'player-toggle' : PICTURE_TEST_ID;
        nativeFocus.current = undefined;
        // The kept place is for a visit to the groups and back; a new visit starts at the channel on air.
        setListFocus(undefined);
        side('left');
        return true;
      case 'previous': return tune('ChannelUp');
      case 'next': return tune('ChannelDown');
      case 'timeline': return timeline?.() ?? false;
      case 'row':
        return focusPlayerButton(rowFocus.current) || focusPlayerButton(ROW_ENTRY) || focusPlayerButton(TO_GUIDE);
      case 'controls':
        return focusPlayerButton(controlsFocus.current) || focusPlayerButton('player-toggle');
    }
    return false;
  }
  return { active, quietKeys: active ? QUIET_KEYS : undefined, panel: active ? panel : null, group, setGroup, listFocus, setListFocus, side, restore, key,
    // The host's own move from the wide timeline lands on a middle card; the row is entered where it was left.
    noteRowFocus: (id: string) => { nativeFocus.current = rowPlace.current = id; },
    /** The card a move up from the timeline goes to: where the row was last, else its first. */
    rowEntry: () => { const target = namedTarget(rowPlace.current) ?? namedTarget(ROW_ENTRY);
      return target && Platform.isTV ? findNodeHandle(target as never) ?? undefined : undefined; },
    noteRowBlur: (id: string) => { if (nativeFocus.current === id) nativeFocus.current = undefined; },
  };
}
export type TvLivePlayer = ReturnType<typeof useTvLivePlayer>;

function channelDescription(row: GuideChannel, epoch: number | undefined) {
  const now = guideClockChannel(row, epoch);
  return { id: row.id, kind: 'channel' as const, title: row.name, leading: row.number, image: row.logo,
    detail: now.now, progress: now.nowProgress / 100 };
}

export function TvLivePlayerRow({ channel, remote, bottom, look, timelineNode, onEntryNode, Card }: {
  channel: string; remote: TvLivePlayer; bottom: number; look: PlayerLook;
  /** The timeline below the cards: a TV that goes to the nearest middle would pass over so wide a bar. */
  timelineNode?: number;
  /** The card the timeline's own move up goes to, for the same reason. */
  onEntryNode(node: number | undefined): void;
  /** The host's own control, where it has one. */
  Card?: ControlsButtonView;
}) {
  const controller = useLiveContext()?.controller;
  const guide = useLiveView().guide;
  const guideLook = useGuideLook();
  const root = useRef<ComponentRef<typeof View>>(null);
  const { env } = useHost();
  const [selected, setSelected] = useState('');
  useSharedGuideNameMotion(root, !env.still, selected, 200);
  // The cards change with the channel and the place with focus: either draws the row again.
  useLayoutEffect(() => { onEntryNode(remote.rowEntry()); });
  useLayoutEffect(() => () => onEntryNode(undefined), [onEntryNode]);
  if (!controller) return null;
  const lineup = guide ? guideClockRows(guide) : [];
  const epoch = guideClockEpoch(guide);
  const tiles = recentLiveChannels(controller.recentWatchChannels(), channel, guide?.tuneOrder ?? [], 5)
    .flatMap(id => {
      const row = guideRowById(lineup, id);
      return row ? [channelDescription(row, epoch)] : [];
    });
  // These cards lie on the picture: the guide's highlights are thin inks and need the card under them.
  const focusFill = composite(guideLook.cellHover, look.popover);
  const channelFill = composite(guideLook.railOn, look.popover);
  const moved = (id: string, name: string, focused: boolean) => {
    if (focused) { setSelected(name); remote.noteRowFocus(id); }
    else { setSelected(current => current === name ? '' : current); remote.noteRowBlur(id); }
  };
  const card = (id: string, { name, label, lit, pick, style }: {
    /** The channel whose name slides while the card has the remote. */
    name: string; label: string; lit?: boolean; pick(): void; style: ViewStyle & { paddingHorizontal: number; paddingVertical?: number };
  }, children: ReactNode) => {
    const fill = lit ? channelFill : look.popover;
    const box: ViewStyle = { justifyContent: 'center', ...style };
    return Card ? <NativePlayerCard key={id} Surface={Card} look={look} id={id} label={label} fill={fill} focusFill={focusFill}
      nextDown={timelineNode} onFocusChange={focused => moved(id, name, focused)} onPress={pick}
      style={{ ...box, paddingHorizontal: style.paddingHorizontal + PLAYER_CARD_OUTLINE, paddingVertical: (style.paddingVertical ?? 0) + PLAYER_CARD_OUTLINE }}>
      {children}
    </NativePlayerCard> : <Press key={id} testID={id} focusID={id} nativeID={name ? railId(name) : undefined} nextFocusDown={timelineNode}
      label={label} onFocus={() => moved(id, name, true)} onBlur={() => moved(id, name, false)} onPress={pick}
      style={({ focused }) => ({
        ...box, flex: 1, minWidth: 0, borderWidth: PLAYER_CARD_OUTLINE, borderRadius: look.radiusControl,
        borderColor: focused ? look.accent : 'transparent', backgroundColor: focused ? focusFill : fill,
      })}>{children}</Press>;
  };
  return <View ref={root} testID="player-live-channel-row" pointerEvents="box-none" style={{
    position: 'absolute', left: look.gutter, right: look.gutter, bottom, height: liveRowHeight(look),
    flexDirection: 'row', gap: look.size(8), zIndex: 3,
  }}>
    {tiles.map((item, i) => card(`${ROW_PREFIX}${i}`, {
      name: item.id, label: [item.title, item.detail].filter(Boolean).join(', '), lit: item.id === channel,
      pick: () => controller.pickWatchChannel(item.id, channel),
      style: { paddingHorizontal: look.size(10), paddingVertical: look.size(6), gap: look.size(3) },
    }, <>
      <TvChannelName name={item.title} id={item.id} font={look.text(14, 650)} focused={selected === item.id} still={env.still} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: look.size(6), minWidth: 0 }}>
        <LogoTile look={guideLook} logo={item.image} name={item.title} channelId={item.id}
          width={look.size(36)} height={look.size(21)} padding={look.size(2)} size={look.size(9)} radius={look.size(4)} />
        <Text numberOfLines={1} style={[look.text(12, 400, look.inkSecondary), { flex: 1, minWidth: 0 }]}>{item.detail}</Text>
      </View>
      <View style={{ height: 2, backgroundColor: look.track }}>
        <View style={{ height: 2, width: `${Math.min(1, Math.max(0, item.progress)) * 100}%`, backgroundColor: look.accent }} />
      </View>
    </>))}
    {card(TO_GUIDE, { name: '', label: msg('live.guide'), pick: () => controller.openWatchGuide(),
      style: { paddingHorizontal: 12, alignItems: 'center' } },
    <Text numberOfLines={1} style={look.text(14, 650)}>{msg('live.guide')}</Text>)}
  </View>;
}

export function TvLivePlayerPanels({ channel, remote }: { channel: string; remote: TvLivePlayer }) {
  const controller = useLiveContext()?.controller;
  const guide = useLiveView().guide;
  const look = useGuideLook();
  const { env, viewport } = useHost();
  const inset = Math.max(gutter(viewport.width < 640, viewport.width), viewport.insets.left, viewport.insets.right);
  const { panel, side } = remote;
  const favourites = useMemo(() => controller?.readGuideFavourites(), [controller]);
  const lineup = useMemo(() => {
    const rows = guide ? guideClockRows(guide) : [];
    return favourites ? guideFavouriteRows(rows, favourites) : rows;
  }, [guide, favourites]);
  const named = controller?.guideView.tab;
  const tab = guide?.guides.some(item => item.id === named) ? named ?? '' : '';
  const groups = useMemo(() => guideGroupRows(lineup, tab), [lineup, tab]);
  const current = remote.group ?? controller?.guideView.filter ?? 'all';
  const group = groups.has(current) ? current : 'all';
  const epoch = guideClockEpoch(guide);
  const rows = useMemo(() => panel === 'groups' ? [
    { id: 'all', title: msg('live.allChannels') },
    ...[...groups.keys()].filter(id => id !== 'all').map(id => ({
      id, title: id === 'favourites' ? msg('live.favourites') : id.slice('group:'.length),
    })),
  ] : projectedGuideGroup(lineup, tab, group, groups).map(row => channelDescription(row, epoch)),
  [panel, groups, lineup, tab, group, epoch]);
  const channelFocus = remote.listFocus && rows.some(row => row.id === remote.listFocus) ? remote.listFocus
    : rows.some(row => row.id === channel) ? channel : rows[0]?.id ?? '';
  if (!panel || !controller) return null;
  return <TvLivePanel key={panel} look={look} rows={rows} still={env.still}
    title={panel === 'groups' ? msg('live.filter') : group.startsWith('group:') ? group.slice(6) : msg(group === 'favourites' ? 'live.favourites' : 'live.allChannels')}
    inset={inset} initialFocus={panel === 'groups' ? group : channelFocus} selected={panel === 'groups' ? group : undefined} onFocus={panel === 'channels' ? remote.setListFocus : undefined}
    onSide={side} onClose={() => side('back')} onPick={id => {
      if (panel === 'groups') { remote.setGroup(id); remote.setListFocus(undefined); side('right'); }
      else {
        side('right');
        controller.pickWatchChannel(id, channel);
      }
    }} />;
}
