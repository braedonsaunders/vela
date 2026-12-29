import { useNativeMixedList, type ListRow } from '../../native-list';
// A control's menu: a compact glass panel over the control bar with the menu's name above a
// radio list. On TV focus starts on the active choice and stays inside until the menu closes.
import { lastInput } from '../../tv-focus';
import { isFocusVisible } from '../../focus-visible';
import { FocusPressable as Pressable } from '../../focus';
import { focusStyle } from '../../focus-style';
import { InsetFocusRing } from '../../focus-ring';
import { BlurView } from 'expo-blur';
import { Children, createContext, Fragment, isValidElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type ComponentRef } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, TVFocusGuideView, useWindowDimensions, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { PlayerIcon, type PlayerIconName } from './icons';
import type { PlayerLook } from './look';
import { segmentColors } from './segment-colors';
import { segmentsScroll } from './segment-row';
import { Spinner } from './spinner';
import { useHost } from '../../host';
import { watchWidth } from './fold-layout';
import { focusElement } from '../../escape';
import { msg } from '@vela/core';
import { useFocusClaim } from '../common/focus-claim';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';

const ReturnScroll = createContext<RefObject<ComponentRef<typeof ScrollView> | null> | null>(null);
const LARGE_MENU_TEXT_SCALE = 1.5;
const ChoiceRoom = createContext<number | undefined>(undefined);

/** Keeps focus inside on TV; a plain view elsewhere (react-native-web has no focus guide). */
function FocusTrap({ children }: { children: ReactNode }) {
  if (!Platform.isTV) return <>{children}</>;
  return (
    <TVFocusGuideView style={{ flexShrink: 1, minHeight: 0 }} autoFocus trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
      {children}
    </TVFocusGuideView>
  );
}

/** Drawn inside the control row's box: it opens upward from the row, at its right edge. */
export function MenuPanel({
  look,
  name,
  maxHeight,
  wide,
  children,
  anchorRef,
  onClose,
  onBack,
  dialogKey,
  onDialogEvent,
  child,
  more,
  focus,
  onPanelLayout,
}: {
  look: PlayerLook;
  name: string;
  maxHeight: number;
  wide?: boolean;
  children: ReactNode;
  anchorRef: RefObject<ComponentRef<typeof View> | null>;
  onClose(): void;
  onBack(source?: 'dialog'): void;
  dialogKey: number;
  onDialogEvent(event: 'show' | 'dismiss' | 'unmount'): void;
  child: boolean;
  more: boolean;
  focus?: string;
  onPanelLayout?(width: number, height: number): void;
}) {
  const { viewport } = useHost();
  const NativeList = useNativeMixedList();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    anchorRef.current?.measureInWindow((left, top, width) => {
      if (active) setAnchor({ left, top, width });
    });
    return () => { active = false; };
  }, [anchorRef, viewport.width, viewport.height]);
  const native = Platform.OS !== 'web';
  useLayoutEffect(() => {
    if (native) return () => onDialogEvent('unmount');
  }, [native, onDialogEvent]);
  const fullWidth = look.small && viewport.height > watchWidth(viewport);
  const preferredWidth = look.size(wide ? 420 : 320);
  const panelWidth = Math.min(preferredWidth, Math.max(0, viewport.width - look.size(24)));
  const stickyHeaderIndices: number[] = [];
  const { fontScale } = useWindowDimensions();
  const tight = child && viewport.height <= 440 && viewport.width > viewport.height && fontScale < LARGE_MENU_TEXT_SCALE;
  let rowIndex = child && !tight ? 2 : 0;
  useEffect(() => {
    if (!globalThis.document) return;
    if (focus && focusElement(focus)) return;
    if (!child && !more) return;
    if (lastInput() !== 'keyboard' && lastInput() !== 'remote') return;
    const panel = document.querySelector('[data-testid="player-menu"]');
    const choices = panel?.querySelectorAll<HTMLElement>('[role="radio"], [role="button"]');
    const enabled = Array.from(choices ?? []).filter(row => !row.matches(':disabled, [aria-disabled="true"]'));
    const current = enabled.find(row => row.matches('[aria-checked="true"], [aria-selected="true"]'));
    (current ?? enabled.find(row => row.dataset.testid !== 'player-menu-back') ?? enabled[0])?.focus();
  }, [name, child, more, focus]);
  const panelChildren = !NativeList ? Children.toArray(children).flatMap(row =>
    isValidElement<PlayerChoicesProps>(row) && row.type === PlayerChoices ? Children.toArray(row.props.children) : [row]) : children;
  const rows = native && wide ? Children.toArray(panelChildren).flatMap<ReactNode>(row => {
    if (!isValidElement<MenuSectionProps>(row) || row.type !== MenuSection) {
      rowIndex++;
      return [row];
    }
    // Native ScrollView docks direct children. Web sections keep headings bounded by their group.
    stickyHeaderIndices.push(rowIndex);
    const sectionRows = Children.toArray(row.props.children);
    rowIndex += 1 + sectionRows.length;
    return [<MenuHeading key={row.key} look={look} text={row.props.title} sticky />,
      ...sectionRows.map(child => <Fragment key={`${row.key}:${isValidElement(child) ? child.key : String(child)}`}>{child}</Fragment>)];
  }) : panelChildren;
  const back = child ? <MenuAction look={look} icon="back" label={msg('ui.back')} testID="player-menu-back" onPress={() => onBack()} /> : null;
  const panel = (
    <View
      accessibilityRole="menu"
      accessibilityLabel={name}
      testID="player-menu"
      onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        onPanelLayout?.(width, height);
      }}
      style={{
        position: 'absolute',
        right: native && anchor ? Math.max(0, watchWidth(viewport) - anchor.left - anchor.width) : 0,
        bottom: native && anchor ? Math.max(0, viewport.height - anchor.top) : '100%',
        marginBottom: look.size(12),
        left: !native && fullWidth ? 0 : undefined,
        width: fullWidth ? (native ? anchor?.width : undefined)
          : Math.min(panelWidth, native && anchor ? anchor.width : panelWidth),
        maxHeight: native && anchor ? Math.min(maxHeight, Math.max(look.size(44), anchor.top - look.size(24))) : maxHeight,
        borderRadius: Math.min(look.radiusPanel, look.size(18)),
        borderWidth: 1,
        borderColor: look.glassEdge,
        overflow: 'hidden',
        boxShadow: `0px 30px 90px ${look.shadow}`,
      }}
    >
      <BlurView intensity={70} tint="dark" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: look.popover }]} />
      <View style={tight ? { flexDirection: 'row', alignItems: 'center', paddingHorizontal: look.size(8) } : undefined}>
        {tight ? <View style={{ maxWidth: '45%' }}>{back}</View> : null}
        <Text
          style={[
            look.text(11, 650, look.inkQuiet),
            {
              letterSpacing: look.size(1.1),
              textTransform: 'uppercase',
              paddingHorizontal: look.size(tight ? 12 : 20),
              paddingTop: look.size(tight ? 8 : 14),
              flexShrink: 1,
              paddingBottom: look.size(8),
            },
          ]}
        >
          {name}
        </Text>
      </View>
      <FocusTrap>
        <ScrollView ref={scroll} key={name} stickyHeaderIndices={stickyHeaderIndices.length ? stickyHeaderIndices : undefined}
          contentContainerStyle={{ paddingTop: look.size(3), paddingHorizontal: look.size(8), paddingBottom: look.size(8) }}>
          {!tight ? back : null}
          {child && !tight ? <MenuRule look={look} /> : null}
          <ChoiceRoom.Provider value={Math.max(look.size(44), Math.min(maxHeight, anchor?.top ?? maxHeight) - look.size(child ? 92 : 52))}>
            {focus ? <ReturnScroll.Provider value={scroll}>{rows}</ReturnScroll.Provider> : rows}
          </ChoiceRoom.Provider>
        </ScrollView>
      </FocusTrap>
    </View>
  );
  if (!native) return panel;
  // A native modal owns Menu/Back at the presented controller/dialog. A JS-only overlay
  // cannot stop tvOS's native stack from receiving that same Menu press and popping the film.
  return <Modal key={dialogKey} visible={anchor !== null} transparent animationType="none"
    onShow={() => onDialogEvent('show')}
    onDismiss={() => {
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-player-menu', event: 'dismiss', dialogKey, child });
      onDialogEvent('dismiss');
    }}
    onRequestClose={() => {
      if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-player-menu', event: 'request-close', dialogKey, child });
      onBack('dialog');
    }} supportedOrientations={['portrait', 'landscape']}>
    <View style={StyleSheet.absoluteFill}>
      <Pressable accessible={false} focusable={false} onPress={onClose} style={StyleSheet.absoluteFill} />
      {panel}
    </View>
  </Modal>;
}

export function MenuAction({ look, icon, label, disabled, onPress, testID, stepSeconds, preferred }: {
  look: PlayerLook;
  icon: PlayerIconName;
  label: string;
  disabled?: boolean;
  onPress(): void;
  testID?: string;
  stepSeconds?: number;
  preferred?: boolean;
}) {
  const scroll = useContext(ReturnScroll);
  const largeText = useWindowDimensions().fontScale >= LARGE_MENU_TEXT_SCALE;
  const claim = useFocusClaim(preferred);
  // On touch a restored action may be below the fold. Reveal its measured row
  // even when there is no keyboard focus to bring it into view.
  const reveal = (event: LayoutChangeEvent) => {
    const { y } = event.nativeEvent.layout;
    scroll?.current?.scrollTo({ y: Math.max(0, y - look.size(8)), animated: false });
  };
  const [focus, setFocus] = useState(false);
  const [hover, setHover] = useState(false);
  const lit = look.tv && focus;
  const ink = lit ? look.inkInverse : icon === 'back' ? look.accent : look.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} testID={testID}
      onLayout={preferred && scroll ? reveal : undefined}
      hasTVPreferredFocus={claim} onFocus={event => setFocus(isFocusVisible(event.currentTarget))} onPointerDown={() => setFocus(false)} onBlur={() => setFocus(false)}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: look.size(12), minHeight: look.size(44),
        paddingHorizontal: look.size(12), paddingVertical: look.size(8), opacity: disabled ? 0.35 : 1,
        borderRadius: look.size(12), backgroundColor: lit ? look.ink : hover ? look.controlHover : 'transparent',
        outlineColor: look.accent, outlineStyle: 'solid', outlineWidth: focus && !look.tv ? 2 : 0, outlineOffset: -2,
        ...tvFocusRing(look, focus) }}>
      <PlayerIcon name={icon} size={look.size(20)} color={ink} stepSeconds={stepSeconds} />
      <Text numberOfLines={largeText ? undefined : 3} style={[look.text(14, icon === 'back' ? 650 : 500, ink), { flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  );
}

/** On TV the focused choice also carries the shared inset focus ring, so focus still reads on a row
 * that is filled as the current choice. Held still: a scaled row would clip in the menu's scroller.
 * The row keeps its own opacity, so an unavailable version stays dimmed while focused. */
function tvFocusRing(look: PlayerLook, focus: boolean) {
  if (!look.tv || !focus) return null;
  const { opacity: _opacity, ...ring } = focusStyle(undefined, true);
  return ring;
}

interface Choice {
  look: PlayerLook;
  name: string;
  detail?: string;
  selected: boolean;
  /** The engine is switching to it. */
  pending?: boolean;
  enabled: boolean;
  onChoose(): void;
  testID?: string;
  /** Overrides selection when several rows can be current or none is selected. */
  focus?: boolean;
}

interface PlayerChoicesProps {
  look: PlayerLook;
  children: ReactNode;
  trap?: boolean;
}

function playerChoices(children: ReactNode, parent = ''): { row: ListRow; choose?(): void; preferred?: boolean }[] {
  return Children.toArray(children).flatMap((child, i) => {
    if (!isValidElement(child)) return [];
    const id = `${parent}/${child.key ?? i}`;
    if (child.type === Fragment) return playerChoices((child.props as { children?: ReactNode }).children, id);
    if (child.type === MenuSection) {
      const { title, children } = child.props as MenuSectionProps;
      return [{ row: { id, title, kind: 'heading' } }, ...playerChoices(children, id)];
    }
    if (child.type === MenuHeading) return [{ row: { id, title: (child.props as { text: string }).text, kind: 'heading' } }];
    if (child.type === MenuRule) return [{ row: { id, title: '', kind: 'heading' } }];
    if (child.type !== ChoiceRow && child.type !== VersionChoiceRow) return [];
    const props = child.props as Choice;
    const version = child.type === VersionChoiceRow ? child.props as VersionChoice : null;
    const facts = version?.chips.map(chip => chip === '3D' ? version.stereoLabel ?? chip : chip).join(' · ');
    const detail = version ? [facts, version.status].filter(Boolean).join(' · ') : props.detail;
    return [{
      row: { id: props.testID ?? id, testID: props.testID, title: props.name, detail, kind: 'choice',
        checked: props.selected, disabled: !props.enabled, pending: props.pending },
      preferred: props.enabled && (props.focus ?? props.selected),
      choose: props.onChoose,
    }];
  });
}

/** Native choices live inside the existing panel, along with its separate buttons and fields. */
export function PlayerChoices({ look, children, trap = false }: PlayerChoicesProps) {
  const NativeList = useNativeMixedList();
  if (!NativeList) return <>{children}</>;
  const choices = playerChoices(children);
  if (!choices.length) return null;
  const selected = choices.find(choice => choice.row.checked)?.row.id;
  const initialFocus = choices.find(choice => choice.preferred)?.row.id;
  return <PlayerList look={look} rows={choices.map(choice => choice.row)} selected={selected}
    initialFocus={initialFocus} trap={trap} onPick={({ id, index }) => {
      const choice = choices[index];
      (choice?.row.id === id ? choice : choices.find(item => item.row.id === id))?.choose?.();
    }} />;
}

export function PlayerList({ look, rows, selected, initialFocus, trap = false, onPick }: {
  look: PlayerLook; rows: readonly ListRow[]; selected?: string; initialFocus?: string; trap?: boolean;
  onPick: import('../../native-list').NativeListProps['onPick'];
}) {
  const NativeList = useNativeMixedList();
  const room = useContext(ChoiceRoom);
  const { height, fontScale } = useWindowDimensions();
  if (!NativeList || !rows.length) return null;
  const rowHeight = look.size(48);
  return <NativeList rows={rows} selected={selected} initialFocus={initialFocus} autoFocus trap={trap}
    still={look.still} onPick={onPick}
    style={{ height: Math.min(room ?? height * 0.55, rows.length * rowHeight * Math.max(1, fontScale)) }}
    look={{ height: rowHeight, radius: look.size(12), padding: look.size(12), gap: look.size(12),
      ink: look.ink, secondary: look.inkQuiet, accent: look.accent,
      focus: look.tv ? look.ink : look.controlHover, focusInk: look.tv ? look.inkInverse : undefined,
      focusEdge: look.tv ? undefined : look.accent, selected: look.control,
      font: look.text(14, 500, look.ink).fontFamily, titleSize: look.size(14), titleWeight: '500',
      detailSize: look.size(12), check: 'leading' }} />;
}

/** One choice: a check on the active item (a spinner while the engine switches), its name and one muted detail. */
export function ChoiceRow({ look, name, detail, selected, pending, enabled, onChoose, testID, focus: preferred }: Choice) {
  const largeText = useWindowDimensions().fontScale >= LARGE_MENU_TEXT_SCALE;
  const claim = useFocusClaim(enabled && (preferred ?? selected));
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const lit = look.tv && focus;
  const ink = lit ? look.inkInverse : look.ink;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled: !enabled, busy: !!pending }}
      {...(Platform.OS === 'web' ? { 'aria-checked': selected, 'aria-busy': !!pending } : {})}
      accessibilityLabel={detail ? `${name}, ${detail}` : name}
      disabled={!enabled}
      hasTVPreferredFocus={claim}
      testID={testID}
      onPress={onChoose}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      onFocus={event => setFocus(isFocusVisible(event.currentTarget))} onPointerDown={() => setFocus(false)}
      onBlur={() => setFocus(false)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: look.size(12),
        minHeight: look.size(44),
        paddingHorizontal: look.size(12),
        paddingVertical: look.size(8),
        borderRadius: look.size(12),
        backgroundColor: lit ? look.ink : hover ? look.controlHover : selected ? look.control : 'transparent',
        opacity: enabled || selected ? 1 : 0.4,
        outlineColor: look.accent,
        outlineStyle: 'solid',
        outlineWidth: focus && !look.tv ? 2 : 0, outlineOffset: -2,
        ...tvFocusRing(look, focus),
      }}
    >
      <View style={{ width: look.size(16), height: look.size(16), alignItems: 'center', justifyContent: 'center' }}>
        {pending ? (
          <Spinner look={look} size={look.size(14)} />
        ) : selected ? (
          <PlayerIcon name="check" size={look.size(14)} color={lit ? look.inkInverse : look.accent} />
        ) : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: look.size(4),
        ...(!largeText && { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }) }}>
        <Text numberOfLines={largeText ? undefined : 3} style={[look.text(14, selected ? 650 : 500, ink), { maxWidth: '100%' }]}>{name}</Text>
        {detail ? <Text style={[look.text(12, 400, lit ? look.inkInverse : look.inkQuiet),
          { maxWidth: '100%', fontVariant: ['tabular-nums'] }]}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}

interface VersionChoice extends Omit<Choice, 'detail'> {
  chips: string[];
  stereoLabel?: string;
  status: string;
  unavailable?: boolean;
}

export function FactChip({ look, label, lit, compact, onLayout, testID }: {
  look: PlayerLook;
  label: string;
  lit?: boolean;
  compact?: boolean;
  onLayout?(event: LayoutChangeEvent): void;
  testID?: string;
}) {
  const ink = lit ? look.inkInverse : look.inkQuiet;
  return <Text onLayout={onLayout} testID={testID} style={[compact ? look.factText(ink) : look.text(10, 600, ink), {
    paddingHorizontal: look.size(6), paddingVertical: compact ? 0 : look.size(2), borderRadius: look.size(6),
    backgroundColor: lit ? 'transparent' : look.control, maxWidth: compact ? undefined : '100%',
    flexShrink: compact ? 0 : undefined,
  }]}>{label}</Text>;
}

/** A source version gets the horizontal room it deserves: name first, compact facts below. */
export function VersionChoiceRow({ look, name, chips, stereoLabel, status, selected, pending, enabled, unavailable, onChoose, testID, focus: preferred }: VersionChoice) {
  const largeText = useWindowDimensions().fontScale >= LARGE_MENU_TEXT_SCALE;
  const claim = useFocusClaim(enabled && (preferred ?? selected));
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const lit = look.tv && focus;
  const ink = lit ? look.inkInverse : look.ink;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled: !enabled, busy: !!pending }}
      {...(Platform.OS === 'web' ? { 'aria-checked': selected, 'aria-busy': !!pending } : {})}
      accessibilityLabel={`${name}, ${[...chips.map(chip => chip === '3D' ? stereoLabel || chip : chip), status].filter(Boolean).join(', ')}`}
      disabled={!enabled}
      hasTVPreferredFocus={claim}
      testID={testID}
      onPress={onChoose}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      onFocus={event => setFocus(isFocusVisible(event.currentTarget))} onPointerDown={() => setFocus(false)} onBlur={() => setFocus(false)}
      style={{
        flexDirection: 'row', alignItems: 'flex-start', gap: look.size(12), minHeight: look.size(58),
        paddingHorizontal: look.size(12), paddingVertical: look.size(10), borderRadius: look.size(12),
        backgroundColor: lit ? look.ink : hover ? look.controlHover : selected ? look.control : 'transparent',
        opacity: unavailable ? 0.45 : enabled || selected ? 1 : 0.55,
        outlineColor: look.accent, outlineStyle: 'solid', outlineWidth: focus && !look.tv ? 2 : 0, outlineOffset: -2,
        ...tvFocusRing(look, focus),
      }}
    >
      <View style={{ width: look.size(16), height: look.size(20), alignItems: 'center', justifyContent: 'center' }}>
        {pending ? <Spinner look={look} size={look.size(14)} /> : selected ? <PlayerIcon name="check" size={look.size(14)} color={lit ? look.inkInverse : look.accent} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: look.size(6) }}>
        <Text numberOfLines={largeText ? undefined : 3} style={[look.text(14, selected ? 650 : 550, ink), { flexShrink: 1 }]}>{name}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: look.size(5) }}>
          {chips.map(chip => <FactChip key={chip} look={look} label={chip} lit={lit} />)}
          {status ? <Text style={[look.text(11, 400, lit ? look.inkInverse : look.inkQuiet), { flexShrink: 1 }]}>{status}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

/** A heading inside a menu: a resolution above its bitrates, a subtitle setting above its segments. */
export function MenuHeading({ look, text, sticky }: { look: PlayerLook; text: string; sticky?: boolean }) {
  const stickyStyle = sticky && Platform.OS === 'web'
    ? ({ position: 'sticky', top: 0, zIndex: 2 } as unknown as TextStyle)
    : undefined;
  return (
    <Text
      accessibilityRole={sticky ? 'header' : undefined}
      aria-level={sticky ? 3 : undefined}
      style={[
        look.text(11, 650, look.inkQuiet),
        {
          letterSpacing: look.size(0.9),
          paddingHorizontal: look.size(12),
          paddingTop: look.size(10),
          paddingBottom: look.size(2),
          backgroundColor: sticky ? look.page : undefined,
        },
        stickyStyle,
      ]}
    >
      {text}
    </Text>
  );
}

interface MenuSectionProps { look: PlayerLook; title: string; children: ReactNode }

export function MenuSection({ look, title, children }: MenuSectionProps) {
  return <View><MenuHeading look={look} text={title} sticky />{children}</View>;
}

export function MenuRule({ look }: { look: PlayerLook }) {
  return (
    <View
      style={{
        height: 1,
        marginVertical: look.size(6),
        marginHorizontal: look.size(12),
        backgroundColor: look.glassEdge,
      }}
    />
  );
}

interface Segments {
  initial?: boolean;
  look: PlayerLook;
  name: string;
  options: { value: string; label: string }[];
  current: string;
  enabled: boolean;
  onPick(value: string): void;
}

/** One setting as a row of segments, the current one filled. */
export function SegmentRow({ initial, look, name, options, current, enabled, onPick }: Segments) {
  const largeText = useWindowDimensions().fontScale >= LARGE_MENU_TEXT_SCALE;
  // Up to five choices share the line. More (streaming quality's nine) keep one line that scrolls
  // sideways, each choice as wide as its label: squeezed, each label broke over several lines, and
  // wrapped, the row took three; either way a phone in landscape lost the next row below the menu.
  const many = segmentsScroll(options.length, largeText);
  const segments = options.map(option => (
    <Segment
      key={option.value}
      look={look}
      label={option.label}
      preferred={initial && option.value === current}
      largeText={largeText}
      many={many}
      on={option.value === current}
      enabled={enabled}
      onPress={() => onPick(option.value)}
    />
  ));
  return (
    <View style={{ gap: look.size(6), paddingHorizontal: look.size(12), paddingVertical: look.size(6) }}>
      <Text style={look.text(12, 400, look.inkQuiet)}>{name}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={name}
        style={many ? { borderRadius: look.size(11), backgroundColor: look.control, overflow: 'hidden' }
          : { flexDirection: 'row', flexWrap: largeText ? 'wrap' : 'nowrap', gap: look.size(2), padding: look.size(3), borderRadius: look.size(11), backgroundColor: look.control }}
      >
        {many
          ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: look.size(2), padding: look.size(3) }}>{segments}</ScrollView>
          : segments}
      </View>
    </View>
  );
}

function Segment({
  preferred,
  look,
  label,
  largeText,
  many,
  on,
  enabled,
  onPress,
}: {
  look: PlayerLook;
  label: string;
  preferred?: boolean;
  largeText: boolean;
  many: boolean;
  on: boolean;
  enabled: boolean;
  onPress(): void;
}) {
  const [focus, setFocus] = useState(false);
  const claim = useFocusClaim(preferred && enabled);
  // Filled means current only. Lighting focus the same way made a row of current segments
  // indistinguishable from the focused one on TV, so there the ring alone carries focus.
  const colors = segmentColors(look, on);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ disabled: !enabled }}
      hasTVPreferredFocus={claim}
      aria-checked={on}
      accessibilityLabel={label}
      disabled={!enabled}
      onPress={onPress}
      onFocus={event => setFocus(isFocusVisible(event.currentTarget))} onPointerDown={() => setFocus(false)}
      onBlur={() => setFocus(false)}
      style={{
        ...(largeText
          ? { maxWidth: '100%', minHeight: look.size(30), paddingHorizontal: look.size(8), paddingVertical: look.size(4) }
          : many ? { minHeight: look.size(30), paddingHorizontal: look.size(10), paddingVertical: look.size(4) }
          : { flex: 1, minHeight: look.size(30), paddingVertical: look.size(4) }),
        minWidth: 0,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: look.size(8),
        backgroundColor: colors.background,
        outlineColor: look.accent,
        outlineStyle: 'solid',
        outlineWidth: focus && !look.tv ? 2 : 0, outlineOffset: -2,
      }}
    >
      <Text style={[look.text(12, 600, colors.label), { textAlign: 'center', maxWidth: '100%' }]}>
        {label}
      </Text>
      {look.tv && focus ? <InsetFocusRing corners={{ borderRadius: look.size(8) }} /> : null}
    </Pressable>
  );
}
