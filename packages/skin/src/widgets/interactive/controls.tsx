import { useCallback, useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TVFocusGuideView, View, type LayoutRectangle, type Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FocusPressable } from '../../focus';
import { HostContext, useHost, type SkinHost } from '../../host';
import { cardMenuBackground } from '../../resolve/ui';
import { useInteraction } from '../common/controls';
import { useFocusClaim } from '../common/focus-claim';
import { useLook } from '../common/look';
import { CompanionPairingCode } from './pairing-code';

interface Action {
  label: string;
  disabled?: boolean;
  onPress(): void;
}

interface Row extends Action { id: string }
interface Companion {
  slot: number;
  status: string;
  url?: string;
  action: Action;
}

interface Props {
  host: SkinHost;
  trigger: Action;
  retry?: Action;
  open: boolean;
  status?: string;
  notice?: string;
  actions: readonly Row[];
  companions: readonly Companion[];
  keyboard?: readonly { key: string; label: string }[];
  quit?: Action;
  onToolbarLayout?(rect: LayoutRectangle): void;
}

/** Controls for a plugin-served surface. The host supplies actions and pairing status. */
export function InteractiveAppControls({ host, ...props }: Props) {
  return <HostContext.Provider value={host}><Controls {...props} /></HostContext.Provider>;
}

function Controls({ trigger, retry, open, status, notice, actions, companions, keyboard, quit, onToolbarLayout }: Omit<Props, 'host'>) {
  const host = useHost();
  const { ui, text } = useLook();
  const insets = useSafeAreaInsets();
  const overlayRef = useRef<ComponentRef<typeof View>>(null);
  const toolbarRef = useRef<ComponentRef<typeof View>>(null);
  const exitRef = useRef<ComponentRef<typeof Pressable>>(null);
  const reportToolbar = useCallback(() => {
    const overlay = overlayRef.current;
    if (!overlay || !onToolbarLayout) return;
    toolbarRef.current?.measureLayout(overlay, (x, y, width, height) => onToolbarLayout({ x, y, width, height }));
  }, [onToolbarLayout]);
  // A right-anchored toolbar can move when the shell resizes without itself changing size.
  useLayoutEffect(() => {
    reportToolbar();
  }, [reportToolbar, host.viewport.width, host.viewport.height, insets.top, insets.right]);
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && open) exitRef.current?.focus();
  }, [open]);
  const pairing = companions.find(item => item.url);
  const widePairing = !!pairing && host.viewport.width >= 720;
  const nav = <ScrollView style={styles.scroll} contentContainerStyle={styles.rows}>
    {status ? <Text accessibilityLiveRegion="polite" style={text({ 'font-size': '14px' })} testID="interactive-status">{status}</Text> : null}
    {actions.map(({ id, ...action }, index) => <Button key={id} {...action} preferred={index === 0} />)}
    {keyboard?.length ? <View style={[styles.companion, { borderColor: ui.glassEdge }]} testID="interactive-keyboard">
      {keyboard.map(({ key, label }, index) => <Text key={index} style={text({ color: '$ui.inkSecondary', 'font-size': '14px' })}>{key} · {label}</Text>)}
    </View> : null}
    {companions.map(({ slot, status, action, url }) => <View key={slot} style={[styles.companion, { borderColor: ui.glassEdge }]}>
      <Text style={text({ color: '$ui.inkSecondary', 'font-size': '14px' })}>{status}</Text>
      <Button {...action} />
      {url && !widePairing && <CompanionPairingCode url={url} />}
    </View>)}
  </ScrollView>;
  const menu = <>{nav}{open && <View style={styles.footer}>
    {quit && <Button {...quit} buttonRef={exitRef} />}
    <Button label="Close menu" onPress={trigger.onPress} />
  </View>}</>;
  const surface = { backgroundColor: cardMenuBackground(ui), borderColor: ui.glassEdgeStrong, borderRadius: ui.radiusPanel };

  return <View ref={overlayRef} collapsable={false} pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.overlay]}
    onLayout={onToolbarLayout ? reportToolbar : undefined}>
    <View ref={toolbarRef} collapsable={false} style={[styles.toolbar, { top: insets.top + 12, right: insets.right + 12 }]}
      onLayout={onToolbarLayout ? reportToolbar : undefined}>
      <Button {...trigger} preferred={!open} canFocus={!open} />
      {retry && <Button {...retry} />}
    </View>
    {notice ? <View pointerEvents="none" style={[styles.notice, surface, { bottom: insets.bottom + 12 }]}>
      <Text accessibilityLiveRegion="polite" style={text({ 'font-size': '14px' })} testID="interactive-notice">{notice}</Text>
    </View> : null}
    {(open || status) ? <View pointerEvents="box-none" style={[styles.center, {
      paddingTop: insets.top + ui.controlHeight + 24, paddingBottom: insets.bottom + 12,
      paddingLeft: insets.left + 12, paddingRight: insets.right + 12,
    }]}>
      <View style={[styles.panel, surface]} testID={open ? 'interactive-menu' : undefined}>
        {open && host.env.tv
          ? <TVFocusGuideView style={styles.scroll} autoFocus trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>{menu}</TVFocusGuideView>
          : menu}
      </View>
      {widePairing && pairing?.url && <View style={[styles.pairing, surface]}><CompanionPairingCode url={pairing.url} /></View>}
    </View> : null}
  </View>;
}

function Button({ label, disabled, onPress, preferred, canFocus = true, buttonRef }: Action & {
  preferred?: boolean; canFocus?: boolean; buttonRef?: React.Ref<ComponentRef<typeof Pressable>>;
}) {
  const { env } = useHost();
  const { ui, text } = useLook();
  const { state, handlers } = useInteraction();
  const claim = useFocusClaim(preferred);
  return <FocusPressable ref={buttonRef} {...handlers} onPress={disabled ? undefined : onPress} accessibilityRole="button"
    accessibilityState={{ disabled }} focusable={canFocus} disabled={disabled && !env.tv} hasTVPreferredFocus={claim}
    style={[styles.button, {
      minHeight: ui.controlHeight,
      borderRadius: Math.min(ui.radiusControl, ui.radiusCard),
      backgroundColor: state.pressed || state.hover ? ui.controlHover : ui.control,
      borderColor: state.focus ? ui.accent : 'transparent',
      opacity: disabled ? 0.5 : 1,
    }]}>
    <Text style={text({ 'font-size': `${ui.controlFontSize}px` })}>{label}</Text>
  </FocusPressable>;
}

const styles = StyleSheet.create({
  overlay: { zIndex: 1 },
  toolbar: { position: 'absolute', flexDirection: 'row', gap: 8, zIndex: 1 },
  notice: { position: 'absolute', alignSelf: 'center', maxWidth: '90%', padding: 12, borderWidth: 1, zIndex: 1 },
  center: { flex: 1, flexDirection: 'row', gap: 16, alignItems: 'center', justifyContent: 'center' },
  panel: { width: 340, maxWidth: '100%', maxHeight: '100%', borderWidth: 1, overflow: 'hidden' },
  pairing: { width: 320, maxHeight: '100%', borderWidth: 1, padding: 16 },
  scroll: { flexShrink: 1, minHeight: 0 },
  rows: { padding: 16, gap: 8 },
  footer: { paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
  companion: { paddingVertical: 8, gap: 8, borderTopWidth: 1 },
  button: { justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 6, borderWidth: 2 },
});
