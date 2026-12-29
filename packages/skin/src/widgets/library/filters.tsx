import { listItemForEvent } from '../../native-list-model';
import { useNativeMixedList, type ListRow } from '../../native-list';
// The browse toolbar's Filters, Sort and Jump panels. One compact button opens each: a popover under it
// on a desktop web page, a sheet from the bottom of a phone, a centred panel on TV (a modal focus
// scope the D-pad walks from its first control). Every facet, kind, watched, favourite, genre
// and year control lives in Filters; a facet's values open in the same panel, with a way back.
import { useEffect, useRef, useState, createContext, useContext, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { msg, number, type LibraryJumpBucket, type LibraryModel } from '@vela/core';
import { useVela } from '@vela/core/react';
import type { FacetValue, LibraryFacet } from '@vela/protocol/types';
import { blurSurfaceBackground, supportsBackdropBlur } from '../../backdrop-blur';
import { controlHeightRows } from '../../control-height';
import { FocusPressable } from '../../focus';
import { useHost, type WidgetProps } from '../../host';
import { holdBack } from '../../menu-key';
import { systemTvFocus, lastInput } from '../../tv-focus';
import { Glyph } from '../common/controls';
import { useFocusClaim } from '../common/focus-claim';
import { ContentLoader } from '../common/loading';
import { useLook } from '../common/look';
import { sheetInsets } from '../common/sheet-layout';
import { BottomSheet, SheetModal } from '../common/sheet-modal';
import { TextField } from '../common/text-field';
import { activeJumpBucket, JUMP_TILE_GAP, jumpGridColumns, jumpGridRows, jumpTo } from './jump';
import { Button, CENTRED, ToolbarField } from './toolbar-controls';
import { activeFilters, clearFiltersArg, facetLabel, lockedFacet } from './toolbar-model';
import { YearInput } from './year-input';

/** Where a panel's button sits in the window, so a popover opens under it. */
export interface Anchor { x: number; y: number; width: number; height: number }

type Placement = 'popover' | 'sheet' | 'centre';
/** Back requests closer together than this are one press. */
const SAME_PRESS_MS = 400;

const facetField = {
  padding: '0px 12px',
  ...controlHeightRows('$ui.controlHeight'),
  border: '1px solid $ui.glassEdge',
  'border-radius': '$ui.radiusControl',
  'background-color': '$ui.control',
};

function usePlacement(anchor: Anchor | undefined): Placement {
  const host = useHost();
  if (host.env.isTV) return 'centre';
  if (host.viewport.width < 600) return 'sheet';
  return anchor && Platform.OS === 'web' ? 'popover' : 'centre';
}

/** A panel over the page. A press outside closes it; Escape and Back take `onBack` (a facet's
 * values back to the Filters list), which is closing at the top level. On tvOS a modal dismisses
 * itself on Menu before telling onRequestClose (react-native-tvos), so there Menu closes the
 * panel from anywhere and the state follows; its on-screen back arrow still steps back. */
function Panel({ label, anchor, onClose, onBack = onClose, children, width = 380 }: { label: string; anchor?: Anchor; onClose(): void; onBack?(): void; children: ReactNode; width?: number }) {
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
  useEffect(() => holdBack(() => { goBack(); return true; }), []);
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
  return <SheetModal openedBy={lastInput()} open scrim={placement === 'popover' ? 'rgba(0, 0, 0, 0.16)' : look.ui.scrim} still={look.still} onRequestClose={systemTvFocus() ? () => close.current() : goBack}>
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
function PanelList({ children, contentStyle }: { children: ReactNode; contentStyle: ViewStyle }) {
  return useContext(InBottomSheet)
    ? <View style={contentStyle}>{children}</View>
    : <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={contentStyle}>{children}</ScrollView>;
}

type LibraryChoice = ListRow & { choose?(): void };

function LibraryChoices({ items, onClose, selected, onBack, columns = 1 }: {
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

function PanelHeader({ title, onDone, back }: { title: string; onDone(): void; back?: { label: string; onPress(): void } }) {
  const look = useLook();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    {back && <Button icon="back" iconOnly label={back.label} onPress={back.onPress} />}
    <Text accessibilityRole="header" style={[look.text({ 'font-size': '18px', 'font-weight': '650' }), { flex: 1 }]}>{title}</Text>
    <Button label={msg('library.done')} quiet onPress={onDone} />
  </View>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const look = useLook();
  return <View accessibilityRole={Platform.OS === 'web' ? 'group' as never : undefined} accessibilityLabel={title} style={{ gap: 8 }}>
    <Text style={look.text({ color: '$ui.inkSecondary', 'font-size': '13px', 'font-weight': '600' })}>{title}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>
  </View>;
}

/** Every filter a library offers, with a Clear all while any is in force. */
export function FiltersPanel({ anchor, labels, onLabels, onClose, ctx }: {
  anchor?: Anchor; labels: Record<string, Record<string, string>>; onLabels(field: string, values: Record<string, string>): void; onClose(): void; ctx: WidgetProps['ctx'];
}) {
  const host = useHost();
  const look = useLook();
  const NativeList = useNativeMixedList();
  const page = host.env.library;
  const model = page?.model;
  const locked = lockedFacet(page);
  const [facet, setFacet] = useState<LibraryFacet>();
  if (!model) return null;
  const filter = (arg: string) => host.dispatch('libraryFilter', arg);
  const active = activeFilters(model, labels, locked);
  const facets = model.canSearch ? (model.facets ?? []).filter(candidate => candidate.id !== locked) : [];
  const offers = (...ids: string[]) => facets.some(candidate => ids.includes(candidate.id));
  const { canPlayed, canFavorite } = model;
  if (facet) {
    return <Panel label={facet.label} anchor={anchor} onClose={onClose} onBack={() => setFacet(undefined)}>
      {facet.type === 'yearRange' ? <YearRange key={facet.id} facet={facet} selected={model.facetFilters?.[facet.id]?.[0]}
        onBack={() => setFacet(undefined)} onClose={onClose} /> : <FacetValues facet={facet} selected={model.facetFilters?.[facet.id] ?? []} onBack={() => setFacet(undefined)} onClose={onClose}
        onLabels={values => onLabels(facet.id, values)} />}
    </Panel>;
  }
  if (NativeList) {
    const items: LibraryChoice[] = facets.map(candidate => {
      const chosen = model.facetFilters?.[candidate.id] ?? [];
      const count = msg('library.facetSelected', { count: chosen.length });
      const detail = chosen.length === 1 ? facetLabel(candidate, chosen[0]!, labels, count)
        : chosen.length ? count : msg('library.facetAny');
      return { id: `facet|${candidate.id}`, title: candidate.label, detail, trailing: '›', choose: () => setFacet(candidate) };
    });
    const heading = (id: string, title: string) => items.push({ id, title, kind: 'heading' });
    const choice = (id: string, title: string, checked: boolean, arg = id) =>
      items.push({ id, title, kind: 'choice', checked, choose: () => filter(arg) });
    if (model.kinds.length > 1) {
      heading('kind', msg('library.kind'));
      choice('kind|', msg('library.allKinds'), !model.kindFilter);
      for (const kind of model.kinds) choice(`kind|${kind.id}`, kind.label, model.kindFilter === kind.id);
    }
    if (model.canAvailability) {
      heading('availability', msg('watchlist.availability'));
      choice('availability|', msg('library.filter.all'), !model.availabilityFilter);
      choice('availability|available', msg('watchlist.available'), model.availabilityFilter === 'available');
      choice('availability|waiting', msg('watchlist.waiting'), model.availabilityFilter === 'waiting');
    }
    if (canPlayed || canFavorite) {
      heading('played', msg('library.watched'));
      if (canPlayed) {
        choice('played|', msg('library.filter.all'), !model.playedFilter);
        choice('played|false', msg('library.filter.unwatched'), model.playedFilter === 'false');
        choice('played|true', msg('library.filter.watched'), model.playedFilter === 'true');
      }
      if (canFavorite) choice('favorite', msg('library.filter.favorites'), !!model.favoriteFilter, model.favoriteFilter ? 'favorite|' : 'favorite|true');
    }
    if (model.genres.length && !offers('genre')) {
      heading('genre', msg('library.genre'));
      choice('genre|', msg('library.anyGenre'), !model.genreFilter);
      for (const genre of model.genres) choice(`genre|${genre.id}`, genre.label, model.genreFilter === genre.id);
    }
    return <Panel label={msg('library.filters')} anchor={anchor} onClose={onClose}>
      <PanelHeader title={msg('library.filters')} onDone={onClose} />
      <LibraryChoices items={items} onClose={onClose} />
      {model.canYear && !offers('year') && <Section title={msg('library.year')}>
        <ToolbarField width={120}><YearInput ctx={ctx} params={{ placeholder: 'YYYY', label: msg('library.year'), placeholderColor: look.ui.inkSecondary }} /></ToolbarField>
      </Section>}
      {!!active.length && <View style={{ flexDirection: 'row', justifyContent: 'flex-start' }}>
        <Button label={msg('library.clearFilters')} quiet onPress={() => filter(clearFiltersArg(model, locked))} />
      </View>}
    </Panel>;
  }
  return <Panel label={msg('library.filters')} anchor={anchor} onClose={onClose}>
    <PanelHeader title={msg('library.filters')} onDone={onClose} />
    <PanelList contentStyle={{ gap: 18, paddingVertical: 2 }}>
      {!!facets.length && <View style={{ gap: 8 }}>{facets.map(candidate => {
        const chosen = model.facetFilters?.[candidate.id] ?? [];
        const summary = chosen.length === 1 ? facetLabel(candidate, chosen[0]!, labels, msg('library.facetSelected', { count: 1 })) : chosen.length ? msg('library.facetSelected', { count: chosen.length }) : msg('library.facetAny');
        return <FacetRow key={candidate.id} label={candidate.label} summary={summary} chosen={chosen.length > 0} onPress={() => setFacet(candidate)} />;
      })}</View>}
      {model.kinds.length > 1 && <Section title={msg('library.kind')}>
        <Button role="radio" label={msg('library.allKinds')} selected={!model.kindFilter} onPress={() => filter('kind|')} />
        {model.kinds.map(kind => <Button key={kind.id} role="radio" label={kind.label} selected={model.kindFilter === kind.id} onPress={() => filter(`kind|${kind.id}`)} />)}
      </Section>}
      {model.canAvailability && <Section title={msg('watchlist.availability')}>
        <Button role="radio" label={msg('library.filter.all')} selected={!model.availabilityFilter} onPress={() => filter('availability|')} />
        <Button role="radio" label={msg('watchlist.available')} selected={model.availabilityFilter === 'available'} onPress={() => filter('availability|available')} />
        <Button role="radio" label={msg('watchlist.waiting')} selected={model.availabilityFilter === 'waiting'} onPress={() => filter('availability|waiting')} />
      </Section>}
      {(canPlayed || canFavorite) && <Section title={msg('library.watched')}>
        {canPlayed && <>
          <Button role="radio" label={msg('library.filter.all')} selected={!model.playedFilter} onPress={() => filter('played|')} />
          <Button role="radio" label={msg('library.filter.unwatched')} selected={model.playedFilter === 'false'} onPress={() => filter('played|false')} />
          <Button role="radio" label={msg('library.filter.watched')} selected={model.playedFilter === 'true'} onPress={() => filter('played|true')} />
        </>}
        {canFavorite && <Button role="checkbox" label={msg('library.filter.favorites')} selected={model.favoriteFilter} onPress={() => filter(model.favoriteFilter ? 'favorite|' : 'favorite|true')} />}
      </Section>}
      {!!model.genres.length && !offers('genre') && <Section title={msg('library.genre')}>
        <Button role="radio" label={msg('library.anyGenre')} selected={!model.genreFilter} onPress={() => filter('genre|')} />
        {model.genres.map(genre => <Button key={genre.id} role="radio" label={genre.label} selected={model.genreFilter === genre.id} onPress={() => filter(`genre|${genre.id}`)} />)}
      </Section>}
      {model.canYear && !offers('year') && <Section title={msg('library.year')}>
        <ToolbarField width={120}><YearInput ctx={ctx} params={{ placeholder: 'YYYY', label: msg('library.year'), placeholderColor: look.ui.inkSecondary }} /></ToolbarField>
      </Section>}
    </PanelList>
    {!!active.length && <View style={{ flexDirection: 'row', justifyContent: 'flex-start' }}>
      <Button label={msg('library.clearFilters')} quiet onPress={() => filter(clearFiltersArg(model, locked))} />
    </View>}
  </Panel>;
}

/** A facet in the Filters panel: its name, what is chosen, and the way into its values. */
function FacetRow({ label, summary, chosen, onPress }: { label: string; summary: string; chosen: boolean; onPress(): void }) {
  const look = useLook();
  const [focused, focus] = useState(false);
  return <FocusPressable accessibilityRole="button" accessibilityLabel={`${label}: ${summary}`} onPress={onPress} onFocus={() => focus(true)} onBlur={() => focus(false)}
    style={look.box({ display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '12px', padding: '0px 12px', ...controlHeightRows('$ui.controlHeight'), 'flex-shrink': '0',
      'border-radius': '$ui.radiusControl', 'background-color': focused ? '$ui.controlHover' : '$ui.control', border: `1px solid ${focused ? '$ui.accent' : '$ui.glassEdge'}` })}>
    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 }}>
      <Text accessible={false} style={[look.text({ 'font-size': '$ui.controlFontSize', 'font-weight': '600' }), { maxWidth: '100%' }]}>{label}</Text>
      <Text accessible={false} style={[look.text({ color: chosen ? '$ui.ink' : '$ui.inkSecondary', 'font-size': '$ui.controlFontSize' }), { maxWidth: '100%', marginStart: 'auto', textAlign: 'right' }]}>{summary}</Text>
    </View>
    <Text accessible={false} style={look.text({ color: '$ui.inkSecondary', 'font-size': '18px' })}>›</Text>
  </FocusPressable>;
}

/** One facet value: its name, how many titles have it, and a check while chosen. */
function ValueRow({ label, count, selected, multi, onPress }: { label: string; count?: number; selected: boolean; multi: boolean; onPress(): void }) {
  const look = useLook();
  const [focused, focus] = useState(false);
  const ink = selected ? look.ui.ink : look.ui.inkSecondary;
  return <FocusPressable accessibilityRole={multi ? 'checkbox' : 'radio'} accessibilityLabel={count === undefined ? label : `${label}, ${number(count)}`} accessibilityState={{ checked: selected }}
    {...(Platform.OS === 'web' ? { 'aria-checked': selected } : {})} onPress={onPress} onFocus={() => focus(true)} onBlur={() => focus(false)}
    style={look.box({ display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '10px', padding: '0px 12px', ...controlHeightRows('40px'), 'flex-shrink': '0',
      'border-radius': '$ui.radiusControl', 'background-color': focused ? '$ui.controlHover' : selected ? '$ui.control' : 'transparent', border: `1px solid ${focused ? '$ui.accent' : 'transparent'}` })}>
    <View style={{ width: look.px(18), alignItems: 'center' }}>{selected && <Glyph inPoints symbol="checkmark" size={look.px(16)} color={look.ui.accent} />}</View>
    <Text accessible={false} style={[look.text({ 'font-size': '$ui.controlFontSize', 'font-weight': selected ? '650' : '500' }), { flex: 1, minWidth: 0 }]}>{label}</Text>
    {count !== undefined && <Text accessible={false} style={[look.text({ 'font-size': '13px', 'font-weight': '500' }), { color: ink }]}>{number(count)}</Text>}
  </FocusPressable>;
}

function YearRange({ facet, selected, onBack, onClose }: { facet: LibraryFacet; selected?: string; onBack(): void; onClose(): void }) {
  const host = useHost();
  const look = useLook();
  const [from, setFrom] = useState(selected?.split(':')[0] ?? '');
  const [to, setTo] = useState(selected?.split(':')[1] ?? '');
  const valid = /^\d{4}$/.test(from) && /^\d{4}$/.test(to) && Number(from) > 0 && from <= to;
  const style = [look.text({}), look.box(facetField), { flexGrow: 1, flexBasis: 0, minWidth: 0 } as const];
  function apply(value?: string) {
    const facets = { ...host.env.library?.model?.facetFilters };
    if (value) facets[facet.id] = [value];
    else delete facets[facet.id];
    host.dispatch('libraryFilter', `facets|${JSON.stringify(facets)}`);
    onBack();
  }
  return <>
    <PanelHeader title={facet.label} onDone={onClose} back={{ label: msg('library.filters'), onPress: onBack }} />
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <TextField accessibilityLabel={msg('library.yearFrom')} placeholder={msg('library.yearFrom')} placeholderTextColor={look.ui.inkSecondary}
        value={from} onChangeText={setFrom} keyboardType="number-pad" maxLength={4} style={style} />
      <TextField accessibilityLabel={msg('library.yearTo')} placeholder={msg('library.yearTo')} placeholderTextColor={look.ui.inkSecondary}
        value={to} onChangeText={setTo} keyboardType="number-pad" maxLength={4} style={style} />
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Button wrapLabel label={msg('library.applyRange')} disabled={!valid} onPress={() => apply(`${from}:${to}`)} />
      {selected && <Button wrapLabel label={msg('library.clearRange')} quiet onPress={() => apply()} />}
    </View>
  </>;
}

/** A facet's values, searchable and paged; a choice applies at once. */
function FacetValues({ facet, selected, onBack, onClose, onLabels }: {
  facet: LibraryFacet; selected: string[]; onBack(): void; onClose(): void; onLabels(values: Record<string, string>): void;
}) {
  const host = useHost();
  const NativeList = useNativeMixedList();
  const store = useVela();
  const look = useLook();
  const model = host.env.library!.model!;
  const libraryId = model.id;
  const tab = host.env.library?.tabId;
  const [query, setQuery] = useState('');
  const [values, setValues] = useState<FacetValue[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const generation = useRef(0);
  const labels = useRef(onLabels); labels.current = onLabels;
  useEffect(() => {
    let active = true;
    const leave = new AbortController();
    generation.current++;
    setLoading(true); setFailed(false);
    const timer = setTimeout(() => {
      void store.catalogue.libraryFacets(libraryId, facet.id, query, undefined, leave.signal, tab).then(page => {
        if (!active) return;
        setValues(page.items); setCursor(page.nextCursor);
        labels.current(Object.fromEntries(page.items.map(v => [v.id, v.label])));
      }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setLoading(false); });
    }, 250);
    return () => { active = false; leave.abort(); generation.current++; clearTimeout(timer); };
  }, [store, libraryId, facet.id, query, attempt, tab]);
  function choose(id: string) {
    const next = { ...model.facetFilters };
    const current = next[facet.id] ?? [];
    next[facet.id] = current.includes(id) ? current.filter(value => value !== id) : facet.multi ? [...current, id] : [id];
    if (!next[facet.id]!.length) delete next[facet.id];
    host.dispatch('libraryFilter', `facets|${JSON.stringify(next)}`);
  }
  function loadMore() {
    if (!cursor || loading) return;
    const request = generation.current;
    setLoading(true);
    void store.catalogue.libraryFacets(libraryId, facet.id, query, cursor, undefined, tab).then(page => {
      if (request !== generation.current) return;
      setValues(previous => [...new Map([...previous, ...page.items].map(value => [value.id, value])).values()]); setCursor(page.nextCursor);
      labels.current(Object.fromEntries(page.items.map(v => [v.id, v.label])));
    }).catch(() => { if (request === generation.current) setFailed(true); }).finally(() => { if (request === generation.current) setLoading(false); });
  }
  return <>
    <PanelHeader title={facet.label} onDone={onClose} back={{ label: msg('library.filters'), onPress: onBack }} />
    <TextField accessibilityLabel={msg('library.facetSearch', { facet: facet.label })} placeholder={msg('library.facetSearch', { facet: facet.label })} placeholderTextColor={look.ui.inkSecondary} value={query} onChangeText={setQuery}
      style={[look.text({}), look.box(facetField), { flexShrink: 0 }, Platform.OS === 'web' && { fontSize: 16 }]} />
    {loading && !values.length ? <ContentLoader inline={false} /> : failed ? <View style={{ flexDirection: 'row' }}><Button label={msg('ui.tryAgain')} onPress={() => retry(v => v + 1)} /></View> : <>
      {!values.length && <Text style={look.text({ color: '$ui.inkSecondary' })}>{msg('library.facetNone')}</Text>}
      {NativeList ? <LibraryChoices onClose={onClose} onBack={onBack} selected={selected[0]} items={[
        ...values.map(value => ({ id: value.id, kind: 'choice' as const, title: value.label,
          checked: selected.includes(value.id), trailing: value.count === undefined ? undefined : number(value.count), choose: () => choose(value.id) })),
        ...(cursor && !loading ? [{ id: 'load-more', title: msg('library.facetMore'), choose: loadMore }] : []),
      ]} /> : <PanelList contentStyle={{ gap: 2 }}>
        {values.map(value => <ValueRow key={value.id} label={value.label} count={value.count} multi={!!facet.multi} selected={selected.includes(value.id)} onPress={() => choose(value.id)} />)}
        {loading && <ContentLoader inline />}
        {cursor && !loading && <Button label={msg('library.facetMore')} quiet onPress={loadMore} />}
      </PanelList>}
    </>}
  </>;
}

/** One letter tile inside the Jump panel. */
function JumpTile({ bucket, selected, preferred, onPress }: {
  bucket: LibraryJumpBucket; selected: boolean; preferred: boolean; onPress(): void;
}) {
  const look = useLook();
  const [focused, focus] = useState(false);
  const claim = useFocusClaim(preferred);
  return <FocusPressable testID={`library-jump-${bucket.key}`} accessibilityRole="radio"
    accessibilityLabel={`${bucket.label}, ${number(bucket.count)}`}
    accessibilityState={{ selected, checked: selected }}
    {...(Platform.OS === 'web' ? { 'aria-checked': selected } : {})}
    hasTVPreferredFocus={claim} onFocus={() => focus(true)} onBlur={() => focus(false)} onPress={onPress}
    style={[look.box({
      height: Platform.isTV ? '56px' : '42px',
      padding: '0px 4px',
      'border-radius': '$ui.radiusControl',
      'background-color': selected ? '$ui.accent' : focused ? '$ui.controlHover' : '$ui.control',
      border: `1px solid ${focused && selected ? '$ui.ink' : focused ? '$ui.accent' : selected ? '$ui.accent' : '$ui.glassEdge'}`,
      'align-items': 'center',
      'justify-content': 'center',
    }), { flex: 1, minWidth: 0 }]}>
    <Text accessible={false} numberOfLines={1}
      style={[look.text({ color: selected ? '$ui.onAccent' : '$ui.ink', 'font-size': Platform.isTV ? '20px' : '$ui.controlFontSize', 'font-weight': '700' }), CENTRED]}>
      {bucket.label}
    </Text>
  </FocusPressable>;
}

const JUMP_PANEL_WIDTH = 416;

/** First-character jump index in server title-sort order. Picking a letter jumps straight to its offset. */
export function JumpPanel({ anchor, onClose, onJump }: { anchor?: Anchor; onClose(): void; onJump(startOffset: number): void }) {
  const host = useHost();
  const NativeList = useNativeMixedList();
  const look = useLook();
  const px = look.px;
  const placement = usePlacement(anchor);
  const page = host.env.library;
  const buckets = page?.jumpBuckets;
  if (!buckets?.length) return null;
  const active = activeJumpBucket(buckets, page?.jumpStart);
  const preferredKey = active?.key ?? buckets[0]?.key;
  const vw = host.viewport.width;
  const tvCentre = placement === 'centre' && Platform.isTV;
  const outerWidth = placement === 'sheet'
    ? vw
    : tvCentre
      ? Math.min(px(560), vw - px(64))
      : Math.min(px(JUMP_PANEL_WIDTH), vw - px(32));
  // Columns are counted in canvas units (the panel's 16px padding and 1px borders, scaled by
  // `px` on a TV), so a TV gets the same tile count whichever canvas it draws on.
  const columns = jumpGridColumns((tvCentre ? 560 : outerWidth) - (px(32) + 2), Platform.isTV);
  const rows = jumpGridRows(buckets, columns);
  const choose = (bucket: LibraryJumpBucket) => {
    onJump(jumpTo(host, bucket));
    onClose();
  };
  return <Panel label={msg('library.jumpTitle')} anchor={anchor} onClose={onClose} width={JUMP_PANEL_WIDTH}>
    <PanelHeader title={msg('library.jumpTitle')} onDone={onClose} />
    {NativeList ? <LibraryChoices onClose={onClose} selected={preferredKey} columns={columns}
      items={buckets.map(bucket => ({ id: bucket.key, title: bucket.label, detail: number(bucket.count),
        testID: `library-jump-${bucket.key}`, kind: 'choice', choose: () => choose(bucket) }))} /> :
    <PanelList contentStyle={{ gap: px(JUMP_TILE_GAP), paddingVertical: px(2) }}>
      {rows.map((row, rowIndex) => <View key={rowIndex} style={{ flexDirection: 'row', gap: px(JUMP_TILE_GAP), width: '100%' }}>
        {row.map(bucket => <JumpTile key={bucket.key} bucket={bucket}
          selected={active ? active.key === bucket.key : bucket.startOffset === 0}
          preferred={bucket.key === preferredKey}
          onPress={() => choose(bucket)} />)}
        {Array.from({ length: columns - row.length }, (_, index) => <View key={`spacer-${index}`} pointerEvents="none" style={{ flex: 1 }} />)}
      </View>)}
    </PanelList>}
    {!!page?.jumpStart && <View style={{ flexDirection: 'row', justifyContent: 'flex-start' }}>
      <Button testID="library-jump-top" label={msg('library.jumpTop')} quiet onPress={() => {
        host.dispatch('libraryFilter', 'start|');
        onJump(0);
        onClose();
      }} />
    </View>}
  </Panel>;
}

/** The sorts the server offers, and the direction when the sort in force has two. */
export function SortPanel({ model, anchor, onClose, onJump }: {
  model: Pick<LibraryModel, 'sorts' | 'sort' | 'direction'>; anchor?: Anchor; onClose(): void; onJump?(): void;
}) {
  const host = useHost();
  const NativeList = useNativeMixedList();
  const current = model.sorts.find(sort => sort.id === model.sort);
  return <Panel label={msg('library.sort')} anchor={anchor} onClose={onClose} width={320}>
    <PanelHeader title={msg('library.sort')} onDone={onClose} />
    {NativeList ? <LibraryChoices onClose={onClose} selected={model.sort} items={[
      { id: 'sort-heading', title: msg('library.sortBy'), kind: 'heading' },
      ...model.sorts.map(sort => ({ id: sort.id, title: sort.label, kind: 'choice' as const, choose: () => host.dispatch('librarySort', sort.id) })),
      ...(current?.directions.length === 2 ? [
        { id: 'order-heading', title: msg('library.order'), kind: 'heading' as const },
        { id: 'asc', title: msg('library.ascending'), kind: 'choice' as const, checked: model.direction === 'asc', choose: () => host.dispatch('librarySortFlip', 'asc') },
        { id: 'desc', title: msg('library.descending'), kind: 'choice' as const, checked: model.direction === 'desc', choose: () => host.dispatch('librarySortFlip', 'desc') },
      ] : []),
      ...(onJump ? [{ id: 'jump', title: msg('library.jumpLabel'), testID: 'library-jump-from-sort', choose: onJump }] : []),
    ]} /> :     <PanelList contentStyle={{ gap: 18 }}>
      <Section title={msg('library.sortBy')}>
        {model.sorts.map(sort => <Button key={sort.id} wrapLabel role="radio" label={sort.label} selected={model.sort === sort.id} onPress={() => host.dispatch('librarySort', sort.id)} />)}
      </Section>
      {current?.directions.length === 2 && <Section title={msg('library.order')}>
        <Button wrapLabel role="radio" label={msg('library.ascending')} selected={model.direction === 'asc'} onPress={() => host.dispatch('librarySortFlip', 'asc')} />
        <Button wrapLabel role="radio" label={msg('library.descending')} selected={model.direction === 'desc'} onPress={() => host.dispatch('librarySortFlip', 'desc')} />
      </Section>}
      {onJump && <Button testID="library-jump-from-sort" wrapLabel label={msg('library.jumpLabel')} onPress={onJump} />}
    </PanelList>}
  </Panel>;
}
