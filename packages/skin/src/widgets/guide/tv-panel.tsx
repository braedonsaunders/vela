import { useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { FlatList, Platform, StyleSheet, View } from 'react-native';
import Animated, { SlideInLeft } from 'react-native-reanimated';
import { useHost } from '../../host';
import { holdBack } from '../../menu-key';
import { useNativeList, type ListRow } from '../../native-list';
import { solid } from '../../screen/colour';
import { type GuideLook } from './look';
import { Line, Press, Progress } from './parts';
import { GUIDE_NAME_AGAIN, GUIDE_NAME_END_PAUSE, GUIDE_NAME_MIN_TRAVEL, GUIDE_NAME_REST, GUIDE_NAME_SPEED } from './name-motion';
import { railId } from './geometry';
import { useSharedGuideNameMotion } from './shared-name-motion';
import { isOptionsKey } from './tv-guide-keys';

export type TvPanelSide = 'left' | 'right';

export function useTvPanelWidth(inset: number) {
  const { viewport } = useHost();
  return Math.min(350, Math.max(0, viewport.width - inset) * 0.7);
}

export function TvLivePanel({ look, rows, title, initialFocus, selected, still, onPick, onFocus, onClose, onSide, inset, top = 0 }: {
  look: GuideLook; rows: readonly ListRow[]; title: string; initialFocus: string; selected?: string; still: boolean;
  onPick(id: string): void; onFocus?(id: string): void; onClose(): void; onSide?(side: TvPanelSide): void; inset: number;
  /** Where the panel starts: under the top menu, and from there down to the screen's edge. */
  top?: number;
}) {
  const NativeList = useNativeList();
  const width = useTvPanelWidth(inset);
  const background = solid(look.panel);
  const rowHeight = useMemo(() => rows.some(row => row.detail) ? 74 : 57, [rows]);
  const palette = useMemo(() => ({
    height: rowHeight, padding: 18, radius: look.radiusControl, inset: 6,
    ink: look.ink, secondary: look.inkSecondary, accent: look.accent,
    focus: look.cellHover, focusInk: look.ink, focusEdge: look.accent,
    selected: look.railOn, background, separator: look.hairline,
    titleSize: 21, detailSize: 15, titleLines: 1,
    font: look.font(400).fontFamily,
    nameMotion: still ? undefined : { rest: GUIDE_NAME_REST, pause: GUIDE_NAME_END_PAUSE, minimum: GUIDE_NAME_MIN_TRAVEL, speed: GUIDE_NAME_SPEED, again: GUIDE_NAME_AGAIN },
  }), [look, still, rowHeight, background]);
  const latest = useRef(onClose);
  latest.current = onClose;
  useLayoutEffect(() => holdBack(() => { latest.current(); return true; }), []);
  return (
    <Animated.View entering={still ? undefined : SlideInLeft.duration(180)} testID="live-tv-panel"
      style={[styles.panel, { top, paddingLeft: inset, paddingRight: 8, width: inset + width, backgroundColor: background, borderColor: look.edge }]}>
      <Line look={look} size={25} weight={700} style={styles.heading}>{title}</Line>
      {NativeList ? <NativeList style={styles.list} rows={rows} look={palette}
        autoFocus trap still={still} selected={selected} initialFocus={initialFocus}
        onPick={event => onPick(event.id)} onRowFocus={onFocus && (event => onFocus(event.id))}
        onClose={onClose} onSide={onSide} immediateFocus={!!onFocus} />
        : Platform.OS === 'web' ? <WebTvList {...{ rows, initialFocus, selected, rowHeight, onPick, onFocus, onClose, onSide, look, still }} /> : null}
    </Animated.View>
  );
}

function WebTvList({ rows, initialFocus, selected, rowHeight, onPick, onFocus, onClose, onSide, look, still }: {
  rows: readonly ListRow[]; initialFocus: string; selected?: string; rowHeight: number; onPick(id: string): void; onFocus?(id: string): void;
  onClose(): void; onSide?(side: TvPanelSide): void; look: GuideLook; still: boolean;
}) {
  const list = useRef<FlatList<ListRow>>(null);
  const root = useRef<ComponentRef<typeof View>>(null);
  const index = useMemo(() => new Map(rows.map((row, i) => [row.id, i])), [rows]);
  const cursor = useRef(index.get(initialFocus) ?? 0);
  const callbacks = useRef({ onClose, onSide, onFocus, onPick });
  callbacks.current = { onClose, onSide, onFocus, onPick };
  const currentId = useRef(initialFocus);
  const initial = useRef(initialFocus);
  initial.current = initialFocus;
  const [focused, setFocused] = useState(initialFocus);
  useSharedGuideNameMotion(root, !still, focused, 320);
  useLayoutEffect(() => {
    const element = root.current as unknown as HTMLElement | null;
    if (!element) return;
    cursor.current = index.get(currentId.current) ?? index.get(initial.current) ?? 0;
    let frame = 0;
    const focus = (attempts = 20) => {
      const row = rows[cursor.current];
      if (!row) { element.focus({ preventScroll: true }); return; }
      const target = element.querySelector<HTMLElement>(`#${CSS.escape(railId(row.id))}`);
      target?.focus({ preventScroll: true });
      // The browser refuses a row that is not there yet, and every row until the panel's entrance has begun:
      // the panel is hidden up to then.
      if (!target || document.activeElement !== target) {
        element.focus({ preventScroll: true });
        if (attempts > 0) frame = requestAnimationFrame(() => focus(attempts - 1));
      }
    };
    const key = (event: KeyboardEvent) => {
      const side = event.key === 'ArrowLeft' ? 'left' : event.key === 'ArrowRight' ? 'right' : undefined;
      const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!(vertical || side || event.key === 'Escape' || event.key === 'Backspace' || event.key === 'Enter' || isOptionsKey(event))) return;
      event.preventDefault();
      event.stopPropagation();
      if (vertical) {
        const next = Math.max(0, Math.min(rows.length - 1, cursor.current + vertical));
        if (next === cursor.current) return;
        cursor.current = next;
        const row = rows[next];
        if (row) {
          currentId.current = row.id;
          callbacks.current.onFocus?.(row.id);
        }
        cancelAnimationFrame(frame);
        list.current?.scrollToIndex({ index: next, animated: false, viewPosition: 0.5 });
        focus();
      } else if (!event.repeat) {
        if (side) callbacks.current.onSide?.(side);
        else if (event.key === 'Enter') { const row = rows[cursor.current]; if (row) callbacks.current.onPick(row.id); }
        else callbacks.current.onClose();
      }
    };
    focus();
    element.addEventListener('keydown', key, true);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('keydown', key, true);
    };
  }, [rows, index]);
  return <View ref={root} style={styles.list} {...{ tabIndex: -1 }}>
    <FlatList ref={list} data={rows} initialScrollIndex={cursor.current || undefined}
      getItemLayout={(_, i) => ({ index: i, length: rowHeight, offset: rowHeight * i })}
      keyExtractor={row => row.id} renderItem={({ item }) => (
        <Press testID={item.testID ?? 'live-tv-panel-row'} label={item.label ?? item.title}
          nativeID={railId(item.id)} onFocus={() => { currentId.current = item.id; setFocused(item.id); }}
          onPress={() => onPick(item.id)}
          style={({ focused }) => ({
            height: rowHeight, marginHorizontal: 6, paddingHorizontal: 18, justifyContent: 'center',
            borderRadius: look.radiusControl, backgroundColor: focused ? look.cellHover : selected === item.id ? look.railOn : 'transparent',
          })}>
          <Line nativeID={`guide-name-${item.id}`} look={look} size={21} lines={1}>{item.checked || selected === item.id ? `✓ ${item.title}` : item.title}</Line>
          {item.detail ? <Line look={look} size={15} lines={1} color={look.inkSecondary}>{item.detail}</Line> : null}
          {item.progress !== undefined ? <Progress look={look} height={2} percent={item.progress * 100} /> : null}
        </Press>
      )} />
  </View>;
}

const styles = StyleSheet.create({
  // From the screen's edge: a strip of the guide beside it would show cut-off channel numbers.
  panel: { position: 'absolute', left: 0, bottom: 0, zIndex: 30, elevation: 16, borderRightWidth: 1 },
  list: { flex: 1, minHeight: 0 },
  heading: { margin: 18 },
});
