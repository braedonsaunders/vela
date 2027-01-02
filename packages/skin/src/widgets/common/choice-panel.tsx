import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { msg } from '@vela/core';
import { blurSurfaceBackground, supportsBackdropBlur } from '../../backdrop-blur';
import { FocusPressable } from '../../focus';
import { useHost } from '../../host';
import { holdBack } from '../../menu-key';
import { useNativeMixedList, type ListRow } from '../../native-list';
import { listItemForEvent } from '../../native-list-model';
import { lastInput, systemTvFocus } from '../../tv-focus';
import { FocusBand } from '../../blocks/focus';
import { Button } from '../library/toolbar-controls';
import { useLook } from './look';
import { sheetInsets } from './sheet-layout';
import { BottomSheet, SheetModal } from './sheet-modal';

/** Where a panel's button sits in the window, so a popover opens under it. */
export interface Anchor { x: number; y: number; width: number; height: number }

/** Measures a button in the window, so its panel can open under it. */
export function anchorOf(view: { measureInWindow?(callback: (x: number, y: number, width: number, height: number) => void): void } | null, open: (anchor?: Anchor) => void) {
  if (!view?.measureInWindow || Platform.OS !== 'web') return open();
  view.measureInWindow((x, y, width, height) => open({ x, y, width, height }));
}

type Placement = 'popover' | 'sheet' | 'centre';
/** Back requests closer together than this are one press. */
const SAME_PRESS_MS = 400;

export function usePlacement(anchor: Anchor | undefined): Placement {
  const host = useHost();
  if (host.env.isTV) return 'centre';
  if (host.viewport.width < 600) return 'sheet';
  return anchor && Platform.OS === 'web' ? 'popover' : 'centre';
}

/** A panel over the page. A press outside closes it; Escape and Back take `onBack` (a facet's
 * values back to the Filters list), which is closing at the top level. On tvOS a modal dismisses
 * itself on Menu before telling onRequestClose (react-native-tvos), so there Menu closes the
 * panel from anywhere and the state follows; its on-screen back arrow still steps back. */
export function Panel({ label, anchor, onClose, onBack = onClose, children, width = 380, open = true, returnFocus }: {
  label: string; anchor?: Anchor; onClose(): void; onBack?(): void; children: ReactNode; width?: number;
  open?: boolean; returnFocus?: string;
}) {
  const host = useHost();
  const look = useLook();
  const placement = usePlacement(anchor);
  // The modal's onRequestClose and Back on tvOS can both see the same press.
  const back = useRef(onBack); back.current = onBack;
  const close = useRef(onClose); close.current = onClose;
  const pressed = useRef(0);
  const goBack = useRef(() => {
    const now = Date.now();
    if (now - pressed.current < SAME_PRESS_MS) return;
    pressed.current = now;
    back.current();
  }).current;
  useEffect(() => open ? holdBack(() => { goBack(); return true; }) : undefined, [open, goBack]);
  const { width: vw, height: vh } = host.viewport;
  const px = look.px;
  const panelWidth = Math.min(width, vw - 32);
  const frame = placement === 'popover' && anchor
    ? { position: 'absolute' as const, top: anchor.y + anchor.height + 8, left: Math.max(16, Math.min(anchor.x + anchor.width - panelWidth, vw - panelWidth - 16)), width: panelWidth, maxHeight: Math.max(240, vh - anchor.y - anchor.height - 24) }
    : { width: Platform.isTV ? Math.min(px(560), vw - px(64)) : panelWidth, maxHeight: vh * 0.8 };
  const surface = look.box({ 'background-color': blurSurfaceBackground(look.ui.popover, supportsBackdropBlur()), border: '1px solid $ui.glassEdgeStrong', 'box-shadow': '0px 24px 80px $ui.shadow',
    'border-radius': '$ui.radiusPanel' });
  const chrome = [surface, Platform.OS === 'web' ? { backdropFilter: 'blur(28px) saturate(1.4)', WebkitBackdropFilter: 'blur(28px) saturate(1.4)' } as never : null];
  const contentStyle = { padding: px(16), gap: px(14) };
  const accessibility = { accessibilityViewIsModal: true, accessibilityRole: Platform.OS === 'web' ? 'dialog' as never : undefined, accessibilityLabel: label };
  return <SheetModal openedBy={lastInput()} open={open} returnFocus={returnFocus} scrim={placement === 'popover' ? 'rgba(0, 0, 0, 0.16)' : look.ui.scrim} still={look.still} onRequestClose={systemTvFocus() ? () => close.current() : goBack}>
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, placement === 'centre' ? { alignItems: 'center', justifyContent: 'center', padding: px(20) } : null]}>
      <FocusPressable style={StyleSheet.absoluteFill} focusable={false} accessibilityLabel={msg('ui.close')} onPress={onClose} {...(Platform.OS === 'web' ? { tabIndex: -1 } as object : {})} />
      {placement === 'sheet'
        ? <BottomSheet {...accessibility} insets={sheetInsets(host.viewport)} style={chrome} contentContainerStyle={contentStyle}>
            <InBottomSheet.Provider value>{children}</InBottomSheet.Provider>
          </BottomSheet>
        : <View {...accessibility} style={[chrome, frame, contentStyle]}>{children}</View>}
    </View>
  </SheetModal>;
}

const InBottomSheet = createContext(false);

/** Bottom sheets scroll as one surface. Other placements keep the header and footer fixed. */
export function PanelList({ children, contentStyle }: { children: ReactNode; contentStyle: ViewStyle }) {
  return useContext(InBottomSheet)
    ? <View style={contentStyle}>{children}</View>
    : <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={contentStyle}>{children}</ScrollView>;
}

type LibraryChoice = ListRow & { choose?(): void };

export function LibraryChoices({ items, onClose, selected, onBack, columns = 1 }: {
  items: LibraryChoice[]; selected?: string; columns?: number; onClose(): void; onBack?(): void;
}) {
  const NativeList = useNativeMixedList();
  const look = useLook();
  const { height, fontScale } = useWindowDimensions();
  if (!NativeList || !items.length) return null;
  const rowHeight = look.px(44);
  return <NativeList rows={items} selected={selected} autoFocus columns={columns} trap={false} still={look.still}
    onClose={onBack ?? onClose} onPick={event => listItemForEvent(items, event)?.choose?.()}
    style={{ flexShrink: 1, minHeight: 0, height: Math.min(height * 0.55, Math.ceil(items.length / columns) * rowHeight * Math.max(1, fontScale)) }}
    look={{ height: rowHeight, centred: columns > 1, inset: look.px(1), titleSize: look.px(14), titleWeight: '550', detailSize: look.px(13),
      font: look.text({ 'font-size': '$ui.controlFontSize' }).fontFamily, padding: look.px(12), gap: look.px(10),
      radius: look.px(8), ink: look.ui.ink, secondary: look.ui.inkSecondary, accent: look.ui.accent,
      focus: look.ui.controlHover, focusEdge: look.ui.accent, selected: look.ui.control }} />;
}

/** A single toolbar control opens a list of views or filter choices. */
export function ToolbarChoices({ title, anchor, items, selected, onChoose, onClose, clear }: {
  title: string; anchor?: Anchor; items: readonly { id: string; label: string; testID?: string }[];
  selected?: string; onChoose(id: string): void; onClose(): void; clear?(): void;
}) {
  const NativeList = useNativeMixedList();
  return <Panel label={title} anchor={anchor} onClose={onClose}>
    <PanelHeader title={title} onDone={onClose} />
    {NativeList
      ? <LibraryChoices items={items.map(item => ({
          id: item.id, title: item.label, kind: 'choice', checked: item.id === selected, choose: () => onChoose(item.id),
        }))} onClose={onClose} selected={selected} />
      : <PanelList contentStyle={{ gap: 8 }}>
          {items.map(item => <Button key={item.id} testID={item.testID} label={item.label} selected={item.id === selected}
            role="radio" wrapLabel onPress={() => onChoose(item.id)} />)}
        </PanelList>}
    {clear && <Button label={msg('library.clearFilters')} quiet onPress={clear} />}
  </Panel>;
}

export function PanelHeader({ title, onDone, back }: { title: string; onDone(): void; back?: { label: string; onPress(): void } }) {
  const look = useLook();
  // One band over the whole width: Up from any choice below reaches its buttons, which stand at the edges.
  return <FocusBand style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    {back && <Button icon="back" iconOnly label={back.label} onPress={back.onPress} />}
    <Text accessibilityRole="header" style={[look.text({ 'font-size': '18px', 'font-weight': '650' }), { flex: 1 }]}>{title}</Text>
    <Button label={msg('library.done')} quiet onPress={onDone} />
  </FocusBand>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const look = useLook();
  return <View accessibilityRole={Platform.OS === 'web' ? 'group' as never : undefined} accessibilityLabel={title} style={{ gap: 8 }}>
    <Text style={look.text({ color: '$ui.inkSecondary', 'font-size': '13px', 'font-weight': '600' })}>{title}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>
  </View>;
}
