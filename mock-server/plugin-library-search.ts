import { titles } from '@vela/protocol/fixtures/catalogue';
import type { Library, RowEntry, Title, TitleDetail, TitleMedia } from '@vela/protocol/types';

export const pluginLibrarySearch = {
  id: 'games-fixture',
  name: 'Games',
  kind: 'mixed',
  experience: 'watch',
  artwork: [],
  presentation: { card: 'landscape' },
  tabs: [
    { id: 'games', label: 'Games', kind: 'library', level: 'game' },
    { id: 'platforms', label: 'Platforms', kind: 'library', level: 'system' },
  ],
  browse: { sorts: [{ id: 'title', directions: ['asc', 'desc'] }], defaultSort: 'title', defaultDirection: 'asc', filters: {} },
} satisfies Library;

export function pluginLibraryEntries(level?: string): RowEntry[] {
  // The matching games belong to different systems. The matching system name
  // itself must never leak into results from the game level.
  const observatory = titles.find(title => title.id === 'title-1-1')!;
  const game = (id: string, system: TitleMedia['parents']): Title => ({
    ...titles.find(title => title.id === id)!,
    media: { class: 'video', role: 'game', parents: system },
  });
  const cards = level === 'system' ? [{ ...observatory, id: 'orbit-system', name: 'Orbit System',
    kind: 'show' as const, libraryId: pluginLibrarySearch.id, level: 'system',
    media: { class: 'video' as const, role: 'system' }, year: undefined, durationSeconds: undefined,
    genres: [], rating: undefined, summary: '', presentation: { viewerActions: [] } }] : [
    game('title-1-4', [{ id: 'orbit-system', name: 'Orbit System', role: 'collection' }]),
    game('title-1-13', [{ id: 'silence-system', name: 'Silence System', role: 'collection' }]),
    observatory,
  ];
  return cards.map(title => ({
    id: title.id, kind: 'title', title: { ...title, artwork: title.artwork.filter(art => art.kind === 'backdrop') }, receiptToken: '',
  }));
}

/** Model the TV-shaped detail from an Ether server with no library level definitions. */
export function pluginPlatformDetail(id: string): TitleDetail | undefined {
  const platform = pluginLibraryEntries('system').find(entry => entry.id === id);
  if (platform?.kind !== 'title') return;
  const games = pluginLibraryEntries('game').flatMap(entry =>
    entry.kind === 'title' && entry.title.media?.parents?.some(parent => parent.id === id)
      ? [{ ...entry.title, kind: 'episode' as const, showId: id, showName: platform.title.name, episodeNumber: 1 }]
      : []);
  const second = titles.find(title => title.id === 'title-1-2')!;
  games.push({ ...games[0]!, id: second.id, name: second.name, artwork: second.artwork, episodeNumber: 2 });
  return {
    title: { ...platform.title, level: undefined, libraryId: undefined },
    seasons: games, cast: [], extras: [], chapters: [], canPlay: false,
  };
}
