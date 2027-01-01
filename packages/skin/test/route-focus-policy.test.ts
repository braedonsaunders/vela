import { expect, test } from 'bun:test';
import { pageFocusTarget, interruptsReturnFocus, isOpeningDirection, mayRetryOpeningFocus, openingFocusPriority, openingWindowOpen, takesOpeningFocus, readLibraryOpeningFocus, restoreRouteFocus, returnFocusOpener, returnFocusTarget, routeOwnsFocus, openingFocusHeld } from '../src/route-focus-policy';

test('native touch navigation does not restore TV focus over the keyboard', () => {
  expect(restoreRouteFocus('android', false)).toBe(false);
  expect(restoreRouteFocus('ios', false)).toBe(false);
});

test('TV and web keep route opener focus restoration', () => {
  expect(restoreRouteFocus('android', true)).toBe(true);
  expect(restoreRouteFocus('ios', true)).toBe(true);
  expect(restoreRouteFocus('web', false)).toBe(true);
});

test('a late Back event does not interrupt opener restoration but a direction does', () => {
  expect(interruptsReturnFocus('back')).toBe(false);
  expect(interruptsReturnFocus('menu')).toBe(false);
  expect(interruptsReturnFocus('focus')).toBe(false);
  expect(interruptsReturnFocus('right')).toBe(true);
  expect(interruptsReturnFocus('select')).toBe(true);
});

test('Read All books leaves opening focus with TV navigation', () => {
  expect(readLibraryOpeningFocus(true, 'all-books')).toBe(false);
  expect(readLibraryOpeningFocus(true, 'series')).toBe(true);
  expect(readLibraryOpeningFocus(false, 'all-books')).toBe(true);
});

test('Back from playback prefers the pressed hero button even if another button plays the same title', () => {
  const opener = { target: 'hero-resume', does: 'play:t1' };
  const buttons = new Map([['nav-home', 'home:'], ['another-play', 'play:t1'], ['hero-resume', 'play:t1']]);
  expect(returnFocusTarget(opener, buttons)).toBe('hero-resume');
});

test('a redraw while the player closes can replace the hero Resume control with Play', () => {
  const opener = { target: 'old-resume', does: 'play:t1' };
  const buttons = new Map([['nav-home', 'home:'], ['restart', 'play:t1|||0']]);
  expect(returnFocusTarget(opener, buttons)).toBeUndefined();
  buttons.set('new-play', 'play:t1');
  expect(returnFocusTarget(opener, buttons)).toBe('new-play');
});

test('a section chosen in the navigation keeps focus as its page comes back', () => {
  const movies = { target: 'nav-movies', does: 'library:movies' };
  // Home left through Movies, then Home chosen: focus stays on Home.
  const home = { target: 'nav-home', does: 'home:' };
  expect(returnFocusOpener(movies, home)).toBe(home);
  // Back leaves the last press alone, and a press on the page above is not a section choice.
  expect(returnFocusOpener(movies, movies)).toBe(movies);
  expect(returnFocusOpener(movies, { target: 'poster', does: 'select:t1|movie' })).toBe(movies);
  // A page's own link to a library went with that page.
  expect(returnFocusOpener<{ target: string; does: string; page?: object }>(movies, { target: 'see-all', does: 'library:tv', page: {} })).toBe(movies);
  // The first opening has no opener to come back to.
  expect(returnFocusOpener(null, home)).toBeNull();
});

test('Try again takes focus on a page that opens with a failure', () => {
  expect(takesOpeningFocus(openingFocusPriority('retry'), 0, false)).toBe(true);
  expect(openingFocusPriority('retry')).toBeLessThan(openingFocusPriority('play'));
});

test('a delayed series action takes precedence over trailer and episode-row focus', () => {
  const trailer = openingFocusPriority('playExtra');
  const episode = openingFocusPriority('play');
  const primary = openingFocusPriority('play', true);
  expect(takesOpeningFocus(trailer, 0, false)).toBe(true);
  expect(takesOpeningFocus(episode, trailer, false)).toBe(true);
  expect(takesOpeningFocus(primary, episode, false)).toBe(true);
  expect(takesOpeningFocus(trailer, primary, false)).toBe(false);
  expect(takesOpeningFocus(primary, trailer, true)).toBe(false);
  expect(takesOpeningFocus(openingFocusPriority('toggle'), 0, false)).toBe(false);
});

test('opening focus only retries while the viewer and focus have stayed put', () => {
  expect(mayRetryOpeningFocus(false, false)).toBe(true);
  expect(mayRetryOpeningFocus(true, false)).toBe(false);
  expect(mayRetryOpeningFocus(false, true)).toBe(false);
});

test('only a control in the opening route blocks its initial focus', () => {
  const route = { contains: (control: string) => control === 'search-result' };
  expect(routeOwnsFocus(route, 'search-result')).toBe(true);
  expect(routeOwnsFocus(route, 'retained-home-link')).toBe(false);
  expect(routeOwnsFocus(route, 'body')).toBe(false);
  expect(routeOwnsFocus(route, null)).toBe(false);
  expect(routeOwnsFocus(null, 'retained-home-link')).toBe(false);
});

test('D-pad and swipe directions take over opening focus immediately', () => {
  for (const event of ['up', 'down', 'left', 'right', 'swipeUp', 'swipeDown', 'swipeLeft', 'swipeRight']) {
    expect(isOpeningDirection(event)).toBe(true);
  }
  for (const event of ['select', 'focus', 'blur']) expect(isOpeningDirection(event)).toBe(false);
});

test('a route that has placed no focus may still take it after its window; one that has, may not', () => {
  // Within the window, either way.
  expect(openingWindowOpen(1000, 5000, 0)).toBe(true);
  expect(openingWindowOpen(1000, 5000, 2)).toBe(true);
  // A slow box drew Home's hero after the window: nothing was focused, so the hero still takes focus.
  expect(openingWindowOpen(12000, 5000, 0)).toBe(true);
  // A page already focused keeps it when better content arrives late.
  expect(openingWindowOpen(12000, 5000, 1)).toBe(false);
});

test('an overlay open over Search keeps its focus while a retained route or the header does not', () => {
  expect(openingFocusHeld(true, false)).toBe(true);
  expect(openingFocusHeld(false, true)).toBe(true);
  expect(openingFocusHeld(false, false)).toBe(false);
});

test('return finds a redrawn opener by identity before neighbours, even after reordering', () => {
  const row = {}, section = {};
  const origin = { id: 'card-b', row, section, index: 1 };
  const controls = new Map([
    ['top', { id: 'filter', section: {}, index: 0 }],
    ['near', { id: 'card-c', row, section, index: 1 }],
    ['redrawn', { id: 'card-b', row, section, index: 4 }],
  ]);
  expect(pageFocusTarget('original', origin, controls, false)).toBe('redrawn');
  controls.delete('redrawn');
  expect(pageFocusTarget('original', origin, controls, false)).toBe('near');
  expect(pageFocusTarget('original', origin, controls, true)).toBeUndefined();
  expect(pageFocusTarget('original', origin, controls, false, false)).toBeUndefined();
  controls.delete('near');
  expect(pageFocusTarget('original', origin, controls, false)).toBeUndefined();
});

test('the nearest section control is used when the focused row is gone', () => {
  const section = {}, row = {};
  const origin = { id: 'card-b', row, section, index: 2 };
  const controls = new Map([
    ['top', { id: 'filter', section: {}, index: 2 }],
    ['previous', { id: 'card-a', row: {}, section, index: 0 }],
    ['next', { id: 'card-c', row: {}, section, index: 3 }],
  ]);
  expect(pageFocusTarget('original', origin, controls, false)).toBe('next');
});
