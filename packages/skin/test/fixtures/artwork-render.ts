import { expect, mock, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { RNode } from '../../src/resolve';
import type { Ctx, Env } from '../../src/vocabulary';

// Keep hook state across draws. The picture's type and key identify it in its React slot.
let slots: unknown[] = [];
let cursor = 0;
const effects: (() => void)[] = [];
let needsRender = false;
function ref<T>(value: T) {
  return (slots[cursor++] ??= { current: value }) as { current: T };
}
function memo<T>(make: () => T, deps: readonly unknown[]) {
  const slot = ref<{ value: T; deps: readonly unknown[] } | undefined>(undefined);
  if (!slot.current || deps.some((dep, i) => dep !== slot.current!.deps[i])) slot.current = { value: make(), deps };
  return slot.current.value;
}
const react = { ...await import('react') };
mock.module('react', () => ({
  ...react, use: () => 0, useContext: () => undefined, useMemo: memo, useRef: ref,
  useLayoutEffect(run: () => void | (() => void), deps: readonly unknown[]) {
    const slot = ref<(() => void) | void>(undefined);
    memo(() => effects.push(() => { slot.current?.(); slot.current = run(); }), deps);
  },
  useState<T>(initial: T) {
    const slot = ref(initial);
    return [slot.current, (value: T | ((previous: T) => T)) => {
      const next = typeof value === 'function' ? (value as (previous: T) => T)(slot.current) : value;
      if (next !== slot.current) {
        slot.current = next;
        needsRender = true;
      }
    }];
  },
}));
// @ts-expect-error React Native Web does not ship declarations.
const native = await import('react-native-web');
mock.module('react-native', () => native);
mock.module('react-native-reanimated', () => ({ default: { Text: 'AnimatedText' }, cubicBezier: () => {} }));
mock.module('react-native-svg', () => ({ default: 'Svg', Path: 'Path' }));
mock.module('expo-image', () => ({ Image: 'Image' }));
mock.module('../../src/widgets/common/backdrop-image', () => ({ BackdropImage: 'BackdropImage' }));
mock.module('../../src/host', () => ({ useHost: () => host, WidgetInteractionContext: {} }));
mock.module('../../src/render-shared', () => ({
  // These leaf dependencies are unused by the image fixture.
  CompactHeroCopy: {}, FullWidthSection: {}, GroupReporter: {}, Measuring: {}, PaintBoundary: {},
  ShellHeader: {}, SurfaceSlots: {}, a11yProps() {}, filled() {}, focusLook() {}, readsActivity() {},
  stableRadiusFor() {}, textTranslation() {}, translatedBox() {}, web: true,
  frameFor: () => 'Frame',
  rowsFor: () => ({}),
  split: () => ({ own: {}, inherited: {} }),
  boxTranslation: () => () => ({ style: { width: 120, height: 180 }, fx: { contentFit: 'cover' } }),
  shrinkFor: (style: unknown) => style,
  useGroupLook: () => undefined,
  useChangeMotion: () => undefined,
  IDLE: {},
  Direction: {}, Inherited: {}, InstantContent: {}, PointerInheritance: {}, PressLabelContent: {},
}));
mock.module('../../src/text-inheritance', () => ({ inheritText: () => ({}) }));
mock.module('../../src/widgets', () => ({ WIDGETS: {} }));
mock.module('../../src/fitted-title', () => ({ FittedTitle: () => null }));
mock.module('../../src/profile-menu/text-layout', () => ({ LargeProfileMenuText: {} }));
mock.module('../../src/widgets/common/viewer-avatar', () => ({ ViewerAvatar: () => null }));
mock.module('../../src/summary', () => ({ ExpandableSummary: () => null }));
mock.module('../../src/background-paint', () => ({ paintBackground: () => null }));
mock.module('../../src/focus-ring', () => ({ InsetFocusRing: () => null }));
mock.module('../../src/route-focus', () => ({ useRouteFocusContext: () => null }));

mock.module('../../src/fonts', () => ({ faceRevision: () => 0, fontFace: () => undefined }));

mock.module('../../src/widgets/search/paint', () => ({ profileSearchImage: () => undefined }));
mock.module('../../src/home-poster', () => ({ PosterRadius: {} }));
mock.module('../../src/episode-navigation', () => ({ EpisodeNavigation: {} }));

const host = { tileArtwork: undefined as { View: string } | undefined, env: { route: 'library' } as Env, image: (uri: string) => ({ uri }) };
const { ImageNode } = await import('../../src/render-leaf');
const { convertNode } = await import('../../src/resolve');
const { resolveUi } = await import('../../src/resolve/ui');
const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
const node = convertNode({ type: 'image', src: 'first.jpg' }, {
  doc: cinematicDoc, ui: resolveUi(cinematicDoc.ui), width: 1920, strings: {}, count: 0, unsupported: new Set(),
});
if (node.kind !== 'image') throw new Error('Expected an image node');

type Picture = ReactElement<{ source: { uri: string }; onError(event: { error: string }): void }>;
type ImageFrame = ReactElement<{ style: { width: number; height: number }; children: Picture | null }>;
function draw(image: Extract<RNode, { kind: 'image' }>, ctx: Ctx = { index: 0 }): ImageFrame {
  let frame: ImageFrame;
  do {
    cursor = 0;
    needsRender = false;
    frame = ImageNode({ node: image, ctx, renderNode: () => null }) as ImageFrame;
    effects.splice(0).forEach(effect => effect());
  } while (needsRender);
  return frame;
}

test('URL changes keep the image in the same React slot and stale errors leave the new source in place', () => {
  slots = [];
  const first = draw(node).props.children!;
  const updated = { ...node, src: 'second.jpg' };
  const second = draw(updated).props.children!;
  expect(second.type).toBe(first.type);
  expect(second.key).toBe(first.key);
  expect(second.props.source.uri).toBe('second.jpg');

  first.props.onError({ error: 'old request failed' });
  second.props.onError({ error: 'Failed to load image from url: first.jpg' });
  expect(draw(updated).props.children?.props.source.uri).toBe('second.jpg');
});

test('failed artwork without an explicit fallback keeps the same empty frame as a missing source', () => {
  slots = [];
  const loaded = draw(node);
  loaded.props.children!.props.onError({ error: 'current request failed' });
  const failed = draw(node);
  const absent = draw({ ...node, src: '' });
  expect(failed.type).toBe(loaded.type);
  expect(failed.props.style).toEqual({ width: 120, height: 180 });
  expect(failed.props.style).toEqual(absent.props.style);
  expect(failed.props.children).toBeNull();
  expect(absent.props.children).toBeNull();
});

test('recycled Android tiles ignore errors naming their previous URL', () => {
  slots = [];
  host.tileArtwork = { View: 'Tile' };
  host.env.route = 'home';
  type Tile = ReactElement<{ uri: string; onLoadError(event: { nativeEvent: { uri: string } }): void }>;
  const tile = (url: string) => draw({ ...node, src: url }, {
    index: 0, row: {} as NonNullable<Ctx['row']>, card: { poster: url } as NonNullable<Ctx['card']>,
  }) as unknown as Tile;
  try {
    const first = tile('https://test.invalid/first.jpg');
    const second = tile('https://test.invalid/second.jpg');
    expect(second.type).toBe('Tile');
    expect(second.key).toBe(first.key);
    second.props.onLoadError({ nativeEvent: { uri: first.props.uri } });
    expect(tile(second.props.uri).type).toBe('Tile');
    second.props.onLoadError({ nativeEvent: { uri: second.props.uri } });
    expect(tile(second.props.uri).type).toBe('Frame');
  } finally {
    host.tileArtwork = undefined;
    host.env.route = 'library';
  }
});

test('artwork availability keeps its identity across unchanged successful renders', async () => {
  const { useArtworkAvailability } = await import('../../src/use-artwork-failure');
  slots = [];
  const bindings = ['card.poster'];
  const read = (url: string) => {
    let availability: ReturnType<typeof useArtworkAvailability>;
    do {
      cursor = 0;
      needsRender = false;
      availability = useArtworkAvailability(bindings, { index: 0, card: { poster: url } as NonNullable<Ctx['card']> }, host.env);
    } while (needsRender);
    return availability;
  };
  const first = read('first.jpg');
  expect(read('first.jpg')).toBe(first);
  first?.fail('card.poster', 'first.jpg');
  const failed = read('first.jpg');
  expect(failed?.missing('card.poster', 'first.jpg')).toBe(true);
  expect(read('first.jpg')).toBe(failed);
  expect(read('second.jpg')?.missing('card.poster', 'first.jpg')).toBe(false);
});
