// The audio app's Search: a field that takes focus when the page opens, results as the viewer
// types (the store's musicSearch, kept to this library), grouped by what the library holds
// (search-results.ts), and this library's recent searches while the field is empty. Wide, phone
// and TV draw the same page; on a TV the field opens Vela's keyboard (Android TV) or the system's.
import { controlHeight } from '../../control-height';
import { useAndroidMouse } from '../../android-pointer';
import { joinMeta } from '../../meta-line';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable as PlainPressable, Text, View, type TextStyle } from 'react-native';
import { msg, number, plural, releaseLabel, searchList, type Card } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { FocusPressable as Pressable } from '../../focus';
import { NO_RING, Glyph, useInteraction } from '../../widgets/common/controls';
import { useSearchPaint } from '../../widgets/search/paint';
import { searchView } from '../../widgets/search/view';
import { TextField } from '../../widgets/common/text-field';
import { TvKeyboard } from '../../widgets/common/tv-keyboard';
import { guidedTvFocus, useOwnTvKeyboard } from '../../tv-focus';
import { alpha, Cover, useMediaLook } from '../../widgets/media/parts';
import { MusicContext, placeOf, useMusic, type MusicApp } from './app';
import { useChildren, usePlaylists } from './data';
import { listeningWords, roleLabel } from './listening';
import { musicTV } from './layout';
import { pad } from './pages';
import { playlistCard } from './parts';
import { FocusGroup, FocusScope, MusicTile, PlayFab, Shelf, Surface, transition } from './parts';
import { ItemList } from './spoken';
import { TrackList } from './track-table';
import { albumsTab, booksBy, listeningResults, seeAllAlbums, type ListeningResults, type ResultGroup, type ResultPerson } from './search-results';

const web = Platform.OS === 'web';
/** Songs shown beside the top result before "Show all". */
const SONGS_SHOWN = 4;
/** The library the last search was kept to: another library's search opens empty. */
let searchedLibrary = '';

export function ListeningSearch() {
  const m = useMediaLook();
  return (
    <View style={{ paddingHorizontal: pad(m), paddingTop: m.look.sheetPx(m.small ? 12 : 24), paddingBottom: m.look.sheetPx(24) }} testID="music-search">
      <SearchField />
      <View style={{ marginTop: m.look.sheetPx(m.small ? 18 : 26) }}>
        <SearchResults />
        <RecentSearches />
      </View>
    </View>
  );
}

/** The search kept to this library: the query as typed (the store's, so the field, the recent
 * searches and the results agree wherever a page draws them), and how to change it. */
export function useListenSearch(): { text: string; query: string; change(next: string): void } {
  const app = useMusic();
  const store = useVela();
  const typed = useVelaState(state => state.musicSearch.query);
  const text = searchedLibrary === app.libraryId ? typed : '';
  useEffect(() => {
    if (searchedLibrary !== app.libraryId) { searchedLibrary = app.libraryId; store.musicSearch.clear(); }
    store.musicSearch.scopeTo(app.libraryId);
  }, [store, app.libraryId]);
  const change = useCallback((next: string) => store.musicSearch.setQuery(next), [store]);
  return { text, query: text.trim(), change };
}

/** The search field (the `searchField` block). */
export function SearchField() {
  const app = useMusic();
  const { text, change } = useListenSearch();
  const store = useVela();
  return <SearchBox value={text} onChange={change} placeholder={msg(listeningWords(app.listening).searchPlaceholder)}
    onSubmit={() => { store.musicSearch.submit(text); app.noteSearch(text); }} />;
}

/** This library's recent searches, or the intro, while the field is empty (the `recentSearches` block). */
export function RecentSearches() {
  const app = useMusic();
  const { query, change } = useListenSearch();
  const libraryName = useVelaState(state => state.libraries.value?.find(library => library.id === app.libraryId)?.name ?? '');
  if (query) return null;
  return <Recent onPick={change} intro={msg(listeningWords(app.listening).searchIntro, { library: libraryName || msg('music.yourLibrary') })} />;
}

/** The results for what is typed, nothing while the field is empty (the `searchResults` block). */
export function SearchResults() {
  const { query } = useListenSearch();
  return query ? <Results query={query} /> : null;
}

// ——— The field ———————————————————————————————————————————————————————————————————————

function SearchBox({ value, onChange, placeholder, onSubmit }: { value: string; onChange(text: string): void; placeholder: string; onSubmit(): void }) {
  const m = useMediaLook();
  const tv = musicTV();
  const input = useRef<ComponentRef<typeof TextField>>(null);
  const frame = useRef<ComponentRef<typeof PlainPressable>>(null);
  const [focused, setFocused] = useState(false);
  const [typing, setTyping] = useState(false);
  const { state: clear, handlers: clearHandlers } = useInteraction();
  const height = m.look.sheetPx(tv ? 68 : m.small ? 46 : 52);
  const lit = focused;
  // The page opens with the field focused: typing starts at once (a TV focuses the field's entry,
  // and selecting it opens the keyboard).
  useEffect(() => {
    if (Platform.isTV) return;
    const timer = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  const escape = web ? { onKeyPress: (event: { nativeEvent: { key: string }; preventDefault?(): void }) => {
    if (event.nativeEvent.key !== 'Escape' || value === '') return;
    event.preventDefault?.();
    onChange('');
  } } : {};
  const ownKeyboard = useOwnTvKeyboard();
  const typed = m.text({ 'font-size': tv ? '22px' : '16px', 'font-weight': '550', color: '$ui.ink' });
  const quiet = m.text({ 'font-size': tv ? '22px' : '16px', color: '$ui.inkQuiet' });
  const field = (
    <TextField keyboardManaged ref={input} destination={tv ? frame : undefined} value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={m.ui.inkQuiet}
      accessibilityLabel={placeholder} autoCorrect={false} autoCapitalize="none" returnKeyType="search" testID="music-search-input"
      focusable={!ownKeyboard} onSubmitEditing={onSubmit} {...escape}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={[value === '' && !guidedTvFocus() ? quiet : typed, { flex: 1, minWidth: 0, height: '100%', padding: 0, backgroundColor: 'transparent' },
        web ? ({ outlineStyle: 'none' } as unknown as TextStyle) : {}] as TextStyle[]} />
  );
  const box = [{ flexDirection: 'row' as const, alignItems: 'center' as const, gap: m.look.sheetPx(12), height, paddingLeft: m.look.sheetPx(tv ? 24 : 16), paddingRight: m.look.sheetPx(6), borderRadius: height / 2, maxWidth: m.look.sheetPx(720),
    backgroundColor: m.ui.control, borderWidth: tv ? 2 : 1, borderColor: lit ? m.ui.ink : m.ui.glassEdge }, transition('border-color', 120)];
  return (
    <View style={box}>
      {tv ? (
        // On a TV the field is one focus destination: the remote lands on it as the page opens, and
        // selecting it opens the keyboard. The clear button sits beside it, reachable on its own.
        <PlainPressable ref={frame} hasTVPreferredFocus accessibilityRole="search" accessibilityLabel={placeholder} testID="music-search-field"
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onPress={() => (ownKeyboard ? setTyping(true) : input.current?.focus())}
          style={{ flex: 1, minWidth: 0, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(14) }}>
          <Glyph symbol="search" size={26} color={lit ? m.ui.ink : m.ui.inkSecondary} />
          {field}
        </PlainPressable>
      ) : <>
        <Glyph symbol="search" size={22} color={lit ? m.ui.ink : m.ui.inkSecondary} />
        {field}
      </>}
      {value !== '' ? (
        <Pressable {...clearHandlers} onPress={() => { onChange(''); if (tv) requestAnimationFrame(() => (frame.current as unknown as { requestTVFocus?(): void } | null)?.requestTVFocus?.()); else input.current?.focus(); }}
          accessibilityRole="button" accessibilityLabel={msg('ui.clearSearch')} testID="music-search-clear"
          style={[NO_RING, { width: height - 12, height: height - 12, borderRadius: (height - 12) / 2, alignItems: 'center', justifyContent: 'center',
            backgroundColor: tv && clear.focus ? m.ui.ink : clear.hover || clear.focus ? m.ui.controlHover : 'transparent' }]}>
          <Glyph symbol="close" size={tv ? 22 : 18} color={tv && clear.focus ? m.ui.inkInverse : m.ui.inkSecondary} />
        </Pressable>
      ) : null}
      {typing ? (
        <TvKeyboard kind="search" label={placeholder} value={value} onChangeText={onChange} placeholder={placeholder} doneLabel={msg('music.search')}
          onDone={() => { setTyping(false); onSubmit(); }} onClose={() => setTyping(false)} testID="music-search-keyboard"
          returnFocus={frame as never} />
      ) : null}
    </View>
  );
}

// ——— Recent searches (the field empty) ——————————————————————————————————————————————

function Recent({ onPick, intro }: { onPick(text: string): void; intro: string }) {
  const app = useMusic();
  const m = useMediaLook();
  const tv = musicTV();
  if (!app.searches.length) {
    return (
      <View style={{ alignItems: 'flex-start', gap: m.look.sheetPx(10), paddingTop: m.look.sheetPx(8) }} testID="music-search-intro">
        <Text style={m.text({ 'font-size': tv ? '22px' : '15px', color: '$ui.inkSecondary' })}>{intro}</Text>
      </View>
    );
  }
  return (
    <View testID="music-search-recent" style={{ maxWidth: m.look.sheetPx(720) }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: m.look.sheetPx(8) }}>
        <Heading>{msg('listening.recentSearches')}</Heading>
        <TextButton label={msg('listening.clearRecent')} onPress={() => app.dropSearch()} testID="music-search-recent-clear" />
      </View>
      <FocusScope.Provider value="recent-searches"><FocusGroup>
        {app.searches.map(item => <RecentRow key={item} text={item} onPick={() => onPick(item)} onForget={() => app.dropSearch(item)} />)}
      </FocusGroup></FocusScope.Provider>
    </View>
  );
}

function RecentRow({ text, onPick, onForget }: { text: string; onPick(): void; onForget(): void }) {
  const m = useMediaLook();
  const tv = musicTV();
  const { state, handlers } = useInteraction();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(4) }}>
      <Surface onPress={onPick} focusId={`recent:${text}`} label={text} testID={`music-search-recent-${text}`}
        style={(lit, focus) => [{ flex: 1, borderRadius: m.look.sheetPx(8), backgroundColor: lit ? m.ui.control : 'transparent' }, tv ? { borderWidth: m.look.sheetPx(2), borderColor: focus ? m.ui.ink : 'transparent' } : {}, transition('background-color', 120)]}
        contentStyle={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 10, height: tv ? 60 : 46 }}>
        {() => <>
          <View pointerEvents="none"><Glyph symbol="clock" size={tv ? 22 : 18} color={m.ui.inkQuiet} /></View>
          <Text pointerEvents="none" numberOfLines={1} style={[m.text({ 'font-size': tv ? '20px' : '15px', color: '$ui.ink' }), { flex: 1 }]}>{text}</Text>
        </>}
      </Surface>
      <Pressable {...handlers} onPress={onForget} accessibilityRole="button" accessibilityLabel={msg('listening.forgetSearch', { query: text })}
        style={[NO_RING, { width: m.look.sheetPx(tv ? 52 : 36), height: m.look.sheetPx(tv ? 52 : 36), borderRadius: m.look.sheetPx(tv ? 26 : 18), alignItems: 'center', justifyContent: 'center',
          backgroundColor: tv && state.focus ? m.ui.ink : state.hover || state.focus ? m.ui.control : 'transparent' }]}>
        <Glyph symbol="close" size={tv ? 20 : 16} color={tv && state.focus ? m.ui.inkInverse : m.ui.inkQuiet} />
      </Pressable>
    </View>
  );
}

// ——— Results ————————————————————————————————————————————————————————————————————————

function Results({ query }: { query: string }) {
  const app = useMusic();
  const m = useMediaLook();
  const store = useVela();
  const search = useVelaState(state => state.musicSearch);
  const playlistsAvailable = useVelaState(state => state.ownerFeatures.playlistsAvailable);
  const list = searchList(search);
  const scoped = !!search.library && search.library === app.libraryId;
  const { playlists } = usePlaylists();
  const own = useMemo(() => (app.listening === 'music' ? playlists.map(playlistCard) : []), [app.listening, playlists]);
  const matches = search.query.trim() === query && list.state === 'ready';
  const items = useMemo(() => matches ? [
    ...(search.sources?.filter(source => source.placement === 'lead').flatMap(source => source.items) ?? []),
    ...list.items,
    ...(search.sources?.filter(source => source.placement !== 'lead').flatMap(source => source.items) ?? []),
  ].filter(item => playlistsAvailable !== false || item.kind !== 'playlist') : undefined, [matches, search.sources, list.items, playlistsAvailable]);
  const first = useMemo(() => items && listeningResults(items, query, app.listening, scoped, { playlists: own }),
    [items, query, app.listening, scoped, own]);
  // The top artist's own albums join Albums: a name search finds the artist, not each record.
  const artist = first?.top?.media?.role === 'artist' ? first.top : undefined;
  const albums = useChildren(artist?.id)?.value?.items;
  const results = useMemo(() => items && albums?.length
    ? listeningResults(items, query, app.listening, scoped, { playlists: own, artistAlbums: albums }) : first,
    [items, query, app.listening, scoped, own, albums, first]);
  const view = search.query.trim() === query ? searchView(search) : undefined;
  useSearchPaint(view, 'settled');
  useSearchPaint(results && !results.empty ? view : undefined, 'first-card');
  // Acting on a result remembers the search, as the viewer found what they looked for.
  const noting = useMemo<MusicApp>(() => ({
    ...app,
    go: place => { app.noteSearch(query); app.go(place); },
    play: (...args) => { app.noteSearch(query); app.play(...args); },
    playCard: (card, shuffle) => { app.noteSearch(query); app.playCard(card, shuffle); },
  }), [app, query]);
  if (search.query.trim() === query && list.state === 'failed') {
    return (
      <View style={{ gap: m.look.sheetPx(12), alignItems: 'flex-start' }} testID="music-search-failed">
        <Text style={m.text({ 'font-size': '16px', 'font-weight': '650', color: '$ui.ink' })}>{msg('listening.searchFailed')}</Text>
        <Chipish label={msg('ui.tryAgain')} onPress={() => store.musicSearch.setQuery(query, true)} />
      </View>
    );
  }
  if (!results || (results.empty && search.typeAhead && search.refreshing)) return (
    <View accessibilityLabel={msg('listening.searching')} testID="music-search-loading"
      style={{ flexDirection: 'row', gap: m.look.sheetPx(12), overflow: 'hidden' }}>
      {[0, 1, 2, 3].map(index => (
        <View key={index} style={{ width: m.look.sheetPx(m.small ? 92 : 150), aspectRatio: 1, borderRadius: m.look.sheetPx(10), backgroundColor: m.ui.control }} />
      ))}
    </View>
  );
  if (results.empty && list.state === 'ready') {
    return (
      <View style={{ gap: m.look.sheetPx(8) }} testID="music-search-empty">
        <Text accessibilityRole="header" style={m.text({ 'font-family': '$ui.fontDisplay', 'font-size': m.small ? '22px' : '26px', color: '$ui.ink' })}>{msg('listening.noResults', { query })}</Text>
        <Text style={m.text({ 'font-size': '15px', color: '$ui.inkSecondary' })}>{msg('listening.noResultsHint')}</Text>
      </View>
    );
  }
  return (
    <MusicContext.Provider value={noting}>
      <View testID="music-search-results">
        <ResultGroups results={results} query={query} />
      </View>
    </MusicContext.Provider>
  );
}

function ResultGroups({ results, query }: { results: ListeningResults; query: string }) {
  const app = useMusic();
  const m = useMediaLook();
  const tv = musicTV();
  const [person, setPerson] = useState<ResultPerson | null>(null);
  const [allSongs, setAllSongs] = useState(false);
  // Albums' "See all": the artist's whole discography, or every album the library matches.
  const albumView = useVelaState(state => !!albumsTab(state.libraries.value?.find(library => library.id === app.libraryId)?.tabs));
  const allAlbums = app.listening === 'music' ? seeAllAlbums(results, query, albumView) : undefined;
  useEffect(() => { setPerson(null); setAllSongs(false); }, [query]);
  const lead = results.groups.find(g => g.layout === 'rows');
  // Wide (and a TV): the top result beside the first songs (or episodes), as one band.
  const side = m.width >= m.look.sheetPx(tv ? 660 : 1100);
  const rest = results.groups.filter(g => g !== lead);
  const compactTop = !m.small && !lead;
  if (person) {
    const books = booksBy(results.groups.find(g => g.id === 'books')?.items ?? [], person);
    return (
      <View testID="music-search-person">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: m.look.sheetPx(12), flexWrap: 'wrap', marginBottom: m.look.sheetPx(8) }}>
          <Heading>{msg(person.role === 'author' ? 'listening.by' : 'media.ui.narratedBy', { name: person.name })}</Heading>
          <Chipish label={msg('listening.showAllPeople')} onPress={() => setPerson(null)} />
        </View>
        <TileGrid items={books} />
      </View>
    );
  }
  const leadRows = lead ? <GroupRows group={lead} all={allSongs || !results.top} onAll={() => setAllSongs(!allSongs)} /> : null;
  return (
    <View style={{ gap: m.look.sheetPx(8) }}>
      {results.top ? (
        <View style={side ? { flexDirection: 'row', gap: m.look.sheetPx(28), alignItems: 'flex-start', marginBottom: m.look.sheetPx(20) } : { gap: m.look.sheetPx(20), marginBottom: m.look.sheetPx(12) }}>
          <View style={side ? { width: m.look.sheetPx(tv ? 440 : 420) } : { maxWidth: m.look.sheetPx(560) }}>
            <Heading>{msg('listening.topResult')}</Heading>
            <TopResult card={results.top} compact={compactTop} />
          </View>
          {lead ? <View style={side ? { flex: 1, minWidth: 0 } : undefined}>{leadRows}</View> : null}
        </View>
      ) : leadRows}
      {rest.map(group => group.layout === 'people'
        ? <PeopleShelf key={group.id} group={group} onPick={setPerson} />
        : <View key={group.id} style={{ marginHorizontal: m.look.sheetPx(-12) }}><Shelf title={msg(group.title)}
          {...(group.id === 'albums' && allAlbums ? { onMore: () => app.go(allAlbums), moreLabel: msg('music.seeAll'), moreTestID: 'music-search-albums-all' } : {})}>{group.items.map(card => <MusicTile key={card.id} card={card} size={tv ? 200 : m.small ? 132 : 168} subtitle={tileLine(card, app.listening)} testID={`music-search-${group.id}-${card.id}`} />)}</Shelf></View>)}
    </View>
  );
}

function tileLine(card: Card, listening: MusicApp['listening']): string | undefined {
  if (card.kind === 'playlist') return msg('music.playlist');
  if (card.media?.role === 'album') return joinMeta([card.yearLabel, card.media.byline]);
  if (listening === 'audiobook') return card.media?.byline || undefined;
  return undefined;
}

/** Songs (the usual tracklist: plays on a click, ⋯ / right-click / long-press for the menu) or episodes. */
function GroupRows({ group, all, onAll }: { group: ResultGroup; all: boolean; onAll(): void }) {
  const m = useMediaLook();
  const items = all ? group.items : group.items.slice(0, SONGS_SHOWN);
  return (
    <View testID={`music-search-${group.id}`}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Heading>{msg(group.title)}</Heading>
        {group.items.length > SONGS_SHOWN ? (
          <TextButton label={all ? msg('music.showLess') : msg('music.showAll')} onPress={onAll} testID={`music-search-${group.id}-all`} />
        ) : null}
      </View>
      {group.id === 'episodes'
        ? <ItemList role="episode" items={items} />
        : <TrackList tracks={items} options={{ covers: true, position: true, album: true, source: { id: 'search', name: msg('music.search') } }} />}
    </View>
  );
}

/** The best match, large: its art, name and what it is; a leaf plays, a container opens. */
function TopResult({ card, compact }: { card: Card; compact: boolean }) {
  const app = useMusic();
  const m = useMediaLook();
  const tv = musicTV();
  const role = card.media?.role;
  const leaf = role === 'track' || role === 'episode' || role === 'part';
  const round = role === 'artist';
  const size = m.look.sheetPx(compact ? (tv ? 92 : 80) : tv ? 128 : m.small ? 88 : 104);
  const what = card.kind === 'playlist' ? msg('music.playlist') : msg(roleLabel(card));
  const release = releaseLabel(card.airDate);
  const line = joinMeta([release || what, round ? '' : card.media?.byline]);
  const open = () => (leaf ? app.playCard(card) : app.go(placeOf(card)));
  // Touch keeps the play button in reach; a pointer raises it on hover, as a tile's does.
  const mouse = useAndroidMouse();
  const touch = !tv && (web ? m.width < 980 : !mouse);
  const playButton = !tv && !release;
  return (
    <Surface onPress={release && leaf ? undefined : open} onMenu={(anchor, mode, opener) => app.menu({ card, anchor, mode, opener })} focusId={`top:${card.id}`} testID={`music-search-top-${card.id}`} label={[card.name, line].filter(Boolean).join(', ')}
      style={(lit, focus) => [{ borderRadius: Number(m.ui.radiusCard) || 12, backgroundColor: lit ? m.ui.controlHover : m.ui.control, marginTop: m.look.sheetPx(10) },
        tv ? { borderWidth: m.look.sheetPx(2), borderColor: focus ? m.ui.ink : 'transparent', transform: [{ scale: focus ? 1.02 : 1 }] } : {}, transition('background-color, transform', 160)]}
      contentStyle={[{ padding: m.small ? 16 : 20, gap: 16 }, compact
        ? { flexDirection: 'row', alignItems: 'center' }
        : { minHeight: tv ? 260 : m.small ? 180 : 220 }]}>
      {lit => <>
        <View pointerEvents="none"><Cover uri={card.poster} fit={card.posterFit} shape={round ? 'round' : 'square'} size={size} title={card.name} accent={card.accent} lift={0.6} /></View>
        <View pointerEvents="none" style={{ gap: m.look.sheetPx(6), paddingRight: m.look.sheetPx(playButton ? 56 : 0), ...(compact ? { flex: 1, minWidth: 0 } : {}) }}>
          <Text numberOfLines={2} style={m.text({ 'font-family': '$ui.fontDisplay', 'font-size': tv ? '34px' : m.small ? '24px' : '30px', 'line-height': '1.1', color: '$ui.ink', 'letter-spacing': '-0.01em' })}>{card.name}</Text>
          <Text numberOfLines={1} style={m.text({ 'font-size': tv ? '18px' : '14px', color: '$ui.inkSecondary' })}>{line}</Text>
        </View>
        {!playButton ? null : (
          <View pointerEvents={lit || touch ? 'auto' : 'none'} style={[{ position: 'absolute', right: m.look.sheetPx(20), bottom: m.look.sheetPx(20), opacity: lit || touch ? 1 : 0, transform: [{ translateY: m.look.sheetPx(lit || touch ? 0 : 8) }] }, transition('opacity, transform', 220)]}>
            <PlayFab playing={false} size={52} onPress={() => app.playCard(card)} label={`${msg('media.ui.play')} ${card.name}`} testID="music-search-top-play" />
          </View>
        )}
      </>}
    </Surface>
  );
}

/** Authors or narrators the books credit: picking one shows their books found. */
function PeopleShelf({ group, onPick }: { group: ResultGroup; onPick(person: ResultPerson): void }) {
  const m = useMediaLook();
  const tv = musicTV();
  const size = tv ? 140 : m.small ? 104 : 128;
  return (
    <View style={{ marginHorizontal: m.look.sheetPx(-12) }} testID={`music-search-${group.id}`}>
      <Shelf title={msg(group.title)}>
        {group.people.map(person => (
          <Surface key={person.name} onPress={() => onPick(person)} focusId={`${person.role}:${person.name}`} testID={`music-search-person-${person.name}`}
            label={[person.name, msg(person.role === 'author' ? 'listening.author' : 'listening.narrator'), msg(`media.count.audiobooks.${plural(person.count)}`, { count: number(person.count) })].join(', ')}
            style={(lit, focus) => [{ width: size + 24, borderRadius: Number(m.ui.radiusCard) || 12, backgroundColor: lit ? m.ui.control : 'transparent' },
              tv ? { borderWidth: m.look.sheetPx(2), borderColor: focus ? m.ui.ink : 'transparent', transform: [{ scale: focus ? 1.04 : 1 }] } : {}, transition('background-color, transform', 160)]}
            contentStyle={{ padding: 12, gap: 10, alignItems: 'center' }}>
            {() => <>
              <View pointerEvents="none" style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(m.ui.accent, 0.22) }}>
                <Text style={m.text({ 'font-family': '$ui.fontDisplay', 'font-size': `${Math.round(size / 2.8)}px`, color: '$ui.ink' })}>{initials(person.name)}</Text>
              </View>
              <View pointerEvents="none" style={{ alignItems: 'center', gap: m.look.sheetPx(2) }}>
                <Text numberOfLines={1} style={m.text({ 'font-size': tv ? '18px' : '15px', 'font-weight': '650', color: '$ui.ink' })}>{person.name}</Text>
                <Text numberOfLines={1} style={m.text({ 'font-size': tv ? '15px' : '13px', color: '$ui.inkQuiet' })}>{msg(`media.count.audiobooks.${plural(person.count)}`, { count: number(person.count) })}</Text>
              </View>
            </>}
          </Surface>
        ))}
      </Shelf>
    </View>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).map(part => part[0]!.toUpperCase()).filter(c => /\p{L}/u.test(c)).slice(0, 2).join('') || '·';
}

function TileGrid({ items }: { items: Card[] }) {
  const m = useMediaLook();
  const tv = musicTV();
  return (
    <FocusScope.Provider value="search-grid"><FocusGroup style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: m.look.sheetPx(-12) }}>
      {items.map(card => <MusicTile key={card.id} card={card} size={tv ? 200 : m.small ? 132 : 168} subtitle={card.media?.byline || undefined} />)}
    </FocusGroup></FocusScope.Provider>
  );
}

function Heading({ children }: { children: ReactNode }) {
  const m = useMediaLook();
  return <Text accessibilityRole="header" style={m.text({ 'font-family': '$ui.fontDisplay', 'font-size': musicTV() ? '30px' : m.small ? '22px' : '26px', color: '$ui.ink', 'letter-spacing': '-0.01em' })}>{children}</Text>;
}

/** A quiet text action ("Show all", "Clear all"); on a TV its focus fills it with the ink. */
function TextButton({ label, onPress, testID }: { label: string; onPress(): void; testID?: string }) {
  const m = useMediaLook();
  const tv = musicTV();
  const { state, handlers } = useInteraction();
  const lit = state.hover || state.focus;
  return (
    <Pressable {...handlers} onPress={onPress} accessibilityRole="button" testID={testID}
      style={[NO_RING, { paddingHorizontal: m.look.sheetPx(tv ? 14 : 6), paddingVertical: m.look.sheetPx(tv ? 6 : 4), borderRadius: m.look.sheetPx(999), backgroundColor: tv && state.focus ? m.ui.ink : 'transparent' }]}>
      <Text style={m.text({ 'font-size': tv ? '18px' : '13px', 'font-weight': '650', color: tv && state.focus ? m.ui.inkInverse : lit ? '$ui.ink' : '$ui.inkQuiet' })}>{label}</Text>
    </Pressable>
  );
}

function Chipish({ label, onPress }: { label: string; onPress(): void }) {
  const m = useMediaLook();
  const { state, handlers } = useInteraction();
  const lit = state.hover || state.focus;
  return (
    <Pressable {...handlers} onPress={onPress} accessibilityRole="button" style={[NO_RING, { ...controlHeight(m.look.sheetPx(musicTV() ? 48 : 34)), paddingHorizontal: m.look.sheetPx(16), borderRadius: m.look.sheetPx(999), justifyContent: 'center',
      backgroundColor: lit ? m.ui.controlHover : m.ui.control, borderWidth: m.look.sheetPx(musicTV() ? 2 : 1), borderColor: musicTV() && state.focus ? m.ui.ink : m.ui.glassEdge }]}>
      <Text style={m.text({ 'font-size': musicTV() ? '18px' : '13px', 'font-weight': '650', color: '$ui.ink' })}>{label}</Text>
    </Pressable>
  );
}
