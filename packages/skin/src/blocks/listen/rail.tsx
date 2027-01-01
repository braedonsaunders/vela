import { useSheetLength } from '../../sheet-styles';
// Your Library (the `rail` block): the music app's sidebar. Home, Search and Rewind; Your Library's
// heading with its collapse control, new playlist and the library tools; filters; and the
// playlists, liked albums and artists (music) or the books and shows under way (spoken word).
// Collapsed it is an icon rail. Embedded (Your Library on a phone or a TV) it is a plain list.
import { joinMeta } from '../../meta-line';
import { createContext, useContext, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { durationLabel, msg, number, type Card, type PlaylistModel } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { FocusPressable as Pressable } from '../../focus';
import { focusTarget } from '../../escape';
import { systemTvFocus } from '../../tv-focus';
import { NO_RING, Glyph, useInteraction } from '../../widgets/common/controls';
import { anchorOf, ToolbarChoices, type Anchor } from '../../widgets/common/choice-panel';
import { Button } from '../../widgets/library/toolbar-controls';
import { alpha, Cover, useMediaLook } from '../../widgets/media/parts';
import { placeOf, useMusic } from './app';
import { listenedFraction, listeningWords } from './listening';
import { useLibraryItems, useLibraryRows, useLiked, usePlaylists } from './data';
import { musicTV } from './layout';
import { claimsFirstFocus, samePlace, type MusicPlace } from './place';
import { Chip, FocusGroup, hasRememberedSpot, IconButton, LikedCover, playlistCard, Surface, transition } from './parts';

type Filter = 'all' | 'playlists' | 'albums' | 'artists';

/** "Your Library" is a heading, not a button: collapsing the sidebar is its own control beside it
 * (and, collapsed to a rail, the library icon opens it again). Embedded (phone, TV) it never collapses. */
function LibraryHeading({ rail, embedded, onToggle }: { rail: boolean; embedded: boolean; onToggle(): void }) {
  const m = useMediaLook();
  if (rail) return <IconButton symbol="library" label={msg('music.expandLibrary')} onPress={onToggle} size={40} iconSize={24} testID="music-library-expand" />;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(4), flexShrink: 1, minWidth: 0 }}>
      {embedded ? null : <IconButton symbol="sidebar" label={msg('music.collapseLibrary')} onPress={onToggle} size={34} iconSize={20} testID="music-library-collapse" />}
      <View accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(12), paddingLeft: m.look.sheetPx(embedded ? 0 : 2), flexShrink: 1, minWidth: 0 }}>
        {embedded ? <Glyph symbol="library" size={24} color={m.ui.inkSecondary} /> : null}
        <Text numberOfLines={1} style={[m.text({ 'font-size': '16px', 'font-weight': '750', color: '$ui.inkSecondary' }), { flexShrink: 1 }]}>{msg('music.yourLibrary')}</Text>
      </View>
    </View>
  );
}

export function Sidebar(props: { rail: boolean; onToggle(): void; embedded?: boolean }) {
  const app = useMusic();
  return app.listening === 'music' ? <MusicSidebar {...props} /> : <SpokenSidebar {...props} />;
}

function MusicSidebar({ rail, onToggle, embedded = false }: { rail: boolean; onToggle(): void; embedded?: boolean }) {
  const app = useMusic();
  const store = useVela();
  const m = useMediaLook();
  const { playlists } = usePlaylists();
  const liked = useLiked();
  useVelaState(state => state.home.load);
  const recapAvailable = store.music.recapAvailable;
  const { favoritesAllowed, playlistsAvailable } = useVelaState(state => state.ownerFeatures);
  const canShowLiked = favoritesAllowed && (store.music.likedAvailable || playlistsAvailable !== false);
  const importAvailable = store.music.playlistImportAvailable;
  const duplicatesAvailable = store.music.duplicatesAvailable;
  const toolsAvailable = importAvailable || duplicatesAvailable;
  const [selectedFilter, setFilter] = useState<Filter>('all');
  const filters = (['playlists', 'albums', 'artists'] as const).filter(item => item === 'playlists' ? playlistsAvailable !== false : canShowLiked);
  const filter = selectedFilter !== 'all' && filters.includes(selectedFilter) ? selectedFilter : 'all';
  const tools = [
    ...(importAvailable ? [{ id: 'import', label: msg('music.import'), testID: 'music-tools-import' }] : []),
    ...(duplicatesAvailable ? [{ id: 'duplicates', label: msg('music.duplicates.menu'), testID: 'music-tools-duplicates' }] : []),
  ];
  // Embedded in a page that scrolls (Your Library on a phone): a plain list.
  const List = (embedded ? View : ScrollView) as typeof ScrollView;
  const entries: { card: Card; subtitle: string }[] = [
    ...(filter === 'all' || filter === 'playlists' ? playlists.map(p => ({ card: playlistCard(p), subtitle: `${msg('music.playlist')} · ${countLabel(p)}` })) : []),
    ...(filter === 'all' || filter === 'albums' ? liked.albums.map(a => ({ card: a, subtitle: `${msg('media.ui.album')} · ${a.media?.byline ?? ''}` })) : []),
    ...(filter === 'all' || filter === 'artists' ? liked.artists.map(a => ({ card: a, subtitle: msg('media.ui.artist') })) : []),
  ];
  return (
    <View style={{ flex: 1 }} testID="music-library" accessibilityLabel={msg('music.yourLibrary')} {...({ role: 'navigation' } as object)}>
      {embedded ? null : <>
        <View style={{ padding: m.look.sheetPx(rail ? 12 : 10), gap: m.look.sheetPx(2) }}>
          <NavItem symbol="home" label={msg('music.home')} place={{ kind: 'home' }} rail={rail} />
          <NavItem symbol="search" label={msg('music.search')} place={{ kind: 'search' }} rail={rail} />
          {recapAvailable ? <NavItem symbol="sparkles" label={msg('music.rewind')} place={{ kind: 'rewind' }} rail={rail} testID="music-nav-rewind" /> : null}
        </View>
        <View style={[{ marginHorizontal: m.look.sheetPx(12), height: m.look.sheetPx(1) }, m.box({ 'background-color': '$ui.glassEdge' })]} />
      </>}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: rail ? 'center' : 'space-between', paddingHorizontal: m.look.sheetPx(rail ? 0 : 16), paddingTop: m.look.sheetPx(14), paddingBottom: m.look.sheetPx(8) }}>
        <LibraryHeading rail={rail} embedded={embedded} onToggle={onToggle} />
        {!rail && <View style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(4) }}>
          {!!filters.length && <ListeningChoices title={msg('library.filters')} icon="filter" testID="music-library-filters"
            items={[{ id: 'all', label: msg('library.filter.all') }, ...filters.map(id => ({ id, label: msg(`music.${id}`) }))]}
            selected={filter} onChoose={id => setFilter(id as Filter)} />}
          {playlistsAvailable !== false && <IconButton symbol="playlist-add" label={msg('music.newPlaylist')} size={34} iconSize={19} onPress={() => app.drawer({ mode: 'create' })} testID="music-new-playlist" />}
          {toolsAvailable && <ListeningChoices title={msg('music.libraryTools')} icon="sliders" testID="music-library-tools"
            items={tools} selected={app.place.kind} onChoose={id => { if (id === 'import' || id === 'duplicates') app.go({ kind: id }); }} />}
        </View>}
      </View>
      <List style={embedded ? undefined : { flex: 1 }} {...(embedded ? {} : { contentContainerStyle: { paddingHorizontal: 8, paddingBottom: 12 } })}>
        <View style={embedded ? { paddingHorizontal: m.look.sheetPx(8) } : undefined}>
        {canShowLiked && (filter === 'all' || filter === 'playlists')
          ? <LibraryRow rail={rail} place={{ kind: 'liked' }} title={msg('music.liked')} subtitle={`${msg('music.playlist')} · ${msg(`media.count.tracks.${liked.trackTotal === 1 ? 'one' : 'other'}`, { count: number(liked.trackTotal) })}`} cover={<LikedCover size={m.look.sheetPx(48)} />} pinned />
          : null}
        {entries.map(({ card, subtitle }) => (
          <LibraryRow key={card.id} rail={rail} place={placeOf(card)} card={card} title={card.name} subtitle={subtitle}
            cover={card.kind === 'playlist' ? <PlaylistThumb playlist={playlists.find(p => p.id === card.id)} /> : <Cover uri={card.poster} fit={card.posterFit} shape={card.media?.role === 'artist' ? 'round' : 'square'} size={m.look.sheetPx(48)} title={card.name} accent={card.accent} lift={0.2} />} />
        ))}
        </View>
      </List>
    </View>
  );
}

function ListeningChoices({ title, icon, items, testID, selected, onChoose }: {
  title: string; icon: string; items: readonly { id: string; label: string; testID?: string }[];
  testID: string; selected: string; onChoose(id: string): void;
}) {
  const button = useRef<ComponentRef<typeof Button>>(null);
  const [open, setOpen] = useState<{ anchor?: Anchor }>();
  const active = !!selected && selected !== 'all' && items.some(item => item.id === selected);
  return <>
    <Button ref={button} testID={testID} label={title} icon={icon} iconOnly selected={active} expanded={!!open}
      onPress={() => anchorOf(button.current, anchor => setOpen({ anchor }))} />
    {open && <ToolbarChoices title={title} items={items} anchor={open.anchor} selected={selected}
      onChoose={id => { setOpen(undefined); onChoose(id); }} onClose={() => setOpen(undefined)} />}
  </>;
}

/** Your Library for spoken word: the library's books or shows, the viewer's under way first, with
 * In progress, Saved (Following) and Finished as filters. No playlists and no Liked Songs. */
function SpokenSidebar({ rail, onToggle, embedded = false }: { rail: boolean; onToggle(): void; embedded?: boolean }) {
  const app = useMusic();
  const store = useVela();
  const m = useMediaLook();
  const words = listeningWords(app.listening);
  const { items } = useLibraryItems(app.libraryId);
  const { rows } = useLibraryRows(app.libraryId);
  useVelaState(state => state.home.load);
  const recapAvailable = store.music.recapAvailable;
  const [filter, setFilter] = useState('');
  // What is under way: the library's Continue listening, each part or episode as its book or show.
  const resume = rows.find(row => row.purpose === 'continue')?.items ?? [];
  const progress = new Map<string, Card>();
  for (const card of resume) { const place = placeOf(card); const id = place.kind === 'title' ? place.id : card.id; if (!progress.has(id)) progress.set(id, card); }
  const List = (embedded ? View : ScrollView) as typeof ScrollView;
  const ordered = [...items.filter(card => progress.has(card.id)), ...items.filter(card => !progress.has(card.id))];
  const favoritesAllowed = useVelaState(state => state.ownerFeatures.favoritesAllowed);
  const shown = ordered.filter(card => filter === 'progress' ? progress.has(card.id) : filter === 'saved' && favoritesAllowed ? app.liked(card.id) : filter === 'finished' ? card.played : true);
  const subtitle = (card: Card) => {
    const under = progress.get(card.id);
    const left = under && under.durationSeconds ? msg('media.ui.left', { time: durationLabel(Math.max(0, under.durationSeconds - under.progressSeconds)) }) : '';
    return joinMeta([card.media?.byline ?? '', left || (card.played ? msg('media.ui.finished') : '')]);
  };
  return (
    <View style={{ flex: 1 }} testID="music-library" accessibilityLabel={msg('music.yourLibrary')} {...({ role: 'navigation' } as object)}>
      {embedded ? null : <>
        <View style={{ padding: m.look.sheetPx(rail ? 12 : 10), gap: m.look.sheetPx(2) }}>
          <NavItem symbol="home" label={msg('music.home')} place={{ kind: 'home' }} rail={rail} />
          <NavItem symbol="search" label={msg('music.search')} place={{ kind: 'search' }} rail={rail} />
          {recapAvailable ? <NavItem symbol="sparkles" label={msg('music.rewind')} place={{ kind: 'rewind' }} rail={rail} testID="music-nav-rewind" /> : null}
        </View>
        <View style={[{ marginHorizontal: m.look.sheetPx(12), height: m.look.sheetPx(1) }, m.box({ 'background-color': '$ui.glassEdge' })]} />
      </>}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: rail ? 'center' : 'flex-start', paddingHorizontal: m.look.sheetPx(rail ? 0 : 16), paddingTop: m.look.sheetPx(14), paddingBottom: m.look.sheetPx(8) }}>
        <LibraryHeading rail={rail} embedded={embedded} onToggle={onToggle} />
        {!rail && <ListeningChoices title={msg('library.filters')} icon="filter" testID="music-library-filters"
          items={[{ id: '', label: msg('library.filter.all') },
            ...words.filters.filter(f => f.role !== 'saved' || favoritesAllowed).map(f => ({ id: f.role, label: msg(f.label) }))]}
          selected={filter} onChoose={setFilter} />}
      </View>
      <List style={embedded ? undefined : { flex: 1 }} {...(embedded ? {} : { contentContainerStyle: { paddingHorizontal: 8, paddingBottom: 12 } })}>
        <View style={embedded ? { paddingHorizontal: m.look.sheetPx(8) } : undefined}>
          {shown.map(card => {
            const under = progress.get(card.id);
            return (
              <LibraryRow key={card.id} rail={rail} place={placeOf(card)} card={card} title={card.name} subtitle={subtitle(card)}
                cover={<View><Cover uri={card.poster} fit={card.posterFit} shape="square" size={m.look.sheetPx(48)} title={card.name} accent={card.accent} lift={0.2} />
                  {under ? <View style={{ position: 'absolute', left: m.look.sheetPx(3), right: m.look.sheetPx(3), bottom: m.look.sheetPx(3), height: m.look.sheetPx(3), borderRadius: m.look.sheetPx(2), backgroundColor: alpha('#000000', 0.45), overflow: 'hidden' }}>
                    <View style={{ width: `${Math.round(listenedFraction(under) * 100)}%`, height: m.look.sheetPx(3), backgroundColor: m.ui.accent }} /></View> : null}</View>} />
            );
          })}
          {!shown.length && !rail ? <Text style={[m.text({ 'font-size': '13px', color: '$ui.inkQuiet' }), { padding: m.look.sheetPx(12) }]}>{msg('listening.nothingHere')}</Text> : null}
        </View>
      </List>
    </View>
  );
}

function countLabel(p: PlaylistModel): string {
  return msg(`media.count.tracks.${p.itemCount === 1 ? 'one' : 'other'}`, { count: number(p.itemCount) });
}

function PlaylistThumb({ playlist }: { playlist?: PlaylistModel }) {
  const m = useMediaLook();
  if (playlist?.poster) return <Cover uri={playlist.poster} fit={playlist.posterFit} shape="square" size={m.look.sheetPx(48)} title={playlist.name} lift={0.2} />;
  return <View style={{ width: m.look.sheetPx(48), height: m.look.sheetPx(48), borderRadius: m.look.sheetPx(4), backgroundColor: m.ui.control, alignItems: 'center', justifyContent: 'center' }}><Glyph symbol="list" size={20} color={m.ui.inkQuiet} /></View>;
}


/** The element a document names as its first focus (its focus.initial), when the rail is drawn by one. */
export const RailFirstFocus = createContext('');


export function NavItem({ symbol, label, place, rail, testID }: { symbol: string; label: string; place: MusicPlace; rail: boolean; testID?: string }) {
  const app = useMusic();
  const m = useMediaLook();
  const tv = musicTV();
  const { state, handlers } = useInteraction();
  const on = samePlace(app.place, place);
  const lit = state.hover || state.focus;
  // On Apple TV (only: Android TV's first focus is the app's navigation; web and phones are
  // untouched), where the page opened claims no first focus of its own (Play, Search's field) and has no
  // spot to come back to, the rail's items are named focus targets (decided once, as the rail
  // first draws), so the shell's focus.initial can name Home; elsewhere nothing is named and the
  // page's own focus stands. The item named first is also the preferred focus from the rail's
  // first frame, so tvOS never picks an element of the page first (and scrolls to it) before
  // focus.initial lands, as the hand-written shell's rail had it; only until it has had focus.
  const firstFocus = useContext(RailFirstFocus);
  const [named] = useState(() => systemTvFocus() && !claimsFirstFocus(app.place) && !hasRememberedSpot(app.place));
  const navId = named ? `music-nav-${place.kind}` : undefined;
  const [preferred, setPreferred] = useState(() => !!navId && navId === firstFocus);
  const focus = handlers.onFocus;
  return (
    <Pressable {...handlers} {...(navId ? { ref: focusTarget(navId) as never, nativeID: navId } : {})} {...(preferred ? { hasTVPreferredFocus: true } : {})}
      onFocus={() => { focus(); if (preferred) setPreferred(false); }} onPress={() => app.go(place)} testID={testID} accessibilityRole="link" accessibilityState={{ selected: on }} accessibilityLabel={label}
      style={[NO_RING, { flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(16), height: m.look.sheetPx(tv ? 60 : 44), width: tv ? 60 : undefined, paddingHorizontal: m.look.sheetPx(rail ? 0 : 12), justifyContent: rail ? 'center' : 'flex-start', borderRadius: m.look.sheetPx(tv ? 30 : 10),
        backgroundColor: tv && state.focus ? m.ui.ink : lit ? m.ui.control : on && tv ? m.ui.control : 'transparent', transform: [{ scale: tv && state.focus ? 1.08 : 1 }] }, transition('background-color, transform', 120)]}>
      <Glyph symbol={symbol} size={tv ? 28 : 24} color={tv && state.focus ? m.ui.inkInverse : on || lit ? m.ui.ink : m.ui.inkSecondary} />
      {!rail ? <Text style={m.text({ 'font-size': '16px', 'font-weight': '700', color: on || lit ? '$ui.ink' : '$ui.inkSecondary' })}>{label}</Text> : null}
    </Pressable>
  );
}

function LibraryRow({ place, card, title, subtitle, cover, rail, pinned = false }: { place: MusicPlace; card?: Card; title: string; subtitle: string; cover: ReactNode; rail: boolean; pinned?: boolean }) {
  const app = useMusic();
  const m = useMediaLook();
  const on = samePlace(app.place, place);
  const tv = musicTV();
  return (
    <Surface onPress={() => app.go(place)} onMenu={card ? (anchor, mode, opener) => app.menu({ card, anchor, mode, opener }) : undefined}
      focusId={card?.id ?? place.kind} selected={on} label={`${title}, ${subtitle}`} testID={`music-library-${card?.id ?? place.kind}`}
      style={(lit, focus) => [{ borderRadius: m.look.sheetPx(8), backgroundColor: on ? alpha(m.ui.ink, 0.1) : lit ? m.ui.control : 'transparent' },
        tv ? { borderWidth: m.look.sheetPx(2), borderColor: focus ? m.ui.ink : 'transparent' } : {}, transition('background-color', 120)]}
      contentStyle={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: tv ? 10 : 6, justifyContent: rail ? 'center' : 'flex-start' }}>
      {() => (
        <>
          <View pointerEvents="none">{cover}</View>
          {!rail ? (
            <View pointerEvents="none" style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={m.text({ 'font-size': tv ? '20px' : '15px', 'font-weight': '600', color: on ? m.ui.accent : '$ui.ink' })}>{title}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(6) }}>
                {pinned ? <Glyph symbol="star-fill" size={12} color={m.ui.accent} /> : null}
                <Text numberOfLines={1} style={m.text({ 'font-size': tv ? '16px' : '13px', color: '$ui.inkQuiet' })}>{subtitle}</Text>
              </View>
            </View>
          ) : null}
        </>
      )}
    </Surface>
  );
}

/** A TV's icon rail: Home, Search, Your Library, Rewind and, for music, Liked Songs. */
export function RailIcons() {
  const sheetPx = useSheetLength();
  const app = useMusic();
  const store = useVela();
  useVelaState(state => state.home.load);
  const recapAvailable = store.music.recapAvailable;
  const music = app.listening === 'music';
  const { favoritesAllowed, playlistsAvailable } = useVelaState(state => state.ownerFeatures);
  return (
    <FocusGroup style={{ width: sheetPx(96), paddingTop: sheetPx(24), alignItems: 'center', gap: sheetPx(10) }}>
      <NavItem symbol="home" label={msg('music.home')} place={{ kind: 'home' }} rail />
      <NavItem symbol="search" label={msg('music.search')} place={{ kind: 'search' }} rail />
      <NavItem symbol="library" label={msg('music.yourLibrary')} place={{ kind: 'library' }} rail />
      {recapAvailable ? <NavItem symbol="sparkles" label={msg('music.rewind')} place={{ kind: 'rewind' }} rail /> : null}
      {music && favoritesAllowed && (store.music.likedAvailable || playlistsAvailable !== false) ? <NavItem symbol="heart-fill" label={msg('music.liked')} place={{ kind: 'liked' }} rail /> : null}
    </FocusGroup>
  );
}

/** Phones and upright tablets: Home, Search and Your Library (plus Rewind when available) as chips. */
export function RailChips() {
  const sheetPx = useSheetLength();
  const app = useMusic();
  const store = useVela();
  useVelaState(state => state.home.load);
  const recapAvailable = store.music.recapAvailable;
  const tabs: { label: string; place: MusicPlace }[] = [
    { label: msg('music.home'), place: { kind: 'home' } },
    { label: msg('music.search'), place: { kind: 'search' } },
    { label: msg('music.yourLibrary'), place: { kind: 'library' } },
    ...(recapAvailable ? [{ label: msg('music.rewind'), place: { kind: 'rewind' as const } }] : []),
  ];
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ flexDirection: 'row', gap: sheetPx(8), paddingHorizontal: sheetPx(16), paddingBottom: sheetPx(8) }} accessibilityRole="tablist">
      {tabs.map(tab => <Chip key={tab.label} label={tab.label} on={samePlace(app.place, tab.place)} onPress={() => app.go(tab.place)} />)}
    </ScrollView>
  );
}
