// NODE_ENV=production bun --cpu-prof tools/perf/sports-opening.ts
// Measures bounded batches of the real renderer via SSR with native modules stubbed.
// The first batch is a first-card proxy. Times exclude layout, effects, frame waits and native commits.
import { mock } from 'bun:test';
// @ts-expect-error React Native Web has no declarations.
const native = await import('react-native-web');
mock.module('react-native', () => ({ ...native, TVFocusGuideView: native.View, TVTextScrollView: native.ScrollView, TVEventControl: {}, TVEventHandler: {}, useTVEventHandler: () => {}, useWindowDimensions: () => ({ width: 390, height: 780, fontScale: 1, scale: 1 }) }));
Object.assign(globalThis, { __DEV__: true });
const nothing = () => {};
mock.module('expo-asset', () => ({ Asset: {} }));
mock.module('expo-font', () => ({}));
mock.module('react-native-reanimated', () => ({
  default: native.Animated, cubicBezier: nothing, Easing: { bezier: nothing, cubicBezier: nothing, out: nothing },
  useSharedValue: (value: unknown) => ({ value }), useAnimatedStyle: nothing, useReducedMotion: nothing, useAnimatedProps: nothing, useAnimatedReaction: nothing,
  withTiming: nothing, withDelay: nothing, withRepeat: nothing, withSpring: nothing, cancelAnimation: nothing,
  useAnimatedRef: nothing, useEvent: nothing, makeMutable: (value: unknown) => ({ value }), setNativeProps: nothing,
  runOnJS: nothing, scrollTo: nothing, useAnimatedScrollHandler: nothing, useDerivedValue: nothing, useFrameCallback: nothing,
  FadeInLeft: {}, FadeOutLeft: {}, FadeInRight: {}, FadeOutRight: {}, LinearTransition: {}, ReduceMotion: {}, steps: nothing,
}));
mock.module("react-native-svg", () => ({ default: native.View, Svg: native.View, Path: native.View, G: native.View, Circle: native.View, Defs: native.View, LinearGradient: native.View, Stop: native.View, Rect: native.View, Line: native.View, Polygon: native.View, Text: native.Text, ClipPath: native.View, Ellipse: native.View, RadialGradient: native.View }));
mock.module("expo-image", () => ({ Image: native.Image }));

mock.module("@react-native-masked-view/masked-view", () => ({ default: native.View }));

mock.module("expo-blur", () => ({ BlurView: native.View }));
mock.module("expo-linear-gradient", () => ({ LinearGradient: native.View }));


const react = await import("react");
const { createElement: h } = react;
mock.module("react", () => ({ ...react, useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
// @ts-expect-error react-dom/server has no declarations in this workspace.
const { renderToString } = await import('react-dom/server');
const { VelaProvider } = await import('@vela/core/react');
const { resolveDocument, fill } = await import('../../packages/skin/src/resolve');
const { resolveScreenForView } = await import('../../packages/skin/src/resolve/screen');
const { SkinNodeFor } = await import('../../packages/skin/src/render');
const { TrackedHost } = await import('../../packages/skin/src/host');
const { createScreenBlockRuntime, ScreenBlockRuntimeProvider } = await import('../../packages/skin/src/blocks');
const { FIRST_SECTIONS } = await import('../../packages/skin/src/blocks/layout-math');
const { screenRoot } = await import('../../packages/skin/src/screen/items');
const { sectionVisibility } = await import('../../packages/skin/src/screen/transition');
const { cinematicDoc } = await import('@vela/protocol/fixtures/skins/cinematic');
const dir = new URL('../../packages/protocol/fixtures/screens/sports/', import.meta.url);
const document = await Bun.file(new URL('index.json', dir)).json();
const { sources, records } = await Bun.file(new URL('data-sample.json', dir)).json();
const { width, height } = { width: 390, height: 780 };
const viewport = { width, height, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
const pool = { get: (key: string) => records[key], subscribeKeys: () => () => {} };
const ctx = screenRoot({ href: '', key: 'sports', params: {}, sources, pending: {}, errors: {}, load: 'ready', rev: 1 }, pool.get, {}, pool);
const host = {
  viewport, doc: resolveDocument(cinematicDoc, width), image: () => undefined, dispatch() {},
  env: { route: 'screen', width, height, small: true, still: true, flags: [], load: 'ready' },
} as unknown as import('../../packages/skin/src/host').SkinHost;
const runtime = createScreenBlockRuntime((node, at) => h(SkinNodeFor, { node: node as never, ctx: at }), { presentation: 'section' });
const vela = { screens: { records: pool } } as unknown as import('@vela/core').Vela;
const start = performance.now();
const resolved = resolveScreenForView(document, { width, height, tv: false }, cinematicDoc);
const compiled = performance.now() - start;
const reuseStart = performance.now();
if (resolveScreenForView(document, { width, height, tv: false }, cinematicDoc) !== resolved) throw Error('compiled tree was not reused');
const reused = performance.now() - reuseStart;
if (resolved.tree.kind !== 'sections') throw Error('expected sections');
const root = resolved.tree;
const visible = root.children.filter(node => sectionVisibility(node, ctx, host.env, undefined) === 'shown');
const name = (node: typeof root.children[number]) => fill(node.id ?? node.testId, ctx, host.env) || `section-${root.children.indexOf(node)}`;
let nodes = 0;
(globalThis as { __velaRenderProbe?: () => void }).__velaRenderProbe = () => { nodes++; };
function draw(children: typeof root.children) {
  nodes = 0;
  const before = performance.now();
  renderToString(h(VelaProvider, { vela }, h(TrackedHost, { host, children:
    h(ScreenBlockRuntimeProvider, { value: runtime }, h(SkinNodeFor, { ctx, node: { ...root, children } })) })));
  return { ms: performance.now() - before, nodes: nodes - 1 };
}

const rounds = Number(process.env.VELA_PERF_ROUNDS ?? 150);
interface Sample {
  first: number;
  longest: number;
  total: number;
  firstNodes: number;
  totalNodes: number;
}
const samples: Sample[] = [];
for (let i = 0; i <= rounds; i++) {
  const batches = [draw(visible.slice(0, FIRST_SECTIONS)), ...visible.slice(FIRST_SECTIONS).map(child => draw([child]))];
  if (i) samples.push({
    first: batches[0]!.ms, longest: Math.max(...batches.map(batch => batch.ms)),
    total: batches.reduce((total, batch) => total + batch.ms, 0), firstNodes: batches[0]!.nodes,
    totalNodes: batches.reduce((total, batch) => total + batch.nodes, 0),
  });
}
const median = (key: keyof Sample) => samples.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
console.log({ compiled, reused, ...Object.fromEntries(Object.keys(samples[0]!).map(key => [key, median(key as keyof Sample)])) });

// Count compiled accessor invocations separately so instrumentation does not affect timings.
let holes = 0;
const seen = new WeakSet<object>();
function instrument(value: object) {
  if (seen.has(value)) return;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'function' && (Array.isArray(value) || /^(read|valueHole|data|from)$/.test(key))) {
      (value as Record<string, unknown>)[key] = (...args: unknown[]) => { holes++; return child(...args); };
    } else if (child && typeof child === 'object') instrument(child);
  }
}
instrument(root);
console.table(visible.map(child => {
  holes = 0;
  const { nodes } = draw([child]);
  return { section: name(child), nodes, holes };
}));
