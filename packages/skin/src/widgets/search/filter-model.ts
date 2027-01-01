import { msg } from '@vela/core';
import type { Env } from '../../vocabulary';
import { searchOption } from './vocabulary';

type FilterAction = 'searchKind' | 'searchLibrary' | 'searchSort' | 'searchDirection' | 'searchScope';
interface Choice { id: string; label: string; testID?: string }
export interface SearchFilterSection { action: FilterAction; title: string; choices: Choice[]; selected: string }

export function searchFilters({ search, libraries, query }: Pick<Env, 'search' | 'libraries' | 'query'>) {
  const sections: SearchFilterSection[] = [];
  let count = 0;
  if (!search || !query.trim()) return { sections, count };
  const add = (action: FilterAction, title: string, choices: Choice[], selected: string, defaultId = choices[0]?.id) => {
    if (choices.length < 2) return;
    sections.push({ action, title, choices, selected });
    if (selected !== defaultId) count++;
  };
  const controls = search.controls;
  const kinds = (controls?.searchKinds ?? []).map(searchOption);
  add('searchKind', msg('libraries.show'), [{ id: '', label: msg('library.allKinds') }, ...kinds], controls?.kind ?? '');
  if (!search.sections) {
    const searchLibraries = controls?.searchLibraries ? libraries ?? [] : [];
    add('searchLibrary', msg('ui.library'), [
      { id: '', label: msg('search.allLibraries'), testID: 'search-library' },
      ...searchLibraries.map(library => ({ id: library.id, label: library.name, testID: 'search-library' })),
    ], controls?.library ?? '');
    const sorts = controls?.searchSorts ?? [];
    const sort = sorts.find(option => option.id === controls?.sort) ?? sorts[0];
    add('searchSort', msg('library.sort'), sorts.map(option => ({ ...searchOption(option), testID: 'search-sort' })), sort?.id ?? '');
    const directions = sort?.directions ?? [];
    add('searchDirection', msg('search.direction'), directions.map(id => ({
      id, label: msg(id === 'asc' ? 'library.ascending' : 'library.descending'),
    })), controls?.direction ?? directions[0] ?? '');
  }
  if (search.canSearchAll || search.sections) {
    add('searchScope', msg('search.scopeLabel'), [
      { id: 'current', label: msg('search.currentServer'), testID: 'search-scope-current' },
      { id: 'all', label: msg('search.allServers'), testID: 'search-scope-all' },
    ], search.sections ? 'all' : 'current');
  }
  return { sections, count };
}
