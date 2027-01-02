import type { JSX } from 'react';
import { TrickplayCache } from '../../../core/src/store/trickplay';
import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from 'bun:test';
import { createVegaKeyNormalizer, type VegaHWEvent } from '../../../../apps/vela-vega/src/tv-input';
import { backSteps } from '../../src/widgets/player/back-steps';
import type { Shortcuts } from '../../src/widgets/player/keys';
import type { RemoteTimeline } from '../../src/widgets/player/remote-actions';

// Render just the timeline and its shortcut handler, retaining hook state between input events.
let cleanups = new Set<() => void>();
let cursor = 0;
let slots: unknown[] = [];
function ref<T>(current: T) {
  return (slots[cursor++] ??= { current }) as { current: T };
}
function effect(run: () => void | (() => void), deps?: unknown[]) {
  const previous = ref<{ deps?: unknown[]; cleanup: void | (() => void) } | null>(null);
  if (deps && previous.current && deps.every((value, i) => value === previous.current!.deps?.[i])) return;
  if (previous.current?.cleanup) {
    cleanups.delete(previous.current.cleanup);
    previous.current.cleanup();
  }
  const cleanup = run();
  if (cleanup) cleanups.add(cleanup);
  previous.current = { deps, cleanup };
}
function memo<T>(fn: () => T, deps: unknown[]) {
  const slot = ref<{ deps: unknown[]; value: T } | null>(null);
  if (!slot.current || !deps.every((value, i) => value === slot.current!.deps[i])) slot.current = { deps, value: fn() };
  return slot.current.value;
}
const react = { ...await import('react') };
mock.module('react', () => ({
  ...react, useMemo: memo, useRef: ref, useContext: () => null, useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
  useEffect: effect, useLayoutEffect: effect,
  useState(initial: unknown) {
    const state = ref(cursor in slots || typeof initial !== 'function' ? initial : initial());
    return [state.current, (value: unknown) => { state.current = typeof value === 'function' ? value(state.current) : value; }];
  },
}));
const Platform = { OS: 'ios', isTV: true };
const appListeners = new Set<(state: string) => void>();
const AppState = {
  addEventListener(_: string, listener: (state: string) => void) {
    appListeners.add(listener);
    return { remove: () => appListeners.delete(listener) };
  },
};
let store: { getState(): unknown; client: unknown; playback: unknown };
mock.module('@vela/core/react', () => ({
  useVela: () => store,
  useVelaState: (read: (state: unknown) => unknown) => read(store.getState()),
}));
mock.module('react-native', () => ({ Platform, AppState, findNodeHandle() {}, Pressable: 'Pressable', Text: 'Text', View: 'View',
  useWindowDimensions: () => ({ width: 960, height: 540, scale: 1, fontScale: 1 }) }));
mock.module('react-native-reanimated', () => ({ default: { View: 'View' }, useAnimatedStyle: () => ({}), useSharedValue: () => ({}) }));
mock.module('expo-image', () => ({ Image: 'Image' }));
mock.module('../../src/host', () => ({ useHost: () => ({ image: (uri: string) => ({ uri }) }) }));
mock.module('../../src/widgets/player/stats-overlay', () => ({ STATS_CLOSE: 'player-stats-close' }));
mock.module('../../src/focus', () => ({ FocusPressable: 'Pressable' }));
mock.module('../../src/menu-key', () => ({ useBackHeld() {}, scopedOwnedFact() {}, holdBack() {}, useScopedBackParent: () => null, useScopedHostOpen: () => false }));
mock.module('expo-linear-gradient', () => ({ LinearGradient: 'Gradient' }));
mock.module('../../src/motion', () => ({ easing() {} }));
mock.module('../../src/widgets/multiview/context', () => ({ useMultiview() {} }));
mock.module('../../src/widgets/player/button', () => ({
  NativeButtons: { Provider: 'NativeButtons' },
  focusPlayerButton: () => false, ChromeButton() {}, OutlineInside() {}, RowFocus: { Provider: 'Row' },
}));
mock.module('../../src/widgets/player/chapters', () => ({ ChapterList() {}, ChapterStrip() {} }));
mock.module('../../src/widgets/player/live', () => ({
  LiveDial() {}, LiveMark() {}, LiveMultiview() {}, LiveStatusLine() {}, LiveZap() {},
}));
mock.module('../../src/widgets/player/menu', () => ({ FactChip() {}, MenuAction() {}, MenuPanel() {} }));
mock.module('../../src/widgets/player/menus', () => ({
  AudioMenu() {}, PreferencesMenu() {}, qualityMenuRows() {}, SleepMenu() {}, SpeedMenu() {}, SubtitlesMenu() {},
}));
mock.module('../../src/widgets/player/volume', () => ({ Volume() {}, volumeSliderWidth() {} }));
// The focus adapter supplies the host's remote facts to the scrubber.
mock.module('../../src/widgets/player/player-focus', () => ({
  PlayerRemoteContext: {}, useTimelineFocus: () => ({ remoteFocus: Platform.isTV && Platform.OS !== 'web', trackProps: {} }),
}));
let listeners: ((event: VegaHWEvent) => void)[] = [];
mock.module('../../src/widgets/player/remote', () => ({
  fromViewer: () => true,
  usePlayerRemote: (_: unknown, listener: typeof listeners[number]) => listeners.push(listener),
}));

const { usePlaybackSession } = await import('../../src/widgets/player/session');
const { setTvHostFacts } = await import('../../src/tv-focus');
const { useIdle } = await import('../../src/widgets/player/idle');
const { holdsChrome } = await import('../../src/widgets/player/hold');
const { playbackSkip } = await import('../../src/widgets/player/skip-model');
const { defaultPlaybackChoices } = await import('@vela/core');
const { useShortcuts } = await import('../../src/widgets/player/keys');
const { BottomBar } = await import('../../src/widgets/player/bars');
const { playbackTimeline } = await import('../../src/widgets/player/timeline');
const { Scrubber } = await import('../../src/widgets/player/scrubber');
const { useChapterThumbnails } = await import('../../src/widgets/player/chapter-thumbnails');
const { PICTURE_TEST_ID, SCRUBBER_TEST_ID } = await import('../../src/widgets/player/remote-actions');
const advance = (ms: number) => jest.advanceTimersByTime(ms);
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function children(node: JSX.Element): JSX.Element[] {
  return react.Children.toArray(node.props.children).filter((child): child is JSX.Element => react.isValidElement(child));
}
/** A bar's own parts, past the provider that names its buttons. */
const parts = (node: JSX.Element) => children(node).flatMap(child => child.type === 'NativeButtons' ? children(child) : [child]);
/** What a component draws, past the choice between the native and the shared timeline. */
function drawn(node: JSX.Element): JSX.Element {
  const root = node.type(node.props) as JSX.Element;
  return typeof root.type === 'function' ? drawn(root) : root;
}

function player(host = 'tvOS', duration = 9000, picture = false, window?: { start: number; position: number; edge: number }) {
  slots = [];
  cleanups.clear();
  const web = host === 'web';
  const capturedRemote = host === 'Android TV' || host === 'Fire OS';
  Platform.OS = web ? 'web' : capturedRemote ? 'android' : 'ios';
  setTvHostFacts({ tvFocus: web ? 'none' : host === 'tvOS' ? 'system' : 'guided', tvKeyboard: false,
    pressFocus: host === 'tvOS', capturedRemote });
  const immediate: number[] = [], seeks: number[] = [], sheets: number[] = [], asked: number[] = [], waits: number[] = [];
  const cache = new TrickplayCache(() => performance.now());
  const hears = new Set<() => void>();
  const offer = { width: 320, height: 180, intervalMs: 10000, count: 900, cols: 1, rows: 1,
    coverageUntilMs: 9000000, revision: 1 };
  const timeline = { current: null as RemoteTimeline | null };
  const intervals = { seekBack: 5, seekForward: 30 };
  let keydown: (event: object) => void;
  Object.assign(globalThis, {
    window: { addEventListener() {}, removeEventListener() {} }, cancelAnimationFrame() {},
    document: { removeEventListener() {}, addEventListener(_: string, fn: typeof keydown) { keydown = fn; } },
  });
  let background!: () => void;
  const remote = {
    steps: backSteps(), onPressFact: () => () => {},
    onBackground(listener: () => void) { background = listener; return () => {}; },
  };
  const actions = { ...intervals, remote, visible: !picture, backAction: 'exit', wake() {}, wakeOnKey() {},
    seekBy: (delta: number) => { immediate.push(delta); } } as unknown as Shortcuts;
  const props = {
    ...intervals, timelineOwner: playbackTimeline(), remoteTimeline: timeline, disabled: false, hidden: false, routeFocused: true, source: 'film', liveScrubSeek: false,
    onActive: mock((_active: boolean) => {}), onPreviewClearance() {},
    look: { scrim: '#000000', tv: Platform.isTV && !web, size: Number, text: () => ({}) },
    view: { duration, position: 100, buffered: [], chapters: [] },
    onSeek: (value: number) => seeks.push(value),
    thumbnail: {
      frame: (seconds: number) => cache.frame('session', 1, offer, seconds, async index => {
        sheets.push(index);
        return { bytes: new Uint8Array([0xff, 0xd8, index]), mimeType: 'image/jpeg' };
      }),
      own: () => null,
      ask: (seconds: number) => { asked.push(seconds); return waits.shift() ?? 0; },
      subscribe: (listener: () => void) => { hears.add(listener); const off = cache.subscribe(listener); return () => { hears.delete(listener); off(); }; },
    },
  };
  function timelineProps() {
    if (!window) return props;
    // Use the live bar's real window conversion in both directions.
    const bar = BottomBar({
      ...props, state: { playbackChoices: intervals, timeline: props.timelineOwner }, live: { live: true, window: { ...window, seekable: true },
        windowStartAt: 0, windowEdgeAt: 1000000 }, seek: props.onSeek, stepFrom: () => null,
    } as unknown as Parameters<typeof BottomBar>[0]);
    const row = parts(bar.props.children).find(child => child.props.onLayout)!;
    const live = row.props.children
      .flatMap((child: JSX.Element | null) => child?.props.children ?? [])
      .find((child: JSX.Element | null) => child?.props.live?.window);
    return children(drawn(live)).find(child => child.type === Scrubber)!.props;
  }
  let bubble: JSX.Element | undefined, root: JSX.Element;
  let controlsMounted = true;
  const viewCleanups = new Set<() => void>();
  function teardown() {
    controlsMounted = false;
    for (const cleanup of viewCleanups) cleanup();
    viewCleanups.clear();
  }
  function render() {
    cursor = 0;
    listeners = [];
    useShortcuts(actions, timeline);
    const shortcutCleanups = cleanups;
    cleanups = viewCleanups;
    root = Scrubber(timelineProps());
    const controls = children(root);
    cleanups = shortcutCleanups;
    bubble = controls.find(child => child.props.testID === 'player-scrub-bubble' || child.props.style?.opacity === 0);
    return controls.find(child => child.props.testID === SCRUBBER_TEST_ID)!.props;
  }
  if (!picture) render().onFocus();
  render();
  const emit = (event: VegaHWEvent) => listeners.forEach(listener => listener(event));
  const vega = createVegaKeyNormalizer({ emit });
  function send(eventType: string, eventKeyAction: number, repeatCount = 0) {
    if (web) keydown({ key: eventType, repeat: repeatCount > 0, preventDefault() {} });
    else if (host === 'Vega') vega.handle({ eventType, eventKeyAction });
    else emit({ eventType, eventKeyAction, repeatCount, focus: picture ? PICTURE_TEST_ID : SCRUBBER_TEST_ID });
    return position();
  }
  function right(phase: 'began' | 'repeat' | 'ended' | 'cancelled', id = 1) {
    emit({ eventType: 'right', eventKeyAction: phase === 'ended' ? 1 : 0, repeatCount: phase === 'repeat' ? 1 : 0,
      directionPress: { direction: 'right', id, phase } });
    return position();
  }
  // Captured arrows keep reporting downs after the first repeat starts the hold.
  function holdFor(arrow: string, ms: number) {
    if (!capturedRemote) return advance(ms);
    for (let elapsed = 50; elapsed <= ms; elapsed += 50) {
      advance(50);
      send(arrow, 0, 1 + elapsed / 50);
    }
  }
  const position = () => controlsMounted ? render().accessibilityValue.now : undefined;
  function frame() {
    render();
    const image = bubble && children(bubble).find(child => child.props.children?.props?.frame);
    return image && !image.props.style ? image.props.children.props.frame : null;
  }
  function hide() {
    render().onBlur();
    picture = true;
    actions.visible = false;
    render();
  }
  function unmount() {
    teardown();
    listeners = [];
    for (const cleanup of cleanups) cleanup();
    cleanups.clear();
  }
  // The pointer on the web's track of 900 pixels.
  function track() {
    root.props.ref.current = { ownerDocument: { defaultView: { scrollX: 0 } }, getBoundingClientRect: () => ({ left: 0, width: 900 }) };
    return root.props;
  }
  const pointer = (pageX: number) => ({ nativeEvent: { pageX, pointerType: 'mouse' } });
  function touch(event: string, pageX: number) {
    render();
    track()[event](pointer(pageX));
    render();
    render();
  }
  return { waits, track, bubble: () => bubble, wake: () => { cache.clear(); for (const listener of [...hears]) listener(); },
    point: (x: number) => touch('onPointerMove', x), press: (x: number) => touch('onResponderGrant', x),
    drag: (x: number) => touch('onResponderMove', x), release: (x: number) => touch('onResponderRelease', x),
    actions, step: () => timeline.current!.step(1), background: () => background(), unmount, teardown, send, right, holdFor, position, render, immediate, seeks, sheets, asked, props, hide, offer, frame };
}

// The host recognizes a hold. Repeated downs keep it alive without adding steps.
// Keyboard repeats remain immediate shortcuts.
for (const host of ['tvOS', 'Android TV', 'Fire OS', 'Vega', 'web']) {
  test(host + ' right hold', () => {
    const { send, holdFor, position, immediate, seeks } = player(host);
    if (host === 'web') {
      send('ArrowRight', 0);
      advance(600);
      send('ArrowRight', 0, 1);
      expect(immediate).toEqual([30, 30]);
      expect(position()).toBe(100);
      return;
    }
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    send(arrow, 0);
    if (host !== 'tvOS') {
      expect(position()).toBe(100);
      advance(320);
      if (host !== 'Vega') send(arrow, 0, 1);
    }
    expect(position()).toBe(130);
    holdFor(arrow, 600);
    expect(position()).toBe(280);
    expect(send(arrow, 1)).toBe(280);
    advance(650);
    expect(seeks).toEqual([280]);
    expect(immediate).toEqual([]);
  });

  test(host + ' single press', () => {
    const { send, position, immediate, seeks } = player(host);
    if (host === 'web') send('ArrowLeft', 0);
    else {
      if (host !== 'tvOS') send('left', 0);
      send('left', 1);
    }
    advance(650);
    expect([position(), immediate, seeks]).toEqual(host === 'web' ? [100, [-5], []] : [95, [], [95]]);
  });
}

// An ordinary picture press keeps the host's own behavior. A hold started on the
// timeline belongs to it through release, even if the picture has regained focus.
for (const host of ['tvOS', 'Android TV', 'Fire OS', 'Vega']) {
  test(host + ' picture press', () => {
    const { send, immediate, seeks } = player(host, 9000, true);
    if (host !== 'tvOS') send('right', 0);
    if (host === 'Android TV' || host === 'Fire OS') send('right', 0, 1);
    send('right', 1);
    expect([immediate, seeks]).toEqual([host === 'Vega' ? [] : [30], []]);
  });

  test(host + ' release on the picture after a timeline hold', () => {
    const { send, holdFor, hide, immediate, seeks } = player(host);
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    send(arrow, 0);
    if (host === 'Vega') advance(320);
    if (host === 'Android TV' || host === 'Fire OS') send(arrow, 0, 1);
    holdFor(arrow, 600);
    hide();
    expect(seeks).toEqual([280]);
    send(arrow, 1);
    advance(650);
    expect([seeks, immediate]).toEqual([[280], []]);
  });
}

const tvHosts = ['tvOS', 'Android TV', 'Fire OS', 'Vega'];
for (const host of tvHosts) {
  test(host + ' commits a pending tap at Home and never again', () => {
    const { send, seeks, background } = player(host);
    if (host !== 'tvOS') send('right', 0);
    send('right', 1);
    advance(501);
    expect(seeks).toEqual([]);
    background();
    expect(seeks).toEqual([130]);
    background();
    advance(1000);
    expect(seeks).toEqual([130]);
  });

  test(host + ' holds for five seconds with the host input stream', () => {
    const { send, holdFor, position, seeks } = player(host);
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    send(arrow, 0);
    if (host === 'Vega') advance(320);
    if (host === 'Android TV' || host === 'Fire OS') send(arrow, 0, 1);
    holdFor(arrow, 5000);
    expect(position()).toBe(5710);
    expect(seeks).toEqual([]);
    send(arrow, 1);
    advance(650);
    expect(seeks).toEqual([5710]);
  });

  // Losing the owner ends a hold just like blur, even without a release.
  for (const loss of ['blur', 'disable', 'route', 'listener', 'both', 'background', 'unmount']) {
    test(host + ' commits a hold once on ' + loss, () => {
      const { actions, background, props, render, position, send, holdFor, seeks, immediate, unmount } = player(host);
      const arrow = host === 'tvOS' ? 'longRight' : 'right';
      send(arrow, 0);
      if (host !== 'tvOS') advance(320);
      if (host === 'Android TV' || host === 'Fire OS') send(arrow, 0, 1);
      holdFor(arrow, 300);
      expect(position()).toBe(190);
      if (loss === 'blur') render().onBlur();
      if (loss === 'background') background();
      if (loss === 'disable') props.disabled = true;
      if (loss === 'route' || loss === 'both') props.routeFocused = false;
      if (loss === 'listener' || loss === 'both') actions.active = false;
      if (loss === 'unmount') unmount();
      else render();
      expect(seeks).toEqual([190]);
      props.onActive.mockClear();
      advance(900);
      if (loss !== 'unmount') {
        send(arrow, 1);
        render().onBlur();
      }
      advance(13000);
      expect(props.onActive).not.toHaveBeenCalledWith(true);
      expect([seeks, immediate]).toEqual([[190], []]);
    });
  }
}

// A key released while inactive cannot claim the up of a new press.
for (const host of ['Android TV', 'Fire OS']) {
  for (const second of ['tap', 'hold']) {
    test(host + ' accepts the next ' + second + ' release after reactivation', () => {
      const { actions, send, holdFor, render, seeks } = player(host);
      send('right', 0);
      advance(320);
      send('right', 0, 1);
      holdFor('right', 300);
      actions.active = false;
      render();
      send('right', 1);
      send('right', 0);
      if (second === 'hold') {
        advance(320);
        send('right', 0, 1);
        holdFor('right', 300);
      }
      actions.active = true;
      render();
      send('right', 1);
      advance(650);
      expect(seeks).toEqual([190, 220]);
    });
  }
}

test('each half second adds a configured step up to ten', () => {
  const { send, position } = player();
  let elapsed = 0;
  const clock = spyOn(performance, 'now').mockImplementation(() => elapsed);
  try {
    let last = send('longRight', 0);
    for (const [ms, multiple] of [[499, 1], [500, 2], [1000, 3], [1500, 4], [2000, 5],
      [2500, 6], [3000, 7], [3500, 8], [4000, 9], [4500, 10], [6000, 10]] as const) {
      elapsed = ms;
      advance(150);
      expect(position() - last).toBe(30 * multiple);
      last = position();
    }
  } finally {
    clock.mockRestore();
  }
});

for (const reset of ['release', 'reverse', 'blur', 'disable']) {
  test(reset + ' resets the hold', () => {
    const { send, position, render, props } = player();
    send('longRight', 0);
    advance(600);
    const last = position();
    if (reset === 'release') send('longRight', 1);
    if (reset === 'blur') {
      render().onBlur();
      render().onFocus();
    }
    if (reset === 'disable') {
      props.disabled = true;
      render();
      props.disabled = false;
      render();
    }
    if (reset !== 'reverse') advance(150);
    const step = reset === 'reverse' ? -5 : 30;
    expect(send(reset === 'reverse' ? 'longLeft' : 'longRight', 0)).toBe(last + step);
    advance(150);
    expect(position()).toBe(last + 2 * step);
    advance(300);
    expect(position()).toBe(last + 4 * step);
    advance(150);
    expect(position()).toBe(last + 6 * step);
  });
}

for (const [arrow, end] of [['longLeft', 0], ['longRight', 110], ['longRight', 2350]] as const) {
  test('three seconds of steps settle once at ' + end, () => {
    const { send, position, seeks } = player('tvOS', end === 2350 ? 9000 : 110);
    send(arrow, 0);
    advance(3000);
    send(arrow, 1);
    expect(position()).toBe(end);
    advance(649);
    expect(seeks).toEqual([]);
    advance(1);
    expect(seeks).toEqual([end]);
  });
}

test('cached previews follow the target and five seconds at the cap read ten new 10x10 sheets', async () => {
  const { send, position, frame, sheets, props, offer } = player('tvOS', 20000);
  offer.cols = offer.rows = 10;
  offer.count = 2000;
  offer.coverageUntilMs = 20000000;
  props.thumbnail.frame(100);
  await Promise.resolve();
  send('longRight', 0);
  // A ten-second cell gives 1000 seconds per sheet. The ramp ends on sheet 4.
  // 30 ticks to reach the cap, then 33 ticks and 50 ms at the cap.
  for (let tick = 0; tick < 63; tick++) {
    if (tick === 30) {
      expect(position()).toBe(4810);
      sheets.length = 0;
    }
    advance(120);
    await Promise.resolve();
    const still = frame();
    expect(still && still.sheet * 100 + still.row * 10 + still.column).toBe(position() / 10);
    advance(30);
    position();
  }
  advance(50);
  send('longRight', 1);
  expect(sheets).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
});

test('on a TV missing frames are asked for only while the timeline is grabbed', () => {
  const { send, position, render, asked, waits } = player();
  send('longRight', 0);
  for (let tick = 0; tick < 20; tick++) {
    advance(50);
    position();
  }
  send('longRight', 1);
  position();
  advance(5000);
  position();
  send('right', 1);
  advance(5000);
  position();
  expect(asked).toEqual([]);

  render().onPress();
  send('longRight', 0);
  for (let tick = 0; tick < 20; tick++) {
    advance(50);
    position();
  }
  expect(asked).toEqual([]);
  send('longRight', 1);
  const rests = position();
  advance(100); // the last step was up to 150 ms before
  expect(asked).toEqual([]);
  advance(200);
  expect(asked).toEqual([rests]);
  position();
  advance(5000);
  expect(asked).toEqual([rests]);

  // A rest that comes too early asks when it may, if it is still there.
  waits.push(4000, 0);
  const next = send('right', 1);
  advance(300);
  expect(asked).toEqual([rests, next]);
  advance(3999);
  position();
  expect(asked).toHaveLength(2);
  advance(1);
  expect(asked).toEqual([rests, next, next]);
  advance(20_000);
  expect(asked).toHaveLength(3);
  waits.push(4000);
  send('right', 1);
  advance(300);
  expect(asked).toHaveLength(4);
  render().onPress();
  position();
  advance(20_000);
  expect(asked).toHaveLength(4);
});

test('a grabbed timeline asks only once its target has moved', () => {
  const { send, position, render, asked, seeks, props, background } = player();
  const rest = () => {
    position();
    advance(5000);
    return asked.splice(0);
  };
  const select = () => render().onPress();

  select();
  expect(rest()).toEqual([]);
  send('right', 1);
  expect(rest()).toEqual([130]);
  // Back where it was grabbed, which the film has left meanwhile.
  props.seekBack = 30;
  position();
  send('left', 1);
  expect(rest()).toEqual([100]);

  // Select again after a jump, and after the grab was dropped.
  send('right', 1);
  select();
  expect(seeks).toEqual([130]);
  props.view.position = 130;
  expect(rest()).toEqual([]);
  select();
  expect(rest()).toEqual([]);
  send('right', 1);
  expect(rest()).toEqual([160]);
  background();
  expect(rest()).toEqual([]);
  select();
  expect(rest()).toEqual([]);
  background();

  // A swipe grabs and moves in one step.
  send('swipeRight', 1);
  expect(rest()).toEqual([160]);
  background();
  expect(seeks).toEqual([130]);
});

for (const [end, out, back, inside] of [[0, 'left', 'right', 30], [9000, 'right', 'left', 8970]] as const) {
  test('a grabbed timeline that cannot move asks for nothing at ' + end, () => {
    for (const grab of ['select', 'swipe']) {
      const { send, position, render, asked, props } = player();
      props.seekBack = 30;
      props.view.position = end;
      position();
      if (grab === 'select') render().onPress();
      else send(out === 'left' ? 'swipeLeft' : 'swipeRight', 1);
      position();
      advance(5000);
      send(out, 1);
      position();
      advance(5000);
      expect(asked).toEqual([]);
      send(back, 1);
      position();
      advance(300);
      expect(asked).toEqual([inside]);
      // At the end once more: that is a move now.
      send(out, 1);
      position();
      advance(300);
      expect(asked).toEqual([inside, end]);
    }
  });
}

// Ten seconds a pixel.
test('a resting mouse asks once, a moving one and one after a click ask for none', () => {
  const p = player('web');
  for (let x = 200; x < 220; x++) {
    p.point(x);
    advance(100);
  }
  expect(p.asked).toEqual([]);
  p.point(300);
  advance(300);
  expect(p.asked).toEqual([3000]);
  p.point(300);
  advance(5000);
  expect(p.asked).toEqual([3000]);
  p.track().onPointerLeave();
  p.render();
  p.asked.length = 0;

  p.press(400);
  p.release(400);
  p.point(401);
  advance(4000); // the engine is not there yet
  p.render();
  expect([p.seeks, p.asked]).toEqual([[4000], []]);
});

test('a drag that rests asks, unless the film follows it', () => {
  for (const follows of [false, true]) {
    const p = player('web');
    p.props.liveScrubSeek = follows;
    p.press(100);
    for (let x = 200; x < 210; x++) {
      p.drag(x);
      advance(100);
    }
    expect(p.asked).toEqual([]);
    advance(5000);
    expect(p.asked).toEqual(follows ? [] : [2090]);
    p.release(209);
  }
});

for (const change of ['hidden', 'disabled', 'source', 'thumbnail'] as const) {
  test('a mouse that rests points at nothing any more once changed: ' + change, async () => {
    const p = player('web');
    p.point(300);
    advance(200);
    await Promise.resolve();
    p.offer.revision++; // read again at the next look
    expect(p.frame()).not.toBeNull();
    const before = p.sheets.length;
    if (change === 'hidden') p.props.hidden = true;
    else if (change === 'disabled') p.props.disabled = true;
    else if (change === 'source') p.props.source = 'another';
    else p.props.thumbnail = { ...p.props.thumbnail };
    p.render();
    p.render();
    expect([p.bubble()?.props.testID, p.frame()]).toEqual([undefined, null]);
    // The last picture stays mounted, unseen, only for what it is of.
    expect(!!p.bubble()).toBe(change !== 'thumbnail');
    p.wake();
    advance(20_000);
    p.props.hidden = p.props.disabled = false;
    p.render();
    p.render();
    advance(20_000);
    expect([p.asked, p.sheets.length, p.bubble()?.props.testID]).toEqual([[], before, undefined]);
    p.point(310);
    advance(300);
    expect(p.asked).toEqual([3100]);
  });
}

test('the picture of a drag is not shown where the mouse points next', async () => {
  const p = player('web');
  p.press(100);
  p.drag(200);
  advance(150);
  await Promise.resolve();
  expect(p.frame()).not.toBeNull();
  p.release(200);
  p.render();
  p.point(500);
  expect(p.frame()).toBeNull();
  // Under a moving mouse the last one stays.
  advance(150);
  await Promise.resolve();
  const last = p.frame();
  expect(last).not.toBeNull();
  p.point(501);
  expect(p.frame()).toEqual(last);
});

// Two chapters a sheet, 50 seconds each: 0 and 1 on sheet 0, 2 and 3 on sheet 1.
function chapterCards(playing: number, count = 16) {
  const list = () => Array.from({ length: count }, (_, i) => ({ id: 'c' + i, name: '', at: i / count, seconds: i * 50,
    ...(i === 7 ? { thumbnail: 'own.jpg' } : {}) }));
  const wake = new Set<() => void>();
  const tell = () => { for (const listener of [...wake]) listener(); };
  function source(named: number[]) {
    const held = new Set<number>(), failed = new Set<number>(), reads: number[] = [];
    let running: number | undefined;
    const from = { held, failed, reads, named: new Set(named), frame: () => { throw new Error('not for cards'); },
      own: (seconds: number, read: boolean) => {
        const sheet = Math.floor(seconds / 100);
        if (!from.named.has(seconds / 50)) return null;
        if (read && !held.has(sheet) && !failed.has(sheet) && running !== sheet) {
          expect(running).toBeUndefined();
          reads.push(running = sheet);
        }
        return { sheet, frame: held.has(sheet) ? { sheet } : null, reading: running === sheet };
      },
      end(works: boolean) {
        (works ? held : failed).add(running!);
        running = undefined;
        tell();
      },
      subscribe: (listener: () => void) => { wake.add(listener); return () => wake.delete(listener); } };
    return from;
  }
  slots = [];
  cleanups.clear();
  const cards = { from: source([]), playing, chapters: list(), wake, tell, source,
    /** Another plan with the same chapters. */
    plan() { cards.chapters = list(); return cards.show(); },
    once() { cursor = 0; return useChapterThumbnails(cards.chapters, cards.playing, cards.from as never); },
    show() { cards.once(); return [...cards.once().keys()].sort(); } };
  return cards;
}

test('chapter cards show their own pictures, one sheet after the other, and one without holds up no other', () => {
  // The playing chapter 6 has none. Sheets outward from it: 2 (5, 4), 4 (8, 9), 1, 5, 0, 6.
  const cards = chapterCards(6), { show, tell } = cards;
  const from = cards.from = cards.source([0, 2, 4, 5, 7, 8, 9, 10, 11, 12]);
  expect(show()).toEqual([]);
  expect(from.reads).toEqual([2]);
  tell();
  expect(from.reads).toEqual([2]);
  from.end(true);
  expect(show()).toEqual(['c4', 'c5']);
  expect(from.reads).toEqual([2, 4]);
  // One that fails is passed over, and does not count.
  from.end(false);
  expect(from.reads).toEqual([2, 4, 5]);
  from.end(true);
  expect(show()).toEqual(['c10', 'c11', 'c4', 'c5']);
  expect(from.reads).toEqual([2, 4, 5, 1]);
  // One that is named meanwhile, though nearer, waits for the read under way. Then it is next, as
  // the fourth and last.
  from.named.add(6);
  tell();
  cards.plan();
  expect(from.reads).toEqual([2, 4, 5, 1]);
  from.end(true);
  expect(from.reads).toEqual([2, 4, 5, 1, 3]);
  from.end(true);
  expect(show()).toEqual(['c10', 'c11', 'c2', 'c4', 'c5', 'c6']);
  from.failed.clear();
  tell();
  expect(from.reads).toHaveLength(5);
  // What is held anyway is shown, and so is a second chapter on a sheet that was read.
  from.held.add(6);
  from.named.add(3);
  // One that is shown is not read again when the timeline has pushed its sheet out.
  from.held.delete(2);
  tell();
  const all = ['c10', 'c11', 'c12', 'c2', 'c3', 'c4', 'c5', 'c6'];
  expect(show()).toEqual(all);
  expect(cards.plan()).toEqual(all);
  expect(from.reads).toHaveLength(5);
  // Another release has other pictures.
  cards.from = cards.source([]);
  expect(cards.once().size).toBe(0);
  expect(show()).toEqual([]);
  expect(cards.wake.size).toBe(1);
});

test('a sheet that could not be read leaves its place to one that is nearer', () => {
  const cards = chapterCards(6, 40);
  const from = cards.from = cards.source([12, 14, 16, 18, 20]);
  cards.show();
  from.end(true);
  from.end(true);
  from.end(true);
  // The fourth fails, and meanwhile one before it was named.
  from.named.add(8);
  from.end(false);
  expect(from.reads).toEqual([6, 7, 8, 9, 4]);
  from.end(true);
  expect(cards.show()).toEqual(['c12', 'c14', 'c16', 'c8']);
  expect(from.reads).toHaveLength(5);
  // One that is shown keeps its place, also when the timeline has pushed it out.
  from.held.delete(4);
  from.named.add(10);
  cards.tell();
  expect(from.reads).toHaveLength(5);
  // Another chapter of that sheet, which cannot be read again, frees nothing.
  from.named.add(9);
  cards.tell();
  expect(from.reads).toEqual([6, 7, 8, 9, 4, 4]);
  from.end(false);
  expect(from.reads).toHaveLength(6);
});

test('a new plan every minute reads four sheets for the cards in all', () => {
  const cards = chapterCards(6, 40);
  const from = cards.from = cards.source([6, 8, 10, 12, 14]);
  cards.show();
  for (let minute = 0; minute < 10; minute++) {
    from.named.add(16 + 2 * minute);
    cards.plan();
    if (minute < 4) from.end(true);
    cards.tell();
  }
  expect(from.reads).toEqual([3, 4, 5, 6]);
  expect(cards.show()).toEqual(['c10', 'c12', 'c6', 'c8']);
  // Elsewhere in the film other chapters are the nearest.
  cards.playing = 30;
  expect(cards.show()).toEqual(['c10', 'c12', 'c6', 'c8']);
  expect(from.reads.slice(4)).toEqual([15]);
  // The tab closed and opened again.
  for (const cleanup of cleanups) cleanup();
  cleanups.clear();
  slots = [];
  cards.show();
  from.end(true);
  expect(from.reads.slice(4)).toEqual([15, 16]);
  // Back again, the read that is under way is waited for.
  cards.playing = 6;
  cards.show();
  expect(from.reads.slice(4)).toEqual([15, 16]);
  from.end(true);
  expect(from.reads.slice(4)).toEqual([15, 16, 7]);
});

test('another release of the same session has thumbnails of its own', () => {
  const w = watch(100, false);
  const first = w.renderSession().chrome.thumbnail;
  expect(w.renderSession().chrome.thumbnail).toBe(first);
  expect(w.replace('source').chrome.thumbnail).not.toBe(first);
});

test('thumbnails that are no longer offered end, those that come late do not start over', () => {
  const w = watch(100, false);
  const offer = (trickplay?: object) => {
    w.state.playback.plan = { ...w.state.playback.plan!, trickplay } as never;
    return w.renderSession().chrome.thumbnail;
  };
  const first = w.renderSession().chrome.thumbnail;
  expect(offer({ revision: 1 })).toBe(first);
  expect(offer({ revision: 2 })).toBe(first);
  const none = offer();
  expect(none).not.toBe(first);
  expect(offer()).toBe(none);
  expect(offer({ revision: 3 })).toBe(none);
  expect(offer()).not.toBe(none);
});

test('the timeline hears when the controls are hidden', () => {
  for (const visible of [true, false]) for (const window of [undefined, { start: 100, position: 200, edge: 900 }]) {
    slots = [];
    cursor = 0;
    const bar = BottomBar({
      visible, state: {}, live: window ? { live: true, window: { ...window, seekable: true }, windowStartAt: 0, windowEdgeAt: 0 } : { live: false },
      remoteTimeline: { current: null }, look: { tv: false, size: Number, text: () => ({}) },
      view: { duration: 1000, position: 100, buffered: [], chapters: [] },
    } as unknown as Parameters<typeof BottomBar>[0]);
    const all: JSX.Element[] = parts(bar.props.children).flatMap(child => [child, ...children(child)]).flatMap(child => [child, ...children(child)]);
    const timeline = all.find(child => typeof child.type === 'function' && child.props.remoteTimeline && !child.props.source && /Timeline/.test(child.type.name))!;
    expect(children(drawn(timeline)).find(child => child.type === Scrubber)!.props.hidden).toBe(!visible);
  }
});

test('an opposite tap ends a hold and steps once', () => {
  const { send, position } = player();
  send('longRight', 0);
  advance(600);
  const last = position();
  send('left', 1);
  advance(150);
  expect(position()).toBe(last - 5);
});

test('a tap settles at the new end if the title shortens before the seek', () => {
  const { send, render, seeks, props } = player('tvOS', 200);
  expect(send('right', 1)).toBe(130);
  props.view.duration = 110;
  render();
  advance(650);
  expect(seeks).toEqual([110]);
});

test('a shrinking window bounds the preview and the settled seek', () => {
  const { send, position, seeks, props } = player();
  send('longRight', 0);
  advance(600);
  send('longRight', 1);
  props.view.duration = 150;
  const preview = position();
  advance(650);
  expect([preview, seeks]).toEqual([150, [150]]);
});

for (const host of ['Android TV', 'Fire OS']) {
  // Removing the controls leaves the watch open and settles the preview.
  for (const end of ['expiry', 'release', 'tap']) {
    test(host + ' unmount before settlement after ' + end, () => {
      const { send, position, seeks, unmount } = player(host);
      send('right', 0);
      // Queue the release before the guard so it wins at the same deadline.
      if (end === 'release') setTimeout(() => send('right', 1), 500);
      if (end === 'tap') send('right', 1);
      else send('right', 0, 1);
      advance(500);
      expect(position()).toBe(end === 'tap' ? 130 : 220);
      advance(100);
      unmount();
      expect(seeks).toEqual([end === 'tap' ? 130 : 220]);
      advance(650);
      expect(seeks).toEqual([end === 'tap' ? 130 : 220]);
    });
  }

  for (const duration of [150, 600]) {
    test(host + ' a late release cannot cancel a reversal held for ' + duration + ' ms', () => {
      const { send, holdFor, position, seeks } = player(host);
      send('right', 0);
      send('right', 0, 1);
      holdFor('right', 600);
      send('left', 0);
      send('left', 0, 1);
      send('right', 1);
      holdFor('left', duration);
      const target = duration === 150 ? 270 : 250;
      expect(send('left', 1)).toBe(target);
      advance(150);
      expect(position()).toBe(target);
      advance(500);
      expect(seeks).toEqual([target]);
    });
  }

  for (const identified of [true, false]) {
    test(host + ' Home before the first repeat commits one tap, identified=' + identified, () => {
      const { right, send, background, seeks, immediate, render, props } = player(host);
      expect(identified ? right('began') : send('right', 0)).toBe(100);
      advance(200);
      background();
      const atHome = seeks.slice();
      props.onActive.mockClear();
      render();
      advance(200);
      if (identified) {
        right('repeat');
        right('ended');
      } else {
        send('right', 0, 1);
        send('right', 1);
      }
      advance(1000);
      expect([atHome, seeks, immediate]).toEqual([[130], [130], []]);
      expect(props.onActive).not.toHaveBeenCalledWith(true);
    });
  }

  test(host + ' Home discards a down outside the timeline before focus returns', () => {
    const { send, background, render, seeks, immediate } = player(host, 9000, true);
    send('right', 0);
    background();
    render().onFocus();
    render();
    send('right', 0, 1);
    send('right', 1);
    advance(1000);
    expect([seeks, immediate]).toEqual([[], []]);
  });

  for (const loss of ['blur', 'disable', 'route', 'listener']) {
    test(host + ' loses the press before the first repeat on ' + loss, () => {
      const { right, render, props, actions, seeks, immediate } = player(host);
      right('began');
      if (loss === 'blur') render().onBlur();
      if (loss === 'disable') props.disabled = true;
      if (loss === 'route') props.routeFocused = false;
      if (loss === 'listener') actions.active = false;
      render();
      if (loss === 'blur') render().onFocus();
      props.disabled = false;
      props.routeFocused = true;
      actions.active = true;
      render();
      advance(400);
      expect(right('repeat')).toBe(100);
      right('ended');
      advance(1000);
      expect([seeks, immediate]).toEqual([[], []]);
    });
  }

  for (const first of [400, 501]) {
    test(host + ' 450 ms press with first repeat due at ' + first + ' ms steps once', () => {
      const { right, seeks } = player(host);
      right('began');
      const repeat = setTimeout(() => right('repeat'), first);
      advance(450);
      clearTimeout(repeat);
      expect(right('ended')).toBe(130);
      advance(650);
      expect(seeks).toEqual([130]);
    });
  }

  for (const [delay, target, commits] of [[600, 280, [280]], [1200, 310, [220, 310]]] as const) {
    test(host + ' delayed repeat at ' + delay + ' ms resumes the original ramp', () => {
      const { right, seeks, position } = player(host);
      right('began');
      right('repeat');
      advance(delay);
      expect(position()).toBe(220);
      expect(seeks).toEqual(delay < 1100 ? [] : [220]);
      expect(right('repeat')).toBe(target);
      right('ended');
      advance(649);
      expect(seeks).toHaveLength(commits.length - 1);
      advance(1);
      expect(seeks).toEqual([...commits]);
    });
  }

  test(host + ' Home resolves a suspended hold before settlement', () => {
    const { right, background, seeks } = player(host);
    right('began');
    right('repeat');
    advance(501);
    expect(seeks).toEqual([]);
    background();
    expect(seeks).toEqual([220]);
    background();
    right('repeat');
    right('ended');
    advance(1200);
    expect(seeks).toEqual([220]);
  });

  test(host + ' a different press cannot resume or release a suspended hold', () => {
    const { right, seeks } = player(host);
    right('began');
    right('repeat');
    advance(600);
    expect(right('repeat', 2)).toBe(220);
    right('ended', 2);
    expect(right('repeat')).toBe(280);
    right('ended');
    advance(1000);
    expect(seeks).toEqual([280]);
  });

  for (const end of ['ended', 'cancelled', 'blur', 'disable', 'route', 'listener', 'background', 'reverse']) {
    test(host + ' cannot resume a suspended press after ' + end, () => {
      const { right, render, props, actions, send, background, seeks } = player(host);
      right('began');
      right('repeat');
      advance(550);
      if (end === 'ended' || end === 'cancelled') right(end);
      if (end === 'blur') {
        render().onBlur();
        render().onFocus();
      }
      if (end === 'disable') props.disabled = true;
      if (end === 'route') props.routeFocused = false;
      if (end === 'listener') actions.active = false;
      if (end === 'background') background();
      if (end === 'reverse') {
        send('left', 0);
        send('left', 1);
      }
      render();
      props.disabled = false;
      props.routeFocused = true;
      actions.active = true;
      render();
      const target = end === 'reverse' ? 215 : 220;
      expect(right('repeat')).toBe(target);
      if (end !== 'ended' && end !== 'cancelled') right('ended');
      advance(1500);
      expect(seeks).toEqual([target]);
    });
  }

  test(host + ' refreshes at 499 ms and resumes after 501 ms of quiet', () => {
    const { send, position, seeks } = player(host);
    send('right', 0);
    send('right', 0, 1);
    advance(499);
    send('right', 0, 2);
    advance(501);
    expect(position()).toBe(400);
    expect(send('right', 0, 3)).toBe(490);
    advance(150);
    expect(position()).toBe(580);
    // The resumed motion also suspends after 500 ms without another down.
    advance(450);
    expect(position()).toBe(760);
    send('right', 1);
    advance(650);
    expect(seeks).toEqual([760]);
  });

  test(host + ' ignores a repeat after a release without a press ID', () => {
    const { send, seeks } = player(host);
    send('right', 0);
    send('right', 0, 1);
    advance(501);
    send('right', 1);
    send('right', 0, 2);
    advance(1500);
    expect(seeks).toEqual([220]);
  });

  for (const [extra, last, target] of [[0, 450, 220], [200, 600, 280]] as const) {
    test(host + ' settles once when repeats end at ' + extra + ' ms', () => {
      const { send, holdFor, seeks, immediate, hide, position } = player(host);
      send('right', 0);
      send('right', 0, 1);
      holdFor('right', extra);
      // Last tick at 450 or 600 ms. Expiry stops ticks but leaves settlement alone.
      advance(last + 649 - extra);
      expect(position()).toBe(target);
      expect(seeks).toEqual([]);
      advance(1);
      expect(seeks).toEqual([target]);
      hide();
      send('right', 1);
      advance(1000);
      expect([seeks, immediate]).toEqual([[target], []]);
    });
  }
}

function liveKeys(host: string, keys: string[], settleFirst = false, home = false) {
  const window = { start: 100, position: 200, edge: 900 };
  const { render, send, actions, seeks, unmount, background } = player(host, 9000, false, window);
  // The web arrows issue relative shortcuts. All other entries are absolute seeks.
  if (host === 'web') actions.seekBy = delta => { seeks.push(delta); };
  for (const [i, key] of keys.entries()) {
    if (i) {
      if (settleFirst) advance(650);
      window.start = 102;
      render();
    }
    if (host !== 'web') {
      if (host !== 'tvOS') send(key, 0);
      send(key, 1);
    } else if (key.startsWith('Arrow')) send(key, 0);
    else render().onKeyDown({ nativeEvent: { key }, preventDefault() {} });
  }
  if (keys.length === 1) {
    window.start = 102;
    render();
  }
  if (home) background();
  else advance(650);
  unmount();
  return seeks;
}

// Recorded by running liveKeys on c0a0f4165. Retain the offset across renders
// and use the window of the last step when the presses settle.
for (const host of tvHosts) {
  test(host + ' live presses across a moving window match main and settle identically at Home', () => {
    function check(keys: string[], expected: number[], settleFirst = false) {
      const settled = liveKeys(host, keys, settleFirst);
      expect(settled).toEqual(expected);
      expect(liveKeys(host, keys, settleFirst, true)).toEqual(settled);
    }
    for (const [first, single, left, right] of [['left', 195, 192, 227], ['right', 230, 227, 262]] as const) {
      check([first], [single]);
      for (const [second, target] of [['left', left], ['right', right]] as const) {
        check([first, second], [target]);
        check([first, second], [single, target], true);
      }
    }
  });
}

test('web live keys across a moving window match main', () => {
  // First key, its result, then the second result for each column in key order.
  const keys = ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
  for (const [first, single, ...second] of [
    ['ArrowLeft', -5, -5, 30, 260, 140, 102, 900],
    ['ArrowRight', 30, -5, 30, 260, 140, 102, 900],
    ['PageUp', 260, -5, 30, 322, 202, 102, 900],
    ['PageDown', 140, -5, 30, 202, 102, 102, 900],
    ['Home', 100, -5, 30, 162, 102, 102, 900],
    ['End', 900, -5, 30, 900, 842, 102, 900],
  ] as const) {
    expect(liveKeys('web', [first])).toEqual([single]);
    for (const [i, key] of keys.entries()) {
      expect(liveKeys('web', [first, key])).toEqual([single, second[i]]);
    }
  }
});

test('live hold uses the same offsets as six plain steps across a moving window', () => {
  const taps = liveKeys('tvOS', Array(6).fill('right'));
  expect(taps).toEqual([382]);
  const window = { start: 100, position: 200, edge: 900 };
  const { send, seeks, position } = player('tvOS', 9000, false, window);
  send('longRight', 0);
  window.start = 102;
  expect(position()).toBe(130);
  advance(600);
  send('longRight', 1);
  window.start = 104;
  expect(position()).toBe(280);
  advance(650);
  expect(seeks).toEqual(taps);
});

for (const hold of [false, true]) {
  test('live window moves before ' + (hold ? 'hold' : 'tap') + ' settles', () => {
    const window = { start: 100, position: 200, edge: 900 };
    const { send, seeks, position } = player('tvOS', 9000, false, window);
    if (hold) {
      send('longRight', 0);
      advance(300);
      send('longRight', 1);
    } else send('right', 1);
    window.start = 102;
    const preview = position();
    advance(650);
    expect(seeks).toEqual([hold ? 290 : 230]);
    expect(preview).toBe(hold ? 190 : 130);
  });
}

for (const host of tvHosts) {
  test(host + ' Home uses the last live step window during a hold', () => {
    const window = { start: 100, position: 200, edge: 900 };
    const { send, position, seeks, background } = player(host, 9000, false, window);
    send(host === 'tvOS' ? 'longRight' : 'right', 0);
    if (host === 'Vega') advance(320);
    if (host === 'Android TV' || host === 'Fire OS') send('right', 0, 1);
    advance(300);
    window.start = 102;
    expect(position()).toBe(190);
    background();
    expect(seeks).toEqual([290]);
    advance(1000);
    expect(seeks).toEqual([290]);
  });
}

test('live steps keep the last window when a bound changes before settlement', () => {
  for (const end of [250, 220]) {
    const window = { start: 100, position: 200, edge: 900 };
    const { send, seeks, position } = player('tvOS', 9000, false, window);
    send('right', 1);
    if (end === 250) window.start = end;
    else window.edge = end;
    expect(position()).toBe(130);
    advance(650);
    expect(seeks).toEqual([230]);
  }
});

/** Whether the host draws the transport clock itself (the native player controls). */
let nativeWatch = false;

// Keep the session mounted while the controls are removed. Render the real
// session hook against a store that records the restart and view commands.
function watch(start: number, paused: boolean, programme?: 'live' | 'catchUp') {
  appListeners.clear();
  const target = programme ? { kind: 'programme' as const, id: 'show', channelId: 'channel' }
    : { kind: 'title' as const, id: 'film' };
  const plan = { ...(programme === 'live' ? { live: { timeshift: true } } : programme ? { catchUp: {} } : {}),
    sessionId: 'watch', sourceGeneration: 1, seekGeneration: 1, selectedPathId: 'main',
    paths: [{ id: 'main', transport: 'hls', adaptive: true }], audioTracks: [], subtitleTracks: [] };
  const state = { playback: { target, sessionId: plan.sessionId, phase: 'playing', plan: plan as typeof plan | null }, titles: {},
    playerSettings: { seekBack: 5, seekForward: 30 } };
  const starts: (number | undefined)[] = [];
  const commands: number[] = [];
  const commandIds = new Set<number>();
  let retry!: () => void;
  const trace: unknown[] = [];
  const observed: { seek?: unknown }[] = [];
  store = {
    getState: () => state,
    client: async () => ({}),
    playback: {
      audioShapingPaths: () => ({ nightMode: 'unavailable', dialogueBoost: 'unavailable', loudness: 'unavailable' }),
      openingSelection: () => ({}),
      async liveTransport(_: string, command: { kind: string; positionSeconds: number }) {
        if (command.kind === 'seek') commands.push(command.positionSeconds);
        return true;
      },
      async refresh() { return false; },
      recover(sessionId: string) { trace.push(['recover', sessionId]); },
      start(item: { id: string; positionSeconds?: number }) {
        starts.push(item.positionSeconds);
        trace.push(['start', item.id, item.positionSeconds]);
      },
      stop() { trace.push('stop'); state.playback.plan = null; }, snapshot() {}, publishedSeekRefused() {}, hasFixedQuality: true, async observe(_: string, observation: unknown) { observed.push(observation as typeof observed[number]); }, retryFrozenPicture() { trace.push('new tune'); return true; }, onSourceRetry(_: string, run: () => void) { retry = run; return () => {}; }, onLivePictureRecovery() { return () => {}; },
    },
  };
  const sessionSlots: unknown[] = [];
  const sessionCleanups = new Set<() => void>();
  function renderSession(focused = true, route = state.playback.target) {
    const saved = { slots, cursor, cleanups };
    slots = sessionSlots;
    cleanups = sessionCleanups;
    cursor = 0;
    const session = usePlaybackSession(route, undefined, undefined, false, undefined, focused, undefined, undefined, undefined, nativeWatch);
    ({ slots, cursor, cleanups } = saved);
    const command = session.view.command;
    if (command && !commandIds.has(command.id)) {
      commandIds.add(command.id);
      trace.push(command);
      if (command.type === 'seek') commands.push(command.seconds);
    }
    return session;
  }
  const session = renderSession();
  function report(position: number, waiting = false, isPaused = paused, seekTarget: number | null = null, speed = 1) {
    const current = state.playback.plan!;
    renderSession().view.onSnapshot!({ sessionId: current.sessionId, sourceGeneration: current.sourceGeneration, seekGeneration: 1, position,
      state: waiting ? 'buffering' : isPaused ? 'paused' : 'playing', waiting, videoPresented: !waiting,
      seekTarget, duration: 9000, speed, failure: null } as import('@vela/player-api').Snapshot);
  }
  report(start);
  const change = (state: string) => appListeners.forEach(listener => listener(state));
  function home() {
    change('background');
    expect(state.playback.plan).toBeNull();
    renderSession();
  }
  function back(sessionId = 'returned') {
    change('active');
    state.playback.sessionId = sessionId;
    state.playback.plan = { ...plan, sessionId };
    renderSession();
    const command = renderSession().view.command;
    return { position: starts.at(-1), paused: command?.type === 'pause' };
  }
  function replace(boundary: 'title' | 'session' | 'source') {
    if (boundary === 'title') state.playback.target = { kind: 'title', id: 'next' };
    state.playback.plan = boundary === 'source' ? { ...(state.playback.plan ?? plan), sourceGeneration: 2 } : { ...plan, sessionId: 'next' };
    state.playback.sessionId = state.playback.plan.sessionId;
    return renderSession();
  }
  async function expire() {
    const sessionId = state.playback.plan!.sessionId;
    renderSession().view.onSessionRefresh!({ sessionId });
    await Promise.resolve();
  }
  /** What the next report to the server says of a jump. */
  function told() {
    renderSession().view.onObservation!({ sessionId: state.playback.plan!.sessionId, observation: {} } as never);
    return observed.at(-1)?.seek;
  }
  return { told, session, state, commands, renderSession, home, back, report, replace, change, starts, trace, expire, retry };
}

for (const paused of [true, false]) {
  test('Home takes a queued VOD seek without dispatch, paused=' + paused, () => {
    const w = watch(704, paused);
    w.session.chrome.send({ type: 'seek', seconds: 624 });
    w.renderSession();
    expect(w.commands).toEqual([]);
    w.home();
    advance(1000);
    w.renderSession();
    expect([w.commands, w.back()]).toEqual([[], { position: 624, paused }]);
  });
}

function watchPlayer(host: string, start: number, paused: boolean, programme?: 'live' | 'catchUp') {
  const p = player(host, 9000, false, programme ? { start: 100, position: start, edge: 900 } : undefined);
  const w = watch(start, paused, programme);
  p.props.view.position = start;
  p.props.timelineOwner = w.session.chrome.timeline!;
  p.props.onSeek = seconds => {
    w.session.chrome.send({ type: 'seek', seconds });
    return p.seeks.push(seconds);
  };
  p.render();
  return { p, w };
}

for (const paused of [true, false]) {
  test('Try again on the reconnecting message asks for the picture, paused=' + paused, async () => {
    const w = watch(200, paused, 'live');
    (w.state.playback as { reconnectingPicture?: boolean }).reconnectingPicture = true;
    w.trace.length = 0;
    w.renderSession().chrome.retry!();
    await Promise.resolve();
    w.renderSession();
    expect(w.trace).toEqual(paused ? ['new tune', expect.objectContaining({ type: 'play' })] : ['new tune']);
  });
}

test('a seek in a rewind window, sent through the server, tells why', () => {
  const w = watch(3000, false, 'live');
  w.report(3000);
  w.session.chrome.send({ type: 'seek', seconds: 400, reason: 'timeline' });
  advance(1000);
  w.renderSession();
  w.report(400);
  expect(w.told()).toMatchObject({ reason: 'timeline', fromSeconds: 3000, toSeconds: 400 });
  w.session.chrome.send({ type: 'catchUp' });
  w.renderSession();
  w.report(3005);
  expect(w.told()).toMatchObject({ reason: 'live', toSeconds: 3005 });
});

for (const event of ['source retry', 'sleep timer', 'buffered key']) {
  test('Home stops before React renders a same-tick ' + event, () => {
    const { w, p } = watchPlayer('Android TV', 100, false);
    p.right('began');
    expect(p.right('repeat')).toBe(130);
    if (event === 'sleep timer') {
      w.session.chrome.sleep!.set('timer', 0);
      w.renderSession();
    }
    w.change('background');
    const stopped = w.state.playback.plan === null;
    if (event === 'source retry') w.retry();
    else if (event === 'sleep timer') advance(0);
    else w.session.chrome.send({ type: 'play' });
    w.renderSession();
    expect([stopped, w.state.playback.plan, w.commands]).toEqual([true, null, []]);
    expect(w.back()).toEqual({ position: 130, paused: false });
    w.report(150);
    w.home();
    expect(w.back('second').position).toBe(150);
  });
}

for (const [os, tv] of [['ios', true], ['android', true], ['ios', false], ['web', false]] as const) {
  for (const focused of [true, false]) {
    test(os + ' TV=' + tv + ' drops a queued non-timeline seek on focus=' + focused, () => {
      Platform.OS = os;
      Platform.isTV = tv;
      try {
        const w = watch(100, false);
        w.renderSession(!focused).chrome.send({ type: 'seek', seconds: 160 });
        advance(40);
        w.renderSession(focused);
        advance(100);
        w.renderSession(focused);
        expect(w.commands).toEqual([]);
      } finally {
        Platform.isTV = true;
        Platform.OS = 'ios';
      }
    });
  }
}

for (const os of ['ios', 'web']) {
  test(os + ' audio source switch keeps the drag through release', () => {
    Platform.OS = os;
    Platform.isTV = false;
    try {
      const w = watch(100, false);
      const active: boolean[] = [];
      slots = [];
      cleanups.clear();
      let key: string | null | undefined;
      const barSlots: unknown[] = [];
      function track() {
        const session = w.renderSession();
        const scrubberSlots = slots;
        slots = barSlots;
        cursor = 0;
        const bar = BottomBar({
          state: session.chrome, live: { live: false },
          remoteTimeline: { current: null }, look: { tv: false, touch: os === 'ios', size: Number, text: () => ({}) },
          view: { duration: 1000, position: 100, buffered: [], chapters: [] },
          seek: (seconds: number) => session.chrome.send({ type: 'seek', seconds }),
          onActive: (value: boolean) => active.push(value), onPreviewClearance() {},
        } as unknown as Parameters<typeof BottomBar>[0]);
        const row = parts(bar.props.children).find(child => child.props.onLayout)!;
        const timeline = children(row).find(child => child.props.remoteTimeline)!;
        const element = children(drawn(timeline)).find(child => child.type === Scrubber)!;
        slots = scrubberSlots;
        // React discards the previous component's hooks when its key changes.
        if (key !== undefined && key !== element.key) {
          for (const cleanup of cleanups) cleanup();
          cleanups.clear();
          slots = [];
        }
        key = element.key;
        cursor = 0;
        const props = Scrubber(element.props).props;
        props.ref.current = {
          measureInWindow: (done: (x: number, y: number, width: number) => void) => done(0, 0, 400),
          ...(os === 'web' ? { ownerDocument: { defaultView: { scrollX: 0 } },
            getBoundingClientRect: () => ({ left: 0, width: 400 }) } : {}),
        };
        return props;
      }
      w.session.chrome.send({ type: 'audio', trackId: 'dub' });
      const before = track();
      before.onResponderGrant({ nativeEvent: { pageX: 80 } });
      before.onResponderMove({ nativeEvent: { pageX: 200 } });
      w.replace('source');
      const after = track();
      expect(active).toEqual([true]);
      after.onResponderRelease({ nativeEvent: { pageX: 300 } });
      advance(90);
      w.renderSession();
      expect([active, w.commands]).toEqual([[true, false], [750]]);
    } finally {
      Platform.isTV = true;
      Platform.OS = 'ios';
    }
  });
}

for (const end of ['Home during hold', 'Home during tap', 'source', 'title', 'close'] as const) {
  test(end + ' releases scrub activity for idle and automatic skip', () => {
    const { p, w } = watchPlayer('Fire OS', 100, false);
    p.send('left', 0);
    if (end === 'Home during hold') {
      p.send('left', 0, 1);
      p.holdFor('left', 300);
    } else p.send('left', 1);
    const activity = () => p.props.onActive.mock.calls.map(([value]) => value);
    expect(activity()).toContain(true);
    expect(activity()).not.toContain(false);
    if (end === 'source' || end === 'title') w.replace(end);
    else if (end === 'close') w.session.stop();
    else {
      p.background();
      w.home();
      w.back();
    }
    if (end !== 'close') {
      p.props.timelineOwner = w.renderSession().chrome.timeline!;
      p.render();
    }
    const active = activity().at(-1)!;
    expect(activity().filter(value => !value)).toHaveLength(1);
    expect(active).toBe(false);
    if (end === 'close') return;

    // With playback running and no panel or pending seek, only scrubbing
    // can keep the controls up or block an automatic intro skip.
    slots = [];
    cursor = 0;
    const idle = useIdle(holdsChrome({ state: 'playing', started: true, panelOpen: false, failed: false, active }));
    advance(5999);
    expect(idle.hiddenBy()).toBeNull();
    advance(1);
    expect(idle.hiddenBy()).toBe('idle');
    expect(w.commands).toEqual([]);
    const skip = playbackSkip([{ kind: 'intro', startSeconds: 80, endSeconds: 120 }], 100,
      { ...defaultPlaybackChoices, skipIntro: 'automatic' }, false, null, new Set());
    if (!active && skip?.mode === 'automatic') w.renderSession().chrome.send({ type: 'seek', seconds: skip.action.toSeconds });
    advance(90);
    w.renderSession();
    expect(w.commands).toEqual([120]);
  });
}

test('a retained TV scrubber drops the previous source preview', () => {
  const { p, w } = watchPlayer('Android TV', 100, false);
  p.right('began');
  expect(p.right('ended')).toBe(130);
  p.props.timelineOwner = w.replace('source').chrome.timeline!;
  p.props.view.position = 200;
  p.render();
  expect(p.position()).toBe(200);
  advance(1000);
  expect(w.commands).toEqual([]);
});

test('a paused next episode stays paused after session expiry on the retained route', async () => {
  const w = watch(100, false);
  w.replace('title').chrome.send({ type: 'pause' });
  w.report(200, false, true);
  await w.expire();
  expect(w.trace.at(-1)).toEqual(['recover', 'next']);
  w.state.playback.plan = { ...w.state.playback.plan!, sessionId: 'recovered' };
  w.renderSession();
  expect(w.renderSession().view.command?.type).toBe('pause');
});

test('Home after playback continues through inactive uses the new picture', () => {
  const { p, w } = watchPlayer('tvOS', 200, false);
  expect(p.send('right', 1)).toBe(230);
  p.background();
  w.change('inactive');
  advance(800);
  w.renderSession();
  expect(w.commands).toEqual([230]);
  w.report(245);
  w.home();
  expect(w.back()).toEqual({ position: 245, paused: false });
});

test('foregrounding a covered watch leaves no preview for the next Home', () => {
  const w = watch(200, false);
  w.session.chrome.send({ type: 'seek', seconds: 230 });
  w.home();
  w.renderSession(false);
  w.change('active');
  expect(w.starts).toEqual([undefined]);
  w.replace('session');
  w.home();
  expect(w.back('later').position).toBe(200);
});

test('a retained watch returns paused at its last position after a trailer', () => {
  const w = watch(600, true);
  const film = w.state.playback.target;
  w.renderSession(false);
  w.state.playback.target = { kind: 'title', id: 'trailer' };
  w.state.playback.plan = { ...w.state.playback.plan!, sessionId: 'trailer' };
  w.renderSession(false, film);
  w.renderSession(true, film);
  w.state.playback.target = film;
  w.state.playback.plan = { ...w.state.playback.plan, sessionId: 'returned' };
  w.renderSession();
  expect([w.starts.at(-1), w.renderSession().view.command?.type]).toEqual([600, 'pause']);
});

test('Home after a quality switch keeps the last picture until the new source reports', () => {
  const w = watch(600, true);
  w.replace('source');
  w.home();
  expect(w.back()).toEqual({ position: 600, paused: true });
});

// Apple TV can blur before background. Main 7bcfbd1ca restarts an unreported
// seek at the last report and playing; here the committed target and pause state are kept.
for (const [input, target] of [['hold', 85], ['tap', 95]] as const) {
  for (const paused of [true, false]) {
    for (const atHome of ['reported', 'unreported', 'queued']) {
      test('tvOS blur before Home during ' + input + ', ' + atHome + ', paused=' + paused, () => {
        const { p, w } = watchPlayer('tvOS', 100, paused);
        if (input === 'hold') {
          p.send('longLeft', 0);
          advance(300);
        } else p.send('left', 1);
        expect(p.position()).toBe(target);
        p.render().onBlur();
        expect(p.seeks).toEqual([target]);
        p.background();
        w.change('inactive');
        advance(89);
        w.renderSession();
        expect(w.commands).toEqual([]);

        if (atHome !== 'queued') {
          advance(1);
          w.renderSession();
          expect(w.commands).toEqual([target]);
          if (atHome === 'reported') w.report(target);
          advance(450);
        }
        w.home();
        expect(w.trace.at(-1)).toBe('stop');
        expect(w.back()).toEqual({ position: target, paused });
        advance(1000);
        w.renderSession();
        expect(p.seeks).toEqual([target]);
        expect(w.commands).toEqual(atHome === 'queued' ? [] : [target]);
      });
    }
  }
}

for (const programme of [undefined, 'live', 'catchUp'] as const) {
  for (const paused of [true, false]) {
    for (const inactive of [true, false]) {
      test('Apple TV ' + (programme ?? 'VOD') + ' preview paused=' + paused + ' inactive=' + inactive, async () => {
        const { p, w } = watchPlayer('tvOS', 200, paused, programme);
        expect(p.send('right', 1)).toBe(programme ? 130 : 230);
        p.background();
        if (inactive) {
          w.change('inactive');
          w.renderSession();
          advance(100);
        }
        w.home();
        const { position } = w.back();
        await Promise.resolve();
        const command = w.renderSession().view.command;
        expect([position, command?.type === 'pause', w.commands]).toEqual([230, paused, []]);
      });
    }
  }
}

// Live and catch-up keep main's pause rule at Home (a buffering report means not presented: not paused), with the
// preview this branch already restored there.
for (const programme of ['live', 'catchUp'] as const) {
  test('Apple TV ' + programme + ' preview, paused, buffering report, Home: the preview, not paused, as main', async () => {
    const { p, w } = watchPlayer('tvOS', 200, true, programme);
    expect(p.send('right', 1)).toBe(130);
    w.report(200, true, true);
    p.background();
    w.home();
    const back = w.back();
    await Promise.resolve();
    expect([back, w.commands]).toEqual([{ position: 230, paused: false }, []]);
  });
}

for (const programme of ['live', 'catchUp'] as const) {
  test('Apple TV ' + programme + ' follows main if the preview settles during inactive', async () => {
    const { p, w } = watchPlayer('tvOS', 200, true, programme);
    expect(p.send('right', 1)).toBe(130);
    p.background();
    w.change('inactive');
    advance(800);
    w.renderSession();
    w.home();
    const { position } = w.back();
    await Promise.resolve();
    expect([w.commands, position, w.renderSession().view.command?.type]).toEqual([[230], 200, undefined]);
  });
}

const orders = ['CUB', 'CBU', 'UCB', 'UBC', 'BCU', 'BUC', 'CU', 'UC', 'CB', 'BC', 'UB', 'BU', 'C', 'U', 'B'];
for (const host of ['Android TV', 'Fire OS']) {
  for (const [kind, target] of [['running', 190], ['quiet', 220], ['released', 190], ['tap', 130]] as const) {
    for (const order of orders) {
      test(host + ' ' + kind + ' preview settles once on ' + order, () => {
        const paused = host === 'Fire OS';
        const { p, w } = watchPlayer(host, 100, paused);
        p.right('began');
        if (kind !== 'tap') {
          p.right('repeat');
          advance(kind === 'quiet' ? 501 : 300);
        }
        if (kind === 'tap' || kind === 'released') p.right('ended');
        expect(p.position()).toBe(target);
        expect(p.seeks).toEqual([]);
        // Cancellation or teardown may already have submitted a step to the queue.
        const submitted = order.startsWith('B') ? [] : [target];
        for (const event of order) {
          if (event === 'C') p.right('cancelled');
          if (event === 'U') p.teardown();
          if (event === 'B') {
            if (paused) w.home();
            p.background();
            if (!paused) w.home();
          }
          expect(p.seeks).toEqual(submitted);
        }
        p.right('ended');
        w.renderSession();
        if (!order.includes('B')) w.home();
        expect(w.commands).toEqual([]);
        advance(2000);
        w.renderSession();
        expect([p.seeks, p.immediate, w.commands]).toEqual([submitted, [], []]);
        expect(w.back()).toEqual({ position: target, paused });
      });
    }
  }
}

for (const boundary of ['close', 'source', 'session']) {
  test('discard a pending timeline seek on ' + boundary, () => {
    const { p, w } = watchPlayer('Android TV', 100, false);
    p.right('began');
    p.right('repeat');
    advance(300);
    expect(p.position()).toBe(190);
    if (boundary === 'close') w.session.stop();
    else {
      const playback = w.state.playback;
      if (!playback.plan) throw new Error('Missing plan');
      playback.plan = boundary === 'source' ? { ...playback.plan, sourceGeneration: 2 }
        : { ...playback.plan, sessionId: 'replacement' };
      w.renderSession();
    }
    p.teardown();
    p.background();
    advance(2000);
    w.renderSession();
    expect([p.seeks, w.commands]).toEqual([[], []]);
  });
}

for (const [host, start, preview, paused] of [
  ['Fire TV 4K', 704, 624, true], ['Google TV Streamer', 465, 404, false],
] as const) {
  test(host + ' returns from Home at the Left preview ' + (paused ? 'paused' : 'playing'), () => {
    const { p, w } = watchPlayer(paused ? 'Fire OS' : 'Android TV', start, paused);
    p.props.seekBack = start - preview;
    p.render();
    p.send('left', 0);
    expect(p.send('left', 0, 1)).toBe(preview);
    p.background();
    w.home();
    expect(w.back()).toEqual({ position: preview, paused });
    expect([p.seeks, w.commands]).toEqual([[], []]);
  });
}

for (const paused of [true, false]) {
  for (const stage of ['preparing', 'planned']) {
    test('Home again while ' + stage + ' uses the ordinary cursor before any report, paused=' + paused, () => {
      const { p, w } = watchPlayer('Fire OS', 100, paused);
      p.right('began');
      expect(p.right('repeat')).toBe(130);
      w.home();
      if (stage === 'planned') expect(w.back()).toEqual({ position: 130, paused });
      else {
        w.change('active');
        w.state.playback.phase = 'preparing';
        w.renderSession();
        expect(w.starts.at(-1)).toBe(130);
      }
      w.home();
      expect(w.commands).toEqual([]);
      expect(w.back('second')).toEqual({ position: 100, paused });
    });
  }

  test('a queued old report after Home cannot change the checkpoint, paused=' + paused, () => {
    const w = watch(100, paused);
    const old = w.session.chrome.latestSnapshot!()!;
    w.session.chrome.send({ type: 'seek', seconds: 120 });
    w.change('background');
    w.session.view.onSnapshot!({ ...old, state: paused ? 'playing' : 'paused' });
    w.renderSession();
    expect(w.commands).toEqual([]);
    expect(w.back()).toEqual({ position: 120, paused });
    w.home();
    expect(w.back('second')).toEqual({ position: 100, paused: !paused });
  });

  test('a presented seek returns checkpointing to reported progress, paused=' + paused, () => {
    const w = watch(704, paused);
    w.session.chrome.send({ type: 'seek', seconds: 624 });
    advance(90);
    w.renderSession();
    w.report(624);
    advance(6000);
    w.report(630);
    w.home();
    expect(w.back()).toEqual({ position: 630, paused });
  });
}

for (const programme of ['live', 'catchUp'] as const) {
  for (const remoteFirst of [false, true]) {
    test('Home keeps a paused ' + programme + ' preview, remote first=' + remoteFirst, async () => {
      const { p, w } = watchPlayer('Android TV', 200, true, programme);
      p.right('began');
      expect(p.right('repeat')).toBe(130);
      if (remoteFirst) p.background();
      w.home();
      if (!remoteFirst) p.background();
      expect([p.seeks, w.commands]).toEqual([[], []]);
      const { position } = w.back();
      await Promise.resolve();
      expect([position, w.renderSession().view.command?.type]).toEqual([230, 'pause']);
    });
  }
}

// Main uses its last report once the seek has left the short queue.
for (const [host, tv, elapsed, waiting] of [
  ['Android TV', true, 3000, true],
  ['Fire OS', true, 0, false],
  ['Android phone', false, 0, false],
  ['Android phone', false, 3000, true],
] as const) {
  test(host + ' matches main after dispatch, buffering=' + waiting, () => {
    Platform.OS = 'android';
    Platform.isTV = tv;
    try {
      const w = watch(100, true);
      w.session.chrome.send({ type: 'seek', seconds: 120 });
      advance(90);
      w.renderSession();
      expect(w.commands).toEqual([120]);
      if (waiting) w.report(100, true);
      advance(elapsed);
      w.home();
      expect(w.back()).toEqual({ position: 100, paused: false });
    } finally {
      Platform.isTV = true;
    }
  });
}

test('the settled timeline target survives route focus changes until Home', () => {
  const { p, w } = watchPlayer('Android TV', 100, false);
  p.right('began');
  p.right('ended');
  advance(650);
  expect(p.seeks).toEqual([130]);
  w.renderSession(false);
  w.renderSession(true);
  w.home();
  expect([w.commands, w.back()]).toEqual([[], { position: 130, paused: false }]);
});

// Times are relative to the first tap. A deadline at the event time runs first.
function ordinaryTaps(host: string, down: number, up: number, arrow: string, sequence = 'pair') {
  const p = player(host);
  p.props.seekForward = p.props.seekBack = 10;
  p.render();
  const tap = (key: string) => {
    if (host !== 'tvOS') p.send(key, 0);
    p.send(key, 1);
  };
  const hold = (duration = 450) => {
    if (host !== 'tvOS') p.send('right', 0);
    advance(400);
    if (host === 'tvOS') p.send('longRight', 0);
    if (host === 'Android TV' || host === 'Fire OS') p.send('right', 0, 1);
    advance(duration - 400);
    p.send(host === 'tvOS' ? 'longRight' : 'right', 1);
  };
  if (sequence === 'hold first') hold();
  else tap('right');
  advance(down);
  p.render();
  if (sequence === 'hold second') hold(up - down);
  else {
    if (host !== 'tvOS') p.send(arrow, 0);
    advance(up - down);
    p.render();
    p.send(arrow, 1);
    if (sequence === 'three taps') {
      advance(100);
      tap('right');
    }
  }
  advance(650);
  const settled = p.seeks.slice();
  p.unmount();
  expect(p.seeks).toEqual(settled);
  return settled;
}

// Recorded on 768f3e7a6 with ordinaryTaps on all four TVs. Down, up,
// direction, sequence and absolute seek targets. Delays follow the first up.
const tapSequences = [
  [600, 625, 'right', 'pair', [120]],
  [600, 625, 'left', 'pair', [100]],
  [600, 650, 'right', 'pair', [110, 120]],
  [600, 650, 'left', 'pair', [110, 100]],
  [600, 700, 'right', 'pair', [110, 120]],
  [600, 700, 'left', 'pair', [110, 100]],
  [650, 650, 'right', 'pair', [110, 120]],
  [650, 650, 'left', 'pair', [110, 100]],
  [650, 700, 'right', 'pair', [110, 120]],
  [650, 700, 'left', 'pair', [110, 100]],
  [675, 700, 'right', 'pair', [110, 120]],
  [675, 700, 'left', 'pair', [110, 100]],
  [100, 120, 'right', 'three taps', [130]],
  [200, 250, 'right', 'hold first', [120]],
  [100, 550, 'right', 'hold second', [120]],
  [550, 700, 'right', 'hold first', [110, 120]],
] as const;
for (const host of tvHosts) {
  for (const [down, up, arrow, sequence, expected] of tapSequences) {
    test(host + ' matches main for ' + sequence + ' ' + arrow + ' at ' + down + '/' + up, () => {
      expect(ordinaryTaps(host, down, up, arrow, sequence)).toEqual([...expected]);
    });
  }
}

test('Select settles the target without interrupting a later down', () => {
  const p = player('Android TV');
  p.right('began');
  p.right('ended');
  advance(600);
  p.right('began', 2);
  p.render().onPress();
  p.render();
  advance(100);
  p.right('ended', 2);
  advance(650);
  expect(p.seeks).toEqual([130, 160]);
});

for (const end of ['blur', 'Select']) {
  test(end + ' commits the preview through the normal VOD queue', () => {
    const { p, w } = watchPlayer('Android TV', 100, false);
    p.send('right', 0);
    p.send('right', 1);
    if (end === 'blur') p.render().onBlur();
    else p.render().onPress();
    expect(p.seeks).toEqual([130]);
    advance(89);
    w.renderSession();
    expect(w.commands).toEqual([]);
    advance(1);
    w.renderSession();
    expect(w.commands).toEqual([130]);
  });
}

test('Home uses the new source report after dispatch', () => {
  const w = watch(704, true);
  w.report(704, true, true, 624);
  const next = w.replace('source');
  next.chrome.send({ type: 'seek', seconds: 130 });
  advance(90);
  w.report(100, false, false);
  w.home();
  expect(w.back()).toEqual({ position: 100, paused: false });
});

test('a new title waiting for a plan has no checkpoint from the last title', () => {
  const w = watch(704, true);
  w.state.playback.target = { kind: 'title', id: 'next' };
  w.state.playback.plan = null;
  w.renderSession();
  w.home();
  expect(w.back()).toEqual({ position: undefined, paused: false });
});

// These rows replay main b0d9f270e with the same reports and plan changes.
// Ordinary pause recovery, commands and reports belong to the watch.
test('main applies a pending pause to the first plan after a restart', () => {
  const w = watch(704, true);
  w.home();
  w.change('active');
  w.replace('title');
  expect(w.renderSession().view.command?.type).toBe('pause');
});

for (const boundary of ['title', 'session', 'source'] as const) {
  test('a late callback from the previous ' + boundary + ' matches main', () => {
    const w = watch(704, true);
    const stale = w.session.chrome.latestSnapshot!()!;
    const next = w.replace(boundary);
    w.report(100, false, false);
    w.session.view.onSnapshot!(stale);
    next.view.onSnapshot!(stale);
    expect(next.chrome.latestSnapshot!()?.position).toBe(704);
    w.home();
    expect(w.back()).toEqual({ position: 704, paused: true });
  });

  test('new ' + boundary + ' keeps only the same item checkpoint', () => {
    const w = watch(704, true);
    w.session.chrome.send({ type: 'pause' });
    w.renderSession();
    const next = w.replace(boundary);
    expect(next.view.command?.type).toBe(boundary === 'source' ? 'pause' : undefined);
    expect(next.chrome.latestSnapshot!()?.position).toBe(boundary === 'title' ? undefined : 704);
    w.home();
    expect(w.back()).toEqual(boundary === 'title' ? { position: undefined, paused: false } : { position: 704, paused: true });
  });

  for (const delay of [0, 90]) {
    test('new ' + boundary + ' matches main for a seek at ' + delay + ' ms', () => {
      const w = watch(704, true);
      w.session.chrome.send({ type: 'seek', seconds: 624 });
      advance(delay);
      w.renderSession();
      const next = w.replace(boundary);
      expect(next.view.command?.type).toBe(boundary === 'source' && delay ? 'seek' : undefined);
      advance(90);
      w.renderSession();
      w.home();
      expect(w.commands).toEqual(delay ? [624] : []);
      expect(w.back()).toEqual(boundary === 'title' ? { position: undefined, paused: false } : { position: 704, paused: delay === 0 });
    });
  }

  test('an inactive preview cannot restart a new ' + boundary, () => {
    const w = watch(600, true);
    w.session.chrome.send({ type: 'seek', seconds: 420 });
    w.change('inactive');
    w.renderSession();
    expect(w.commands).toEqual([]);
    w.replace(boundary);
    w.report(200, false, false);
    w.home();
    expect(w.back()).toEqual({ position: 200, paused: false });
  });

  test('a second Home ignores a preview after a new ' + boundary, () => {
    const w = watch(600, true);
    w.session.chrome.send({ type: 'seek', seconds: 420 });
    w.home();
    expect(w.back()).toEqual({ position: 420, paused: true });
    w.replace(boundary);
    w.home();
    expect(w.back('second')).toEqual({ position: boundary === 'title' ? undefined : 600, paused: boundary !== 'title' });
  });

  for (const reportFirst of [true, false]) {
    test('new ' + boundary + ' cannot be stopped or restarted by a previous Home, report first=' + reportFirst, () => {
      const w = watch(704, true);
      w.session.chrome.send({ type: 'seek', seconds: 624 });
      w.change('background');
      w.replace(boundary);
      expect(w.state.playback.plan).not.toBeNull();
      if (reportFirst) w.report(100, false, false);
      w.change('active');
      w.renderSession();
      if (!reportFirst) w.report(100, false, false);
      w.home();
      expect(w.back()).toEqual({ position: 100, paused: false });
    });
  }

  test('playing after a paused ' + boundary + ' does not inherit pause on Home', () => {
    const w = watch(704, true);
    w.session.chrome.send({ type: 'pause' });
    w.renderSession();
    const next = w.replace(boundary);
    w.report(100, false, false);
    const p = player('Android TV');
    p.props.timelineOwner = next.chrome.timeline!;
    p.props.onSeek = seconds => {
      next.chrome.send({ type: 'seek', seconds });
      return p.seeks.push(seconds);
    };
    p.render();
    p.send('right', 0);
    p.send('right', 1);
    advance(740);
    w.renderSession();
    expect(w.commands).toEqual([130]);
    w.home();
    expect(w.back().paused).toBe(false);
  });
}

// Check the first foreground event directly. A later Home takes a new checkpoint.
for (const change of ['title', 'session id', 'source generation', 'same watch'] as const) {
  test('Home restart target with ' + change, () => {
    const { p, w } = watchPlayer('Android TV', 100, false);
    const { playback } = w.state;
    const plan = playback.plan!;
    p.right('began');
    expect(p.right('ended')).toBe(130);
    w.home();

    // Vary one key at a time, including a title that reuses the same plan.
    if (change === 'title') playback.target = { kind: 'title', id: 'next' };
    playback.plan = { ...plan };
    if (change === 'session id') playback.plan.sessionId = 'other';
    if (change === 'source generation') playback.plan.sourceGeneration++;
    playback.sessionId = playback.plan.sessionId;
    w.renderSession();
    const starts = change === 'title' ? [undefined, undefined] : [undefined];
    expect(w.starts).toEqual(starts);
    w.change('active');
    const expected = change === 'same watch' ? [...starts, 130] : starts;
    expect(w.starts).toEqual(expected);
    w.change('active');
    expect(w.starts).toEqual(expected);
  });
}

test('repeated Home notifications save and consume one checkpoint', () => {
  const w = watch(100, false);
  w.session.chrome.send({ type: 'seek', seconds: 120 });
  w.home();
  w.change('background');
  w.change('background');
  expect(w.back().position).toBe(120);
  w.change('active');
  expect(w.starts).toEqual([undefined, 120]);
});

test('a second Home uses the new session report', () => {
  const w = watch(100, false);
  w.session.chrome.send({ type: 'seek', seconds: 120 });
  w.home();
  expect(w.back().position).toBe(120);
  advance(500);
  w.report(120.5);
  w.home();
  expect(w.back()).toEqual({ position: 120.5, paused: false });
});

test('explicit close while away discards the saved restart', () => {
  const w = watch(100, false);
  w.session.chrome.send({ type: 'seek', seconds: 120 });
  w.home();
  w.session.stop();
  w.change('active');
  expect(w.starts).toEqual([undefined]);
});

for (const [delay, commands, restart] of [
  [650, [], 160],
  [740, [130], 160],
] as const) {
  test('Home takes the second preview when the first tap is ' + delay + ' ms old', () => {
    const { p, w } = watchPlayer('Android TV', 100, false);
    p.right('began');
    p.right('ended');
    advance(delay);
    w.renderSession();
    p.render();
    p.right('began', 2);
    expect(p.right('ended', 2)).toBe(160);
    w.home();
    expect(w.commands).toEqual([...commands]);
    expect(w.back()).toEqual({ position: restart, paused: false });
  });
}

for (const host of ['TV', 'phone', 'web']) {
  test(host + ' timeline tap on controls teardown', () => {
    Platform.isTV = host === 'TV';
    try {
      const p = player('tvOS');
      Platform.OS = host === 'web' ? 'web' : 'ios';
      p.render();
      p.step();
      expect(p.position()).toBe(130);
      p.teardown();
      advance(1000);
      expect(p.seeks).toEqual(host === 'TV' ? [130] : []);
    } finally {
      Platform.isTV = true;
    }
  });
}

test('only these session writes move the playback cursor', async () => {
  const source = await Bun.file(new URL('../../src/widgets/player/session.ts', import.meta.url)).text();
  const writes = source.split('\n').filter(line => /\b(position|paused|presented)\.current\s*=[^=]/.test(line));
  expect(writes.map(line => line.trim())).toEqual([
    'presented.current = false;', // a seek the native bar made
    'if (positionSeconds === undefined) presented.current = false;',
    'presented.current = false;',
    'position.current = 0;',
    "if (transport.kind === 'seek') presented.current = false;",
    "if (input.type === 'seek' || input.type === 'seekBy') presented.current = false;",
    'presented.current = presentedAfter(presented.current, reported.current, next);',
    "if (plan?.sourceFailure !== 'version_unavailable') position.current = next.position;",
    "paused.current = next.state === 'paused';",
    'presented.current = false;',
    'position.current = held;',
  ]);
});

async function lifecycle(seed: number) {
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 0x100000000);
  };
  const w = watch(600, random(2) === 0);
  const playback = w.state.playback;
  const plan = playback.plan!;
  let serial = 0;
  function ready() {
    playback.sessionId = 'plan' + ++serial;
    playback.plan = { ...plan, sessionId: playback.sessionId };
    w.renderSession();
    w.renderSession();
  }
  for (let i = 0; i < 8; i++) {
    switch (random(13)) {
      case 0: case 1: case 2:
        w.report(random(900), false, random(2) === 0);
        break;
      case 3:
        playback.plan = { ...playback.plan!, sourceGeneration: playback.plan!.sourceGeneration + 1 };
        w.renderSession();
        break;
      case 4: {
        const film = playback.target;
        w.renderSession(false);
        playback.target = { kind: 'title', id: 'trailer' };
        playback.plan = { ...plan, sessionId: 'trailer' };
        w.renderSession(false, film);
        w.renderSession(true, film);
        playback.target = film;
        ready();
        break;
      }
      case 5:
        w.renderSession(false);
        w.renderSession(true);
        break;
      case 6: case 7:
        if (random(2)) w.change('inactive');
        w.change('background');
        w.renderSession();
        w.change('active');
        if (!playback.plan) ready();
        break;
      case 8:
        w.renderSession().stop();
        w.renderSession();
        // A new watch request starts another title.
        playback.target = { kind: 'title', id: 'title' + i };
        w.renderSession();
        ready();
        break;
      case 9:
        w.change('inactive');
        w.change('active');
        break;
      case 10:
        playback.target = { kind: 'title', id: 'episode' + i };
        w.renderSession();
        ready();
        w.renderSession().chrome.send({ type: 'pause' });
        w.report(200, false, true);
        await w.expire();
        ready();
        break;
      case 11:
        w.renderSession().chrome.send({ type: 'seek', seconds: 230 });
        w.change('inactive');
        advance(100);
        w.renderSession();
        w.report(245, false, false);
        w.change('background');
        w.renderSession();
        w.change('active');
        if (!playback.plan) ready();
        break;
      case 12:
        w.change('background');
        w.renderSession(false);
        w.change('active');
        ready();
        break;
    }
  }
  return w.trace;
}

async function lifecycleChecksums() {
  const checksums = [];
  for (let block = 0; block < 8; block++) {
    const traces = [];
    const seed = 0x5eed0000 + 96 * block;
    for (let i = 0; i < 96; i++) traces.push(await lifecycle(seed + i));
    checksums.push(Bun.hash.crc32(JSON.stringify(traces)));
  }
  return checksums;
}

// Recorded from b0d9f270e with record-player-lifecycles.ts.
const stopsAtHome = [270716801, 230209665, 55423181, 1883601369, 1280514875, 3910580352, 361542459, 196180005];
const keepsPlaying = [49676996, 1270037989, 2218988301, 1477913691, 1213687360, 2668869420, 4103198913, 3646204257];
for (const [os, tv, expected] of [
  ['ios', true, stopsAtHome], ['android', true, stopsAtHome],
  ['ios', false, keepsPlaying], ['android', false, stopsAtHome],
] as const) {
  test(os + ' TV=' + tv + ' matches main across watch lifecycles', async () => {
    Platform.OS = os;
    Platform.isTV = tv;
    try {
      const actual = await lifecycleChecksums();
      expected.forEach((checksum, block) => {
        expect(actual[block], 'batch seed ' + (0x5eed0000 + 96 * block)).toBe(checksum);
      });
    } finally {
      Platform.isTV = true;
    }
  });
}

// Held Left/Right accelerates the preview in both paths. Only an ordinary preview
// commits by itself; a grabbed timeline commits on Select and is dropped otherwise.
const modes = ['ordinary', 'grabbed'] as const;
type Mode = typeof modes[number];
function holdInMode(p: ReturnType<typeof player>, host: string, mode: Mode, viaFacts = false) {
  if (mode === 'grabbed') {
    p.render().onPress();
    expect([p.position(), p.seeks]).toEqual([100, []]);
  }
  const arrow = host === 'tvOS' ? 'longRight' : 'right';
  if (viaFacts) {
    p.right('began');
    p.right('repeat');
    advance(300);
  } else {
    p.send(arrow, 0);
    if (host !== 'tvOS') advance(320);
    if (host === 'Android TV' || host === 'Fire OS') p.send(arrow, 0, 1);
    p.holdFor(arrow, 300);
  }
  expect(p.position()).toBe(190);
  return arrow;
}

// Seeks after the ending, the key's release and two quiet seconds; whether the
// controls are still held up; then the seeks after one more Select where the
// timeline is still focused and enabled.
const holdEndings: Record<string, Record<Mode, [number[], boolean, number[]?]>> = {
  release: { ordinary: [[190], false, [190]], grabbed: [[], true, [190]] },
  Select: { ordinary: [[190], false, [190]], grabbed: [[190], false, [190]] },
  // The host reports the held key as down again after Select (a repeated long press or key repeat).
  'Select, key down again': { ordinary: [[190], false, [190]], grabbed: [[190], false, [190]] },
  swipe: { ordinary: [[], true, [220]], grabbed: [[], true, [220]] },
  cancel: { ordinary: [[190], false, [190]], grabbed: [[], true, [190]] },
  blur: { ordinary: [[190], false], grabbed: [[], false] },
  Back: { ordinary: [[190], false], grabbed: [[], false] },
  disable: { ordinary: [[190], false], grabbed: [[], false] },
  route: { ordinary: [[190], false], grabbed: [[], false] },
  listener: { ordinary: [[190], false], grabbed: [[], false] },
  background: { ordinary: [[190], false], grabbed: [[], false] },
  unmount: { ordinary: [[190], false], grabbed: [[], false] },
};
for (const host of tvHosts) {
  const captured = host === 'Android TV' || host === 'Fire OS';
  for (const [ending, rows] of Object.entries(holdEndings)) {
    // Press facts with a cancelled phase come from the captured remotes; Vega has no touch surface.
    if ((ending === 'cancel' && !captured) || (ending === 'swipe' && host === 'Vega')) continue;
    for (const mode of modes) {
      test(host + ' ' + mode + ' hold then ' + ending, () => {
        const p = player(host);
        const arrow = holdInMode(p, host, mode, ending === 'cancel');
        switch (ending) {
          case 'Select': p.render().onPress(); break;
          case 'Select, key down again':
            p.render().onPress();
            p.render();
            p.send(arrow, 0, 2);
            break;
          case 'swipe': p.send('swipeRight', 0); break;
          case 'cancel': p.right('cancelled'); break;
          case 'blur': p.render().onBlur(); break;
          case 'Back': p.hide(); break;
          case 'disable': p.props.disabled = true; break;
          case 'route': p.props.routeFocused = false; break;
          case 'listener': p.actions.active = false; break;
          case 'background': p.background(); break;
          case 'unmount': p.unmount(); break;
        }
        if (ending !== 'unmount') p.render();
        // The key stays down a little longer: nothing may restart the hold.
        if (!['release', 'unmount', 'cancel'].includes(ending)) p.holdFor(arrow, 300);
        if (ending === 'cancel') p.right('ended');
        else if (ending !== 'unmount') p.send(arrow, 1);
        advance(2000);
        if (ending !== 'unmount') p.render();
        const [settled, active, afterSelect] = rows[mode];
        expect([p.seeks, p.props.onActive.mock.calls.at(-1)?.[0]]).toEqual([settled, active]);
        if (afterSelect) {
          p.render().onPress();
          advance(2000);
          p.render();
          expect(p.seeks).toEqual(afterSelect);
        }
        expect(p.immediate).toEqual([]);
      });
    }
  }
}

// A held key starts again after Select only once it can be a new press: the
// release was lost and the remote stayed quiet, or Select toggled the grab.
// Vega's key normalizer owns the press: without the raw release it never sends
// another long press for that key, so these rows do not apply there.
function freshHold(p: ReturnType<typeof player>, host: string, arrow: string) {
  p.send(arrow, 0);
  if (host !== 'tvOS') advance(320);
  if (host === 'Android TV' || host === 'Fire OS') p.send(arrow, 0, 1);
  p.holdFor(arrow, 300);
}
for (const host of tvHosts.filter(h => h !== 'Vega')) {
  for (const mode of modes) {
    test(host + ' ' + mode + ' hold, Select, release lost, quiet, then a new hold', () => {
      const p = player(host);
      const arrow = holdInMode(p, host, mode);
      p.render().onPress();
      p.render();
      advance(1500);
      p.render();
      freshHold(p, host, arrow);
      expect(p.position()).toBe(280);
      p.send(arrow, 1);
      advance(2000);
      p.render();
      expect(p.seeks).toEqual([190, 280]);
    });
  }
  test(host + ' hold, Select, release lost, another key, then a new hold at once', () => {
    const p = player(host);
    const arrow = holdInMode(p, host, 'ordinary');
    p.render().onPress();
    p.render();
    p.send('up', 1);
    p.render();
    freshHold(p, host, arrow);
    expect(p.position()).toBe(280);
    p.send(arrow, 1);
    advance(2000);
    p.render();
    expect(p.seeks).toEqual([190, 280]);
  });
  test(host + ' hold, Select, Select grabs, then a hold moves the grab', () => {
    const p = player(host);
    const arrow = holdInMode(p, host, 'ordinary');
    p.render().onPress();
    p.render().onPress();
    p.render();
    freshHold(p, host, arrow);
    expect(p.position()).toBe(280);
    p.send(arrow, 1);
    advance(2000);
    p.render();
    expect(p.seeks).toEqual([190]);
    p.render().onPress();
    advance(2000);
    expect(p.seeks).toEqual([190, 280]);
  });
}

// The ramp is the same while grabbed: past 500 ms each tick adds two steps.
for (const host of tvHosts) {
  test(host + ' grabbed hold accelerates and waits for Select', () => {
    const p = player(host);
    p.render().onPress();
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    p.send(arrow, 0);
    if (host !== 'tvOS') advance(320);
    if (host === 'Android TV' || host === 'Fire OS') p.send(arrow, 0, 1);
    p.holdFor(arrow, 600);
    expect(p.position()).toBe(280);
    p.send(arrow, 1);
    advance(2000);
    expect([p.position(), p.seeks]).toEqual([280, []]);
    p.render().onPress();
    advance(2000);
    expect(p.seeks).toEqual([280]);
  });
}

// Home in either event order. An ordinary preview is the restart position; a
// grabbed one is dropped and the watch returns where playback was.
for (const mode of modes) {
  for (const paused of [true, false]) {
    for (const [host, order] of [
      ['Android TV', 'remote first'], ['Android TV', 'app first'], ['Fire OS', 'remote first'], ['Fire OS', 'app first'],
      ['tvOS', 'blur first'],
    ] as const) {
      test(host + ' ' + mode + ' hold then Home, ' + order + ', paused=' + paused, () => {
        const { p, w } = watchPlayer(host, 100, paused);
        holdInMode(p, host, mode, host !== 'tvOS');
        if (order === 'blur first') {
          p.render().onBlur();
          p.background();
          w.home();
        } else if (order === 'remote first') {
          p.background();
          w.home();
        } else {
          w.home();
          p.background();
        }
        p.teardown();
        const queued = mode === 'ordinary' && order === 'blur first' ? [190] : [];
        expect([p.seeks, w.commands]).toEqual([queued, []]);
        expect(w.back()).toEqual({ position: mode === 'ordinary' ? 190 : 100, paused });
        advance(2000);
        w.renderSession();
        expect([p.seeks, w.commands]).toEqual([queued, []]);
      });
    }
  }
}

// On a channel a hold that ran to the oldest moment is not a choice: a lost release would drop the viewer
// half an hour behind live. It stands there for Select and goes back by itself.
test('a live hold that ran to the oldest moment waits for Select and then goes back', () => {
  for (const select of [false, true]) {
    const p = player('tvOS', 9000, false, { start: 100, position: 200, edge: 900 });
    p.send('longLeft', 0);
    advance(3000);
    expect(p.position()).toBe(0);
    p.send('longLeft', 1);
    advance(2000);
    expect(p.seeks).toEqual([]);
    if (select) p.render().onPress();
    advance(12_000);
    expect(p.seeks).toEqual(select ? [100] : []);
    if (!select) expect(p.position()).toBe(100);
    p.unmount();
  }
});

test('a live hold whose release never came does not move the picture when focus leaves', () => {
  const p = player('tvOS', 9000, false, { start: 100, position: 200, edge: 900 });
  p.send('longLeft', 0);
  advance(5000);
  p.render().onBlur();
  advance(12_000);
  expect(p.seeks).toEqual([]);
});

test('Select twice without a move lets go of the timeline', () => {
  const p = player('tvOS', 9000, false, { start: 100, position: 200, edge: 900 });
  p.render().onPress();
  advance(4000);
  p.render().onPress();
  advance(2000);
  expect(p.seeks).toEqual([]);
});

// A live preview commits in the window that painted it, grabbed or not.
for (const mode of modes) {
  test('tvOS ' + mode + ' live hold commits in the window of its last step', () => {
    const window = { start: 100, position: 200, edge: 900 };
    const p = player('tvOS', 9000, false, window);
    holdInMode(p, 'tvOS', mode);
    window.start = 102;
    p.render();
    p.send('longRight', 1);
    advance(2000);
    if (mode === 'grabbed') {
      expect(p.seeks).toEqual([]);
      p.render().onPress();
    }
    expect(p.seeks).toEqual([290]);
  });
}

// A committed TV timeline target is the place Home restarts at from the moment it is committed until a
// report shows the player there, a newer seek replaces it or the source changes, whatever has been shown.
// Apple TV goes inactive first and can be suspended after the seek is sent but before its first picture.
// A report from before the seek (at the old place, or playing on from it) does not replace it.
for (const host of tvHosts) {
  for (const paused of [true, false]) {
    for (const [report, delays] of [['none', [0, 50, 100, 200, 700]], ['old', [700]], ['shown', [700]]] as const) {
      for (const delay of delays) {
        for (const blur of host === 'tvOS' ? [false, true] : [false]) {
          test(host + ' ordinary hold, Home ' + delay + ' ms after release, after the seek, report ' + report +
            (blur ? ', blur' : '') + ', paused=' + paused, () => {
            const { p, w } = watchPlayer(host, 100, paused);
            const arrow = holdInMode(p, host, 'ordinary');
            p.send(arrow, 1);
            advance(delay);
            if (blur) p.render().onBlur();
            if (host === 'tvOS') {
              p.background();
              w.change('inactive');
              w.renderSession();
            }
            advance(800);
            w.renderSession();
            expect(w.commands).toEqual([190]);
            let restart = 190;
            if (report === 'old') w.report(paused ? 100 : 101);
            if (report === 'shown') {
              w.report(190);
              advance(1000);
              restart = paused ? 190 : 191;
              w.report(restart);
            }
            if (host !== 'tvOS') p.background();
            w.home();
            expect(w.back()).toEqual({ position: restart, paused });
            advance(2000);
            w.renderSession();
            expect([p.seeks, w.commands]).toEqual([[190], [190]]);
          });
        }
      }
    }
  }
}

for (const host of tvHosts) {
  for (const paused of [true, false]) {
    test(host + ' grabbed hold sent by Select restarts there at Home before a report, paused=' + paused, () => {
      const { p, w } = watchPlayer(host, 100, paused);
      const arrow = holdInMode(p, host, 'grabbed');
      p.send(arrow, 1);
      p.render().onPress();
      advance(800);
      w.renderSession();
      p.background();
      w.home();
      expect([w.commands, w.back()]).toEqual([[190], { position: 190, paused }]);
    });

    test(host + ' a second sent step before any report is the restart place, paused=' + paused, () => {
      const { p, w } = watchPlayer(host, 100, paused);
      const arrow = holdInMode(p, host, 'ordinary');
      p.send(arrow, 1);
      advance(800);
      w.renderSession();
      if (host !== 'tvOS') p.send('right', 0);
      p.send('right', 1);
      advance(800);
      w.renderSession();
      p.background();
      w.home();
      // The step is taken from the last place the player reported once the released target has expired.
      expect(w.commands).toHaveLength(2);
      expect(w.back()).toEqual({ position: w.commands[1], paused });
    });

    test(host + ' a replaced source after the sent step keeps its own place, paused=' + paused, () => {
      const { p, w } = watchPlayer(host, 100, paused);
      const arrow = holdInMode(p, host, 'ordinary');
      p.send(arrow, 1);
      advance(800);
      w.renderSession();
      w.replace('source');
      p.background();
      w.home();
      expect([w.commands, w.back().position]).toEqual([[190], 100]);
    });
  }
}

for (const host of tvHosts) {
  test(host + ' a target sent where playback was is released by its own report', () => {
    const { p, w } = watchPlayer(host, 100, false);
    p.render().onPress();
    p.send('right', 1);
    for (let back = 0; back < 6; back++) p.send('left', 1);
    p.render().onPress();
    advance(800);
    w.renderSession();
    expect(w.commands).toEqual([100]);
    w.report(100.4);
    advance(30000);
    w.report(130);
    p.background();
    w.home();
    expect(w.back()).toEqual({ position: 130, paused: false });
  });

  for (const paused of [true, false]) {
    test(host + ' a report of an earlier sent step keeps the newer one, paused=' + paused, () => {
      const { p, w } = watchPlayer(host, 100, paused);
      const arrow = holdInMode(p, host, 'ordinary');
      p.send(arrow, 1);
      advance(800);
      w.renderSession();
      if (host !== 'tvOS') p.send('right', 0);
      p.send('right', 1);
      advance(800);
      w.renderSession();
      const [first, second] = w.commands;
      w.report(first);
      p.background();
      w.home();
      expect([w.commands.length, w.back()]).toEqual([2, { position: second, paused }]);
    });
  }
}

// An ordinary hold from 100 released and sent (190), before the player has reported it.
function sentHold(host: string, paused: boolean, programme?: 'live' | 'catchUp') {
  const { p, w } = watchPlayer(host, 100, paused, programme);
  const arrow = holdInMode(p, host, 'ordinary');
  p.send(arrow, 1);
  advance(800);
  w.renderSession();
  return { p, w, arrow };
}
const lastCommandId = (w: ReturnType<typeof watch>, type: string) =>
  (w.trace.filter(entry => (entry as { type?: string }).type === type).at(-1) as { id: number }).id;

for (const host of tvHosts) {
  for (const paused of [true, false]) {
    // The kept pause state is the viewer's latest explicit Play or Pause, also when a newer queued step wins.
    for (const newer of [false, true]) {
      test(host + ' Play or Pause after the sent step is kept for Home' + (newer ? ', newer step queued' : '') + ', paused=' + paused, () => {
        const { p, w } = sentHold(host, paused);
        w.session.chrome.send({ type: paused ? 'play' : 'pause' });
        w.renderSession();
        if (newer) {
          if (host !== 'tvOS') p.send('right', 0);
          p.send('right', 1);
          p.render().onBlur();
        }
        p.background();
        w.home();
        const back = w.back();
        expect(back.paused).toBe(!paused);
        if (!newer) expect(back.position).toBe(190);
      });
    }

    // A kept target ends when its seek ends, whatever the outcome.
    test(host + ' a refused sent step is not the Home place, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.renderSession().view.onCommand!({ id: lastCommandId(w, 'seek'), ok: false });
      w.home();
      expect(w.back().position).toBe(100);
    });

    test(host + ' a refusal of an older command keeps the sent step, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.renderSession().view.onCommand!({ id: lastCommandId(w, 'seek') - 1, ok: false });
      w.home();
      expect(w.back()).toEqual({ position: 190, paused });
    });

    // The players give up an unanswered seek after 10 s and report the place playback carried on from.
    test(host + ' an abandoned sent step is not the Home place, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.report(190, true, paused, 190);
      advance(10000);
      w.report(paused ? 100 : 110);
      advance(1500);
      w.report(paused ? 100 : 111.5);
      w.home();
      expect(w.back().position).toBe(paused ? 100 : 111.5);
    });

    test(host + ' a sent step still under way is the Home place, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.report(190, true, paused, 190);
      advance(8000);
      w.report(190, true, paused, 190);
      w.home();
      expect(w.back()).toEqual({ position: 190, paused });
    });

    test(host + ' a sent step with no report is the Home place until the players give up, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      advance(9000);
      w.renderSession();
      w.home();
      expect(w.back()).toEqual({ position: 190, paused });
    });

    test(host + ' the player taking the sent step is not its end, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.renderSession().view.onCommand!({ id: lastCommandId(w, 'seek'), ok: true });
      w.report(paused ? 100 : 100.5);
      w.home();
      expect(w.back()).toEqual({ position: 190, paused });
    });

    test(host + ' a sent step with no report at all ends after the players give up, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      advance(13000);
      w.renderSession();
      w.home();
      expect(w.back().position).toBe(100);
    });

    test(host + ' a later seek from other controls replaces the sent step, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.session.chrome.send({ type: 'seek', seconds: 500 });
      advance(800);
      w.renderSession();
      w.home();
      expect(w.back().position).toBe(100);
    });

    for (const replaced of ['source', 'session'] as const) test(host + ' a step sent on a replaced ' + replaced + ' starts its own record, paused=' + paused, () => {
      const { p, w } = sentHold(host, paused);
      w.replace(replaced);
      p.props.timelineOwner = w.renderSession().chrome.timeline!;
      w.report(110);
      p.props.view.position = 110;
      p.render();
      advance(5000);
      p.render().onFocus();
      if (host !== 'tvOS') p.send('left', 0);
      p.send('left', 1);
      advance(800);
      w.renderSession();
      const target = w.commands.at(-1)!;
      w.report(110);
      p.background();
      w.home();
      expect([target, w.back()]).toEqual([105, { position: 105, paused }]);
    });
  }

  for (const programme of ['live', 'catchUp'] as const) {
    test(host + ' ' + programme + ' sent step before a report follows main at Home', async () => {
      const { p, w } = watchPlayer(host, 200, true, programme);
      if (host !== 'tvOS') p.send('right', 0);
      expect(p.send('right', 1)).toBe(130);
      advance(800);
      w.renderSession();
      expect(w.commands).toEqual([230]);
      p.background();
      w.home();
      const { position } = w.back();
      await Promise.resolve();
      expect(position).toBe(200);
    });
  }
}

// The pause state at Home is the viewer's latest intent, kept apart from the target: an explicit Play or Pause, or
// the player's own report of playing or paused. Ending a target never ends that intent.
for (const host of tvHosts) {
  const step = (p: ReturnType<typeof player>, w: ReturnType<typeof watch>) => {
    if (host !== 'tvOS') p.send('right', 0);
    p.send('right', 1);
    advance(800);
    w.renderSession();
  };
  for (const paused of [true, false]) {
    test(host + ' a second sent step keeps the latest Play or Pause, paused=' + paused, () => {
      const { p, w } = sentHold(host, paused);
      w.report(100);
      w.session.chrome.send({ type: paused ? 'play' : 'pause' });
      step(p, w);
      p.background();
      w.home();
      expect(w.commands).toHaveLength(2);
      expect(w.back()).toEqual({ position: w.commands[1], paused: !paused });
    });

    test(host + ' a refusal of the first step after a second one keeps the second, paused=' + paused, () => {
      const { p, w } = sentHold(host, paused);
      const first = lastCommandId(w, 'seek');
      step(p, w);
      expect(lastCommandId(w, 'seek')).toBeGreaterThan(first);
      w.renderSession().view.onCommand!({ id: first, ok: false });
      p.background();
      w.home();
      expect(w.back()).toEqual({ position: w.commands[1], paused });
    });

    test(host + ' a sent step the player still reports under way after 11 s is the Home place, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      for (let at = 0; at < 12000; at += 1000) {
        w.report(100, true, paused, 190);
        advance(1000);
      }
      w.report(100, true, paused, 190);
      w.home();
      expect(w.back()).toEqual({ position: 190, paused });
    });

    test(host + ' a new step after a silent expiry does not inherit the old one, paused=' + paused, () => {
      const { p, w } = sentHold(host, paused);
      advance(13000);
      w.renderSession();
      p.props.view.position = 100;
      p.render().onFocus();
      step(p, w);
      const target = w.commands.at(-1)!;
      expect(w.commands).toHaveLength(2);
      // Nearer the new target than where it left (100), not nearer than the expired 190.
      const shown = target + (190 - target) * 0.6;
      expect(Math.abs(shown - target) < Math.abs(shown - 100) && Math.abs(shown - target) >= Math.abs(shown - 190)).toBe(true);
      w.report(shown);
      p.background();
      w.home();
      expect(w.back().position).toBe(shown);
    });

    test(host + ' a refused step keeps the pause state, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.renderSession().view.onCommand!({ id: lastCommandId(w, 'seek'), ok: false });
      w.home();
      expect(w.back()).toEqual({ position: 100, paused });
    });

    test(host + ' an expired step keeps the pause state, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      advance(13000);
      w.renderSession();
      w.home();
      expect(w.back()).toEqual({ position: 100, paused });
    });

    test(host + ' Play or Pause from the player itself after the sent step is kept for Home, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.report(100, false, !paused);
      w.report(100, true, !paused, 190);
      w.home();
      expect(w.back()).toEqual({ position: 190, paused: !paused });
    });

    for (const homeQueued of [false, true]) test(host + ' Play or Pause while the step waits in the queue is kept for Home' + (homeQueued ? ', Home before it is sent' : '') + ', paused=' + paused, () => {
      const { p, w } = watchPlayer(host, 100, paused);
      const arrow = holdInMode(p, host, 'ordinary');
      p.send(arrow, 1);
      let waited = 0;
      while (!p.seeks.length && waited < 2000) { advance(10); waited += 10; }
      w.renderSession();
      expect(w.commands).toEqual([]);
      w.session.chrome.send({ type: paused ? 'play' : 'pause' });
      if (!homeQueued) {
        advance(200);
        w.renderSession();
        expect(w.commands).toEqual([190]);
      }
      p.background();
      w.home();
      expect(w.back()).toEqual({ position: 190, paused: !paused });
    });
  }
}

// A give-up after reports of the step under way, a report from before an explicit Play or Pause (a stated limit),
// and a presented report ending an ended target's record.
for (const host of tvHosts) {
  for (const paused of [true, false]) {
    // The player reports the target under way for 9 s, gives up at 10 s and plays on: Home restores where it is.
    test(host + ' a give-up after reports of the step under way restores the reported place, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      for (let at = 0; at <= 9000; at += 1000) {
        w.report(100, true, paused, 190);
        advance(1000);
      }
      let place = 110;
      w.report(place, false, paused);
      for (let at = 10000; at < 15000; at += 1000) {
        advance(1000);
        if (!paused) place += 1;
        w.report(place, false, paused);
      }
      w.home();
      expect(w.back()).toEqual({ position: place, paused });
    });

    // Stated limit: a report from before an explicit Play or Pause took effect wins until the player's next report
    // (on Apple TV the report right after every Play or Pause from the app is such a report). Home in between restores
    // the earlier state; the next report settles it.
    for (const shape of ['sent', 'queued, Home before it is sent'] as const) {
      for (const settled of [false, true]) {
        test(host + ' limit: a report from before an explicit ' + (paused ? 'Play' : 'Pause') + ' wins until the next report, ' + shape +
            (settled ? ', next report' : ', Home before it'), () => {
          const { p, w } = watchPlayer(host, 100, paused);
          const arrow = holdInMode(p, host, 'ordinary');
          p.send(arrow, 1);
          if (shape === 'sent') {
            advance(800);
            w.renderSession();
            expect(w.commands).toEqual([190]);
          } else {
            let waited = 0;
            while (!p.seeks.length && waited < 2000) { advance(10); waited += 10; }
            w.renderSession();
            expect(w.commands).toEqual([]);
          }
          w.session.chrome.send({ type: paused ? 'play' : 'pause' });
          w.renderSession();
          w.report(paused ? 100 : 100.25, false, paused);
          if (settled) w.report(100.25, true, !paused, shape === 'sent' ? 190 : null);
          if (settled) w.report(paused ? 100.5 : 100.25, false, !paused, shape === 'sent' ? 190 : null);
          p.background();
          w.home();
          expect(w.back()).toEqual({ position: 190, paused: settled ? !paused : paused });
        });
      }
    }

    // Once a picture is presented again, an ended target's record is gone: Home follows main.
    test(host + ' a presented report after a refused step clears it, paused=' + paused, () => {
      const { w } = sentHold(host, paused);
      w.renderSession().view.onCommand!({ id: lastCommandId(w, 'seek'), ok: false });
      w.report(100, false, paused);
      w.report(100, true, paused);
      w.home();
      expect(w.back()).toEqual({ position: 100, paused: false });
    });
  }
}

// A new title starts with no pause intent: the last one's does not carry into a Home before its first report.
test('Apple TV a new title does not take the last one\'s pause intent at Home', () => {
  const w = watch(100, true);
  w.replace('title');
  w.session.chrome.send({ type: 'seek', seconds: 624 });
  w.renderSession();
  w.home();
  expect(w.back()).toEqual({ position: 624, paused: false });
});

// Phones keep main's checkpoint: no kept target.
for (const paused of [true, false]) {
  test('iPhone sent seek before a report keeps main\'s checkpoint, paused=' + paused, () => {
    Platform.isTV = false;
    try {
      const w = watch(100, true);
      w.session.chrome.send({ type: 'seek', seconds: 190 });
      advance(90);
      w.renderSession();
      if (!paused) w.session.chrome.send({ type: 'play' });
      w.home();
      expect(w.back()).toEqual({ position: 100, paused: false });
    } finally {
      Platform.isTV = true;
    }
  });
}

// Rows back to back on one player. A seek is reported where it was sent before the next row.
function land(p: ReturnType<typeof player>, w: ReturnType<typeof watch>) {
  w.renderSession();
  const reached = p.seeks.at(-1);
  if (reached !== undefined) {
    w.report(reached);
    p.props.view.position = reached;
  }
  p.render();
}

for (const host of tvHosts) {
  test(host + ' rows back to back match the rows run alone', () => {
    const { p, w } = watchPlayer(host, 100, true);
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    // Ordinary hold, release: one seek after the settle.
    freshHold(p, host, arrow);
    p.send(arrow, 1);
    advance(1000);
    land(p, w);
    expect(p.seeks).toEqual([190]);
    // Hold, Select while the key is down: one seek, the hold ends.
    freshHold(p, host, arrow);
    p.render().onPress();
    advance(500);
    p.send(arrow, 1);
    advance(1000);
    land(p, w);
    expect(p.seeks).toEqual([190, 280]);
    // Select grabs, hold, release: no seek until Select.
    p.render().onPress();
    freshHold(p, host, arrow);
    p.send(arrow, 1);
    advance(2000);
    expect([p.position(), p.seeks]).toEqual([370, [190, 280]]);
    p.render().onPress();
    advance(1000);
    land(p, w);
    expect(p.seeks).toEqual([190, 280, 370]);
    // Ordinary hold, Home: back at the preview.
    freshHold(p, host, arrow);
    p.background();
    w.home();
    expect(w.back()).toEqual({ position: 460, paused: true });
    p.send(arrow, 1);
    // A new session after the return; grabbed hold, Home: back where playback was.
    p.props.timelineOwner = w.renderSession().chrome.timeline!;
    w.report(460);
    p.props.view.position = 460;
    p.render().onFocus();
    p.render().onPress();
    freshHold(p, host, arrow);
    expect(p.position()).toBe(550);
    p.background();
    w.home();
    expect([w.back('third'), p.seeks]).toEqual([{ position: 460, paused: true }, [190, 280, 370]]);
  });

  // Select inside the settle after an ordinary release commits that preview instead of grabbing,
  // so each later row is one step off: the next "grabbed" hold is ordinary and seeks on release, its
  // Select grabs, and the next "ordinary" hold is grabbed, so Home goes back where playback was.
  test(host + ' Select inside the settle after a release commits the preview, not a grab', () => {
    const { p, w } = watchPlayer(host, 100, true);
    const arrow = host === 'tvOS' ? 'longRight' : 'right';
    freshHold(p, host, arrow);
    p.send(arrow, 1);
    advance(300);
    p.render().onPress();
    expect(p.seeks).toEqual([190]);
    advance(1000);
    land(p, w);
    freshHold(p, host, arrow);
    p.send(arrow, 1);
    advance(1000);
    land(p, w);
    expect(p.seeks).toEqual([190, 280]);
    p.render().onPress();
    advance(1000);
    expect(p.seeks).toEqual([190, 280]);
    freshHold(p, host, arrow);
    expect(p.position()).toBe(370);
    p.background();
    w.home();
    expect(w.back()).toEqual({ position: 280, paused: true });
  });
}

test('native controls: React sees the first picture move, so the slow-start card can end, then the clock stays native', () => {
  let now = 1_000_000;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  nativeWatch = true;
  try {
    const { report, renderSession } = watch(0, false);
    const shown = () => renderSession().chrome.snapshot?.position;
    const tick = (position: number) => { now += 1_100; report(position); return shown(); };
    report(0, true);
    expect(tick(0)).toBe(0);
    expect(tick(1.1)).toBe(1.1);
    expect(tick(2.2)).toBe(1.1);
    expect(tick(3.3)).toBe(1.1);
  } finally {
    nativeWatch = false;
    clock.mockRestore();
  }
});
