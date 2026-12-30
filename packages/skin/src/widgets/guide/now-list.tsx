import { guideChannelIdentity, numberedChannelName, type GuideChannelIdentity } from './channel-layout';
import { listWindowUpdates } from '../../native-list-model';
import { useNativeList, type ListRow, type ListWindow, type NativeListProps } from '../../native-list';
// Phones: every channel with what is on now and next, one tap from watching. Scrolled deep, Back
// to top (and on iOS a status-bar tap) returns to the first channel.
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type ComponentType } from 'react';
import { FlatList, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { guideTapLabel, type PhoneGuideActivation } from './phone-activation';
import { COMPACT_PHONE_GUIDE_ROW, phonePreviewFolded } from './phone-layout';
import { guideClockChannel } from '@vela/core';
import { useGuideClockEpoch } from './clock';
import { BackToTop, PHONE_TOP_CLEARANCE } from './back-to-top';
import { deepInGuide } from './navigation';
import { msg, type GuideChannel } from '@vela/core';
import type { GuideLook } from './look';
import { ChannelFailureBadge } from './channel-failure-badge';
import { guideChannelFailure, guideChannelFailureLabel } from './channel-failure';
import { guideChannelStar, guideChannelStarLabel } from './channel-star';
import { Line, LogoTile, Press, Progress } from './parts';

interface NowListProps {
  look: GuideLook;
  activation?: PhoneGuideActivation;
  compactPhone?: boolean;
  touchGuide?: boolean;
  rows: GuideChannel[];
  lineup?: GuideChannel[];
  active?: boolean;
  previewHeight?: number;
  onWatch(channelId: string): void;
  onVisible(ids: string[]): void;
  handle?: Ref<{ toTop(): void }>;
  phone?: { fixedPreview?: boolean; previewReserve: SharedValue<number>; bottomInset: number; onFold(folded: boolean): void };
  still?: boolean;
}

export function NowList(props: NowListProps) {
  const NativeList = useNativeList();
  return NativeList && !props.touchGuide ? <NativeNowList {...props} Surface={NativeList} /> : <ReactNowList {...props} />;
}

function channelRow(look: GuideLook, c: GuideChannel, activation?: PhoneGuideActivation, compactPhone?: boolean): ListRow {
  const now = c.now || (!c.listingsLoaded ? '' : c.listed ? msg('live.nothingNow') : msg('live.noListings'));
  const status = guideChannelFailure(c.failing, look.ui);
  return {
    status, id: c.id, title: c.name, kind: 'channel', leading: c.number, image: c.logo || undefined,
    detail: now, extra: compactPhone ? undefined : c.nextLabel || undefined, marked: c.favorite,
    trailing: c.nowId && !compactPhone ? c.nowRemaining : undefined, progress: c.nowId && !compactPhone ? c.nowProgress / 100 : undefined,
    label: guideChannelFailureLabel(guideChannelStarLabel(guideTapLabel(activation, c.id, c.name), c.favorite), status),
  };
}

function NativeNowList({ Surface, look, rows, lineup = rows, onWatch, onVisible, handle, phone, still, active, activation, compactPhone, previewHeight = 0 }:
NowListProps & { Surface: ComponentType<NativeListProps> }) {
  const epoch = useGuideClockEpoch(active !== false);
  const [visible, setVisible] = useState({ first: 0, last: 11 });
  const [folded, setFolded] = useState(false);
  const [deep, setDeep] = useState(false);
  const [top, setTop] = useState(0);
  const toTop = () => setTop(serial => serial + 1);
  useImperativeHandle(handle, () => ({ toTop }));
  const nativeRows = useMemo(() => lineup.map(channel => channelRow(look, channel)), [lineup, look]);
  const updates = useMemo(() => listWindowUpdates(lineup, rows, visible.first, visible.last, 6,
    channel => guideClockChannel(channel, epoch), channel => channelRow(look, channel, activation, compactPhone)),
  [look, epoch, lineup, rows, visible, activation, compactPhone]);

  // The same row window drives listing requests and compact programme overrides.
  useLayoutEffect(() => {
    const start = Math.max(0, visible.first - 6);
    onVisible(lineup.slice(start, visible.last + 7).map(channel => channel.id));
  }, [visible, lineup, onVisible]);

  const onWindow = ({ first, last, offset, height }: ListWindow) => {
    setVisible(old => old.first === first && old.last === last ? old : { first, last });
    if (phone && !phone.fixedPreview) {
      const next = phonePreviewFolded(folded, offset);
      if (next !== folded) {
        setFolded(next);
        phone.onFold(next);
      }
    } else setDeep(deepInGuide(offset, height));
  };

  return <View style={{ flex: 1, minHeight: 0 }}>
    <Surface rows={nativeRows} updates={updates} active={active} statusBarTop still={still} toTop={top}
      bottomPadding={phone && folded ? previewHeight + PHONE_TOP_CLEARANCE + phone.bottomInset : 24}
      onWindow={onWindow} onPick={({ id }) => onWatch(id)} accessibilityLabel={msg('live.onNow')}
      style={{ flex: 1, minHeight: 0 }}
      look={{ height: compactPhone ? COMPACT_PHONE_GUIDE_ROW : 100, ink: look.ink, secondary: look.inkQuiet, accent: look.accent, focus: look.cell,
        focusEdge: look.accent, separator: look.hairline, font: look.font(600).fontFamily, titleSize: 12,
        titleWeight: '600', detailSize: 14, padding: compactPhone ? 8 : 16, gap: 14, imageWidth: compactPhone ? 48 : 76, imageHeight: compactPhone ? 28 : 48,
        imageBackground: look.logoTile, imageRadius: 10, logoStar: guideChannelStar }} />
    {(phone && !phone.fixedPreview ? folded : deep) ? <BackToTop look={look} phone={!!phone} onPress={toTop} /> : null}
  </View>;
}

function ReactNowList({ look, rows, onWatch, onVisible, handle, phone, still, activation, compactPhone, touchGuide }: NowListProps) {
  const list = useRef<FlatList<GuideChannel>>(null);
  const identity = useMemo(() => touchGuide ? guideChannelIdentity(true, !!compactPhone) : undefined,
    [touchGuide, compactPhone]);
  const height = useRef(0);
  const [deep, setDeep] = useState(false);
  const [phoneDeep, setPhoneDeep] = useState(false);
  const phoneFolded = useRef(false);
  const offset = useRef(0);
  const bottomInset = phone?.bottomInset ?? 0;
  const reserve = phone?.previewReserve;
  const footer = useAnimatedStyle(() => ({
    height: (reserve?.value ?? 0) + (phoneDeep ? PHONE_TOP_CLEARANCE + bottomInset : 24),
  }));
  const onFold = phone?.fixedPreview ? undefined : phone?.onFold;
  useLayoutEffect(() => {
    const next = !!onFold && phonePreviewFolded(false, offset.current);
    phoneFolded.current = next;
    setPhoneDeep(next);
    onFold?.(next);
  }, [onFold]);
  const toTop = () => list.current?.scrollToOffset({ offset: 0, animated: !phone || !still });
  useImperativeHandle(handle, () => ({ toTop }));
  const latest = useRef({ rows, onVisible });
  latest.current = { rows, onVisible };
  const changed = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const indexes = viewableItems.map(item => item.index).filter((i): i is number => typeof i === 'number');
    if (!indexes.length) return;
    const start = Math.max(0, Math.min(...indexes) - 6);
    latest.current.onVisible(latest.current.rows.slice(start, Math.max(...indexes) + 7).map(c => c.id));
  }).current;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
    <FlatList
      ref={list}
      data={rows}
      onLayout={event => { height.current = event.nativeEvent.layout.height; }}
      onScroll={event => {
        const y = event.nativeEvent.contentOffset.y;
        offset.current = y;
        if (phone && !phone.fixedPreview) {
          const next = phonePreviewFolded(phoneFolded.current, y);
          if (next !== phoneFolded.current) {
            phoneFolded.current = next;
            setPhoneDeep(next);
            phone.onFold(next);
          }
          return;
        }
        const next = deepInGuide(y, height.current);
        setDeep(old => old === next ? old : next);
      }}
      scrollEventThrottle={phone && !phone.fixedPreview ? 16 : 100}
      onViewableItemsChanged={changed}
      keyExtractor={c => c.id}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      style={{ flex: 1, minHeight: 0 }}
      contentContainerStyle={phone ? undefined : { paddingBottom: 24 }}
      ListFooterComponent={phone ? <Animated.View style={footer} /> : undefined}
      accessibilityLabel={msg('live.onNow')}
      renderItem={({ item }) => <NowRow look={look} channel={item} identity={identity} activation={activation} compactPhone={compactPhone} onWatch={onWatch} />}
    />
    {(phone && !phone.fixedPreview ? phoneDeep : deep) ? <BackToTop look={look} phone={!!phone} onPress={toTop} /> : null}
    </View>
  );
}

function NowRow({
  look,
  channel,
  onWatch, activation, compactPhone, identity,
}: {
  look: GuideLook;
  channel: GuideChannel;
  identity?: GuideChannelIdentity;
  activation?: PhoneGuideActivation;
  compactPhone?: boolean;
  onWatch(channelId: string): void;
}) {
  const c = guideClockChannel(channel, useGuideClockEpoch());
  const status = guideChannelFailure(c.failing, look.ui);
  const now = c.now || (!c.listingsLoaded ? '' : c.listed ? msg('live.nothingNow') : msg('live.noListings'));
  return (
    <Press
      label={guideChannelFailureLabel(guideChannelStarLabel(guideTapLabel(activation, c.id, identity ? numberedChannelName(c.name, c.number) : c.name), c.favorite), status)}
      onPress={() => onWatch(c.id)}
      style={({ pressed, focused }) => ({
        flexDirection: 'row',
        gap: identity?.gap ?? 14,
        alignItems: 'center',
        height: compactPhone ? COMPACT_PHONE_GUIDE_ROW : undefined,
        paddingVertical: compactPhone ? 0 : 12,
        paddingHorizontal: identity?.inset ?? 16,
        borderBottomWidth: 1,
        borderBottomColor: look.hairline,
        backgroundColor: pressed ? look.cell : 'transparent',
        boxShadow: focused ? `inset 0px 0px 0px 2px ${look.accent}` : undefined,
      })}
    >
      <LogoTile look={look} logo={c.logo} name={c.name} favourite={c.favorite} width={identity?.logoWidth ?? (compactPhone ? 48 : 76)}
        height={identity?.logoHeight ?? (compactPhone ? 28 : 48)} radius={10} size={15} />
      <View style={{ flex: 1, minWidth: 0, gap: identity && compactPhone ? 0 : 4 }}>
        {(!compactPhone || identity) && <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          {!identity ? <Line look={look} size={12} color={look.inkQuiet} tabular>{c.number}</Line> : null}
          <Line look={look} size={identity && compactPhone ? 11 : 12} weight={600} color={look.inkSecondary} lines={identity ? 2 : 1} style={{ flexShrink: 1 }}>
            {identity ? numberedChannelName(c.name, c.number) : c.name}
          </Line>
        </View>}
        <Line look={look} lines={compactPhone ? 1 : undefined} size={identity && compactPhone ? 13 : 16} weight={c.now ? 640 : 500} color={c.now ? look.ink : look.inkQuiet}>
          {now}
        </Line>
        {c.nowId && !compactPhone ? (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <Progress look={look} percent={c.nowProgress} height={2} flex={1} />
            <Line look={look} size={12} color={look.inkQuiet} tabular>
              {c.nowRemaining}
            </Line>
          </View>
        ) : null}
        {c.nextLabel && !compactPhone ? (
          <Line look={look} size={12} color={look.inkQuiet}>
            {c.nextLabel}
          </Line>
        ) : null}
      </View>
      {status ? <View style={{ maxWidth: '44%' }}><ChannelFailureBadge look={look} failing={c.failing} /></View> : null}
    </Press>
  );
}
