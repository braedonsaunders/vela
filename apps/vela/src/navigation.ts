// The shell's navigation (env.navigation): the server's libraries in the viewer's order without
// the ones they hid, with plugin screens in their library's slot or after Live TV. Guide-only servers get a Live TV
// destination in the same ordered list.
import { arrangeLibraries, LIVE_TV_DESTINATION_ID, manageableLibraries, msg, viewerLibraryOrder, type Destination, type VelaState } from '@vela/core';
import { calendarOffered } from '@vela/core';
import { withScreens } from './plugin-screens';

/** Manage libraries is offered to a signed-in viewer with a viewer id, which their choices are kept
 * under: the serverSwitcher widget's entry and skins' own rows (env.canManageLibraries) read this.
 * Offline the session keeps its viewer id but offers neither. */
export function canManageLibraries(auth: Pick<VelaState['auth'], 'phase' | 'viewerId'>): boolean {
  return auth.phase === 'signed-in' && !!auth.viewerId;
}

export const CALENDAR_DESTINATION = '@vela/calendar';

export function navigationOf(state: VelaState): Destination[] {
  const libraries = manageableLibraries(state);
  const navigation = arrangeLibraries(libraries, viewerLibraryOrder(state));
  const screens = state.home.value?.screens;
  if (!calendarOffered(state)) return withScreens(navigation, screens, libraries);
  const after = Math.min(2, navigation.length);
  const destination: Destination = {
    id: CALENDAR_DESTINATION, kind: 'calendar', name: msg('calendar.title'), dateDisplay: 'date', backdrop: '',
  };
  return withScreens([...navigation.slice(0, after), destination, ...navigation.slice(after)], screens, libraries);
}

export function isLiveDestination(libraries: Destination[] | undefined, id: string): boolean {
  return id === LIVE_TV_DESTINATION_ID || libraries?.some(item => item.id === id && item.kind === 'live') === true;
}

export function homeForNavigation(home: VelaState['home']['value'], showLive: boolean): VelaState['home']['value'] {
  if (!home || showLive) return home;
  const rows = home.rows.filter(row => row.purpose !== 'live' && !row.items.some(item => item.kind === 'channel'));
  return rows.length === home.rows.length ? home : { ...home, rows };
}
