// The appearance picker (the documents' `openPicker` action): every built-in skin document by
// its name, tagline, preview and swatches. Choosing one applies it at once and is remembered on
// this device. It is the app's own chrome, drawn the same under every document.
import { FocusPressable as Pressable } from '@vela/skin/src/focus';
import { Image, type ImageSource } from 'expo-image';
import { useCallback, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  findNodeHandle,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { SkinDocument } from '@vela/protocol/skin';
import { msg } from '@vela/core';
import { useFocusClaim } from '@vela/skin/src/widgets/common/focus-claim';
import { SheetModal, useSheetEntryFocus } from '@vela/skin/src/widgets/common/sheet-modal';
import { lastInput, guidedTvFocus, isTvFocus } from '@vela/skin/src/tv-focus';
import { FocusBoundary } from './focus-boundary';
import { pickerRevealOffset } from './picker-scroll';

interface Props {
  documents: SkinDocument[];
  current: number;
  locked?: boolean;
  image(path: string): ImageSource | number | undefined;
  branding?: { name?: string; wordmark?: { url: string; dark?: string } };
  onPick(index: number): void;
  onClose(): void;
}

export function AppearancePicker({ documents, current, locked, image, branding, onPick, onClose }: Props) {
  const { width } = useWindowDimensions();
  // Over the whole window (outside the screens, which pad by the safe area): clear of it too.
  const insets = useSafeAreaInsets();
  const small = width - insets.left - insets.right < 640;

  const close = useRef<ComponentRef<typeof Pressable>>(null);
  const guided = guidedTvFocus();
  const enterAtClose = guided || (isTvFocus() && !!locked);
  // At wide sizes Close can sit beyond the last column. Give Down a target in the grid.
  const [firstCard, setFirstCard] = useState<number>();
  const linkFirstCard = useCallback((target: ComponentRef<typeof Pressable> | null) => {
    setFirstCard(target ? findNodeHandle(target) ?? undefined : undefined);
  }, []);

  // The card that takes focus (the current one, first) scrolls into view: a TV focus engine
  // focuses an offscreen card without moving the grid, which would leave no focus on screen.
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const view = useRef({ y: 0, height: 0 });
  const cards = useRef<Record<number, { y: number; height: number }>>({});
  // Focus can arrive before layout: keep the request until both sizes are known.
  const pending = useRef<number | undefined>(undefined);
  const reveal = (index: number) => {
    const card = cards.current[index];
    const { y, height } = view.current;
    pending.current = !card || !height ? index : undefined;
    if (pending.current !== undefined || !card) return;
    const offset = pickerRevealOffset(card, { y, height }, GRID_PADDING);
    if (offset !== y) scroller.current?.scrollTo({ y: offset, animated: false });
  };

  return (
    <SheetModal openedBy={lastInput()} open scrim="rgba(5, 6, 8, 0.86)" onRequestClose={onClose} initialFocus={enterAtClose ? close : undefined}>
      <FocusBoundary active trap style={[styles.frame, { paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }]} accessibilityViewIsModal>
        <View style={[styles.panel, small && styles.panelSmall]}>
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header" aria-level={2}>{msg('ui.appearance')}</Text>
            <Choice buttonRef={close} entry={enterAtClose} nextFocusDown={firstCard}
              style={styles.close} focusedStyle={styles.closeFocused} label={msg('ui.close')} onPress={onClose}>
              <Text style={styles.closeText}>✕</Text>
            </Choice>
          </View>
          {locked ? <Text style={styles.tagline}>Appearance is set by the server owner.</Text> : null}
          <ScrollView ref={scroller} style={styles.scroller} contentContainerStyle={styles.grid} scrollEventThrottle={16}
            onLayout={event => { view.current.height = event.nativeEvent.layout.height; if (pending.current !== undefined) reveal(pending.current); }}
            onScroll={event => { view.current.y = event.nativeEvent.contentOffset.y; }}>
            {documents.map((doc, index) => (
              <DocumentCard
                key={doc.id}
                doc={doc}
                preview={doc.preview ? image(doc.preview) : undefined}
                branding={branding}
                selected={index === current}
                preferred={!enterAtClose && index === current}
                disabled={locked}
                buttonRef={guided && !locked && index === 0 ? linkFirstCard : undefined}
                small={small}
                onPress={() => { if (!locked) onPick(index); }}
                onLayout={layout => { cards.current[index] = layout; if (pending.current === index) reveal(index); }}
                onFocus={() => reveal(index)}
              />
            ))}
          </ScrollView>
        </View>
      </FocusBoundary>
    </SheetModal>
  );
}

interface DocumentCardProps {
  doc: SkinDocument;
  preview: ImageSource | number | undefined;
  branding?: Props['branding'];
  selected: boolean;
  preferred: boolean;
  disabled?: boolean;
  buttonRef?: Ref<ComponentRef<typeof Pressable>>;
  small: boolean;
  onPress(): void;
  onLayout(layout: { y: number; height: number }): void;
  onFocus(): void;
}

/** One document: its preview, name, tagline and up to six swatches. */
function DocumentCard({ doc, preview, branding, selected, preferred, disabled, buttonRef, small, onPress, onLayout, onFocus }: DocumentCardProps) {
  const ownerMark = branding?.wordmark?.dark || branding?.wordmark?.url;
  return (
    <Choice
      label={doc.name}
      selected={selected}
      disabled={disabled}
      buttonRef={buttonRef}
      preferred={preferred}
      onPress={onPress}
      onLayout={onLayout}
      onFocus={onFocus}
      style={[styles.card, small && styles.cardSmall]}
      cardOutline
    >
      <View style={styles.preview}>
        {preview ? <Image source={preview} style={styles.previewImage} contentFit="cover" /> : null}
        {ownerMark ? <View style={styles.previewBrand}><Image source={{ uri: ownerMark }} style={styles.previewWordmark} contentFit="contain" /></View>
          : branding?.name ? <View style={styles.previewBrand}><Text style={styles.previewName} numberOfLines={1}>{branding.name}</Text></View> : null}
      </View>
      <View style={styles.meta}>
        <Text style={styles.name} numberOfLines={1}>{doc.name}</Text>
        {doc.tagline ? <Text style={styles.tagline} numberOfLines={2}>{doc.tagline}</Text> : null}
        <View style={styles.swatches}>
          {doc.swatches.slice(0, 6).map((colour, i) => (
            <View key={i} style={[styles.swatch, { backgroundColor: colour }]} />
          ))}
        </View>
      </View>
    </Choice>
  );
}

interface ChoiceProps {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  /** Takes the TV focus engine's first focus. */
  preferred?: boolean;
  entry?: boolean;
  buttonRef?: Ref<ComponentRef<typeof Pressable>>;
  nextFocusDown?: number;
  onPress(): void;
  onLayout?(layout: { y: number; height: number }): void;
  onFocus?(): void;
  style: StyleProp<ViewStyle>;
  focusedStyle?: ViewStyle;
  cardOutline?: boolean;
  children: ReactNode;
}

/** A focusable choice: keyboard, pointer and the TV focus engine show the same focus look. */
function Choice({ label, selected, disabled, preferred, entry = false, buttonRef, nextFocusDown, onPress, onLayout, onFocus, style, focusedStyle, cardOutline, children }: ChoiceProps) {
  const claim = useFocusClaim(preferred);
  const { focusable, onEntryFocus } = useSheetEntryFocus(entry);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const highlighted = focused || hovered;
  // A pointer press focuses its target (on pointer down, before the press starts). Scrolling it into
  // view then would move the card from under the pointer and cancel the press, so only keyboard and
  // TV focus reveal it.
  const pressing = useRef(false);
  return (
    <Pressable
      ref={buttonRef}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      focusable={focusable}
      nextFocusDown={nextFocusDown}
      hasTVPreferredFocus={claim}
      onPress={onPress}
      onLayout={onLayout ? event => onLayout(event.nativeEvent.layout) : undefined}
      onPointerDown={() => { pressing.current = true; }}
      onPointerUp={() => { pressing.current = false; }}
      onPointerCancel={() => { pressing.current = false; }}
      onFocus={() => { setFocused(true); onEntryFocus?.(); if (!pressing.current) onFocus?.(); }}
      onBlur={() => setFocused(false)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={[style, highlighted && focusedStyle]}
    >
      {children}
      {cardOutline && (highlighted || selected) ? (
        <View pointerEvents="none" style={[styles.cardOutline, highlighted && styles.cardFocused]} />
      ) : null}
    </Pressable>
  );
}

const GRID_PADDING = 10;

const styles = StyleSheet.create({
  frame: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  panel: { width: '88%', maxWidth: 1480, maxHeight: '88%', borderRadius: 28, backgroundColor: '#12151a', borderWidth: 1, borderColor: '#ffffff1f', padding: 32, gap: 24 },
  panelSmall: { width: '94%', padding: 18, borderRadius: 22 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: '#f5f1e9', fontSize: 28, fontWeight: '600' },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ffffff12' },
  closeFocused: { backgroundColor: '#ffffff33' },
  closeText: { color: '#f5f1e9', fontSize: 18 },
  scroller: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 20, padding: GRID_PADDING },
  card: { width: 300, borderRadius: 18, backgroundColor: '#1b1f26', overflow: 'hidden' },
  cardSmall: { width: '100%' },
  cardOutline: { ...StyleSheet.absoluteFill, zIndex: 1, borderRadius: 18, borderWidth: 2, borderColor: '#dcb998' },
  cardFocused: { borderColor: '#f5f1e9', borderWidth: 3 },
  preview: { width: '100%', aspectRatio: 16 / 9, flexShrink: 0, overflow: 'hidden', backgroundColor: '#0b0d10' },
  previewImage: { width: '100%', height: '100%' },
  previewBrand: { position: 'absolute', left: 8, top: 8, minWidth: 76, maxWidth: 150, height: 34, paddingHorizontal: 8, borderRadius: 7, backgroundColor: '#090b0ee6', alignItems: 'center', justifyContent: 'center' },
  previewWordmark: { width: 128, height: 24 },
  previewName: { maxWidth: 132, color: '#f5f1e9', fontSize: 13, fontWeight: '700' },
  meta: { padding: 16, gap: 6 },
  name: { color: '#f5f1e9', fontSize: 18, fontWeight: '600' },
  tagline: { color: '#b6b8bb', fontSize: 14, lineHeight: 19 },
  swatches: { flexDirection: 'row', gap: 6, marginTop: 6 },
  swatch: { width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: '#ffffff33' },
});
