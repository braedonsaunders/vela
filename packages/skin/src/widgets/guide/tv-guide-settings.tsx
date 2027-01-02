import { useState, type ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { msg, type GuideScale } from '@vela/core';
import type { LivePreviewMode } from '@vela/protocol/types';
import type { ListRow } from '../../native-list';
import type { GuideLook } from './look';
import { guidePanelAction } from './tv-guide-keys';
import { TvLivePanel, useTvPanelWidth } from './tv-panel';

export function TvGuideViewport({ tv, groupsOpen, panelOpen, still, horizontal, inset, children }: {
  tv: boolean; groupsOpen: boolean; panelOpen: boolean; still: boolean; horizontal: boolean; inset: number; children: ReactNode;
}) {
  const panelEdge = inset + useTvPanelWidth(inset);
  const offset = useAnimatedStyle(() => ({
    transform: [{ translateX: still ? (groupsOpen ? panelEdge : 0) : withTiming(groupsOpen ? panelEdge : 0, { duration: 180 }) }],
  }), [groupsOpen, still, panelEdge]);
  const style: ViewStyle = { flex: 1, minHeight: 0, flexDirection: horizontal ? 'row' : 'column' };
  if (!tv) return <View style={style}>{children}</View>;
  return <Animated.View aria-hidden={panelOpen || undefined} {...{ inert: panelOpen }}
    style={[style, offset]}>{children}</Animated.View>;
}

const scales: readonly GuideScale[] = ['automatic', 'wider', 'closer'];

export function TvGuideSettings({ look, still, inset, top, scale, onScale, preview, onPreview,
  previews, favouritesFirst, onFavouritesFirst, guides, tab, onTab, close }: {
  look: GuideLook; still: boolean; inset: number; top: number; scale: GuideScale; onScale(scale: GuideScale): void;
  preview: LivePreviewMode; previews: readonly LivePreviewMode[]; onPreview(mode: LivePreviewMode): void; favouritesFirst: boolean; onFavouritesFirst(enabled: boolean): void;
  guides: { id: string; label: string }[]; tab: string; onTab(id: string): void; close(): void;
}) {
  const [selected, setSelected] = useState('scale');
  const rows: ListRow[] = [
    { id: 'scale', title: msg('live.guideScale'), detail: msg(`live.guideScale.${scale}`) },
    ...(previews.length <= 1 ? [] : [{ id: 'preview', title: msg('live.guidePreview'), detail: msg(`live.guidePreview.${preview}`) }]),
    { id: 'favourites', title: msg('live.favouritesFirst'), checked: favouritesFirst },
    ...(guides.length <= 1 ? [] : [{ id: 'tab', title: msg('live.guides'), detail: guides.find(guide => guide.id === tab)?.label }]),
  ];
  return <TvLivePanel look={look} rows={rows} still={still} title={msg('ui.settings')} inset={inset} top={top} initialFocus={selected}
    onClose={close} onSide={side => { if (guidePanelAction('settings', side) === 'groups') close(); }}
    onPick={id => {
      setSelected(id);
      if (id === 'scale') onScale(scales[(scales.indexOf(scale) + 1) % scales.length]!);
      else if (id === 'preview') onPreview(previews[(previews.indexOf(preview) + 1) % previews.length]!);
      else if (id === 'favourites') onFavouritesFirst(!favouritesFirst);
      else if (id === 'tab') onTab(guides[(guides.findIndex(guide => guide.id === tab) + 1) % guides.length]!.id);
    }} />;
}
