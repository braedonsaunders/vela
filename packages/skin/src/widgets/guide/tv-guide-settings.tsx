import { useState, type ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { msg, type GuideScale } from '@vela/core';
import type { ListRow } from '../../native-list';
import type { GuideLook } from './look';
import { guidePanelAction } from './tv-guide-keys';
import { TvLivePanel } from './tv-panel';

export function TvGuideViewport({ tv, groupsOpen, panelOpen, still, horizontal, children }: {
  tv: boolean; groupsOpen: boolean; panelOpen: boolean; still: boolean; horizontal: boolean; children: ReactNode;
}) {
  const offset = useAnimatedStyle(() => ({
    transform: [{ translateX: still ? (groupsOpen ? 350 : 0) : withTiming(groupsOpen ? 350 : 0, { duration: 180 }) }],
  }), [groupsOpen, still]);
  const style: ViewStyle = { flex: 1, minHeight: 0, flexDirection: horizontal ? 'row' : 'column' };
  if (!tv) return <View style={style}>{children}</View>;
  return <Animated.View aria-hidden={panelOpen || undefined} {...{ inert: panelOpen }}
    style={[style, offset]}>{children}</Animated.View>;
}

const scales: readonly GuideScale[] = ['automatic', 'wider', 'closer'];

export function TvGuideSettings({ look, still, scale, onScale, preview, onPreview,
  favouritesFirst, onFavouritesFirst, guides, tab, onTab, close }: {
  look: GuideLook; still: boolean; scale: GuideScale; onScale(scale: GuideScale): void;
  preview?: boolean; onPreview(enabled: boolean): void; favouritesFirst: boolean; onFavouritesFirst(enabled: boolean): void;
  guides: { id: string; label: string }[]; tab: string; onTab(id: string): void; close(): void;
}) {
  const [selected, setSelected] = useState('scale');
  const rows: ListRow[] = [
    { id: 'scale', title: msg('live.guideScale'), detail: msg(`live.guideScale.${scale}`) },
    ...(preview === undefined ? [] : [{ id: 'preview', title: msg('live.guidePreview'), checked: preview }]),
    { id: 'favourites', title: msg('live.favouritesFirst'), checked: favouritesFirst },
    ...(guides.length <= 1 ? [] : [{ id: 'tab', title: msg('live.guides'), detail: guides.find(guide => guide.id === tab)?.label }]),
  ];
  return <TvLivePanel look={look} rows={rows} still={still} title={msg('ui.settings')} selected={selected}
    onClose={close} onSide={side => { if (guidePanelAction('settings', side) === 'groups') close(); }}
    onPick={id => {
      setSelected(id);
      if (id === 'scale') onScale(scales[(scales.indexOf(scale) + 1) % scales.length]!);
      else if (id === 'preview') onPreview(!preview);
      else if (id === 'favourites') onFavouritesFirst(!favouritesFirst);
      else if (id === 'tab') onTab(guides[(guides.findIndex(guide => guide.id === tab) + 1) % guides.length]!.id);
    }} />;
}
