// Both desktop shells place their native video at the picture's rectangle, which moves into the Up Next
// inset and back; the Windows WebView2 bridge receives the same bounds the Electron one does.
import { afterEach, expect, test } from 'bun:test';
import type { PlaybackPlan } from '@vela/player-api';
import { setWindowsMediaAccess } from '../src/windows/bridge';
import { createWindowsPlayerHost } from '../src/windows/host';

const saved = ['window', 'document', 'ResizeObserver'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

type Rect = { x: number; y: number; width: number; height: number };
function page(shell: 'electron' | 'windows') {
  const sent: { kind: string; bounds?: object; props?: {
    attachmentKey?: string; earliestEnd?: number; plan?: PlaybackPlan; nativeMedia?: { authorized: string };
  } }[] = [];
  const bridge = { version: 1, postMessage: (message: (typeof sent)[number]) => sent.push(message), addEventListener() {}, removeEventListener() {} };
  const doc = { head: { appendChild() {} }, createElement: () => ({ textContent: '', remove() {} }), addEventListener() {}, removeEventListener() {} };
  const host = shell === 'electron' ? { __VELA_NATIVE_PLAYER__: bridge } : { __VELA_WINDOWS__: { version: 1 }, chrome: { webview: bridge } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...host, devicePixelRatio: 1.5, addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  let resized = () => {};
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} } });
  let rect: Rect = { x: 0, y: 0, width: 1280, height: 720 };
  const style = { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty() {} };
  const node = { style, parentElement: null, closest: () => null, getBoundingClientRect: () => rect } as unknown as HTMLElement;
  const move = (next: Rect) => { rect = next; resized(); };
  const latest = () => sent.filter(message => message.kind === 'bounds').at(-1)?.bounds;
  return { node, sent, move, latest };
}

test('a ready Ether HLS plan arriving before the initial Electron publish mounts the native host', async () => {
  const { node, sent } = page('electron');
  const path = { id: 'remux', transport: 'hls', kind: 'remux', readiness: 'ready', url: 'https://media.example/sessions/current/index.m3u8' };
  const plan = { sessionId: 'session', sourceGeneration: 1, seekGeneration: 1, revision: 2,
    selectedPathId: path.id, paths: [path] } as PlaybackPlan;
  const host = createWindowsPlayerHost(node, {});
  try {
    host.update({ plan });
    await new Promise(resolve => setTimeout(resolve, 0));
    // Electron ignores updates for unknown mounts. The ready URL must arrive on the mount itself.
    expect(sent.filter(message => message.props).map(message => [message.kind, message.props?.plan])).toEqual([['mount', plan]]);
    host.update({ plan: { ...plan, revision: 3 }, sound: { muted: true } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent.filter(message => message.props).map(message => message.kind)).toEqual(['mount', 'update', 'update']);
  } finally {
    host.dispose();
  }
});

test('a replacement Electron plan can mount while earlier HLS authorization is still pending', async () => {
  const { node, sent } = page('electron');
  const origin = 'https://media.example';
  const first = origin + '/sessions/old/index.m3u8';
  const latest = origin + '/sessions/current/index.m3u8';
  const oldAuthorization = Promise.withResolvers<string>();
  const oldRequested = Promise.withResolvers<void>();
  setWindowsMediaAccess({ origin, pathPrefix: '/sessions/', headers: async () => ({ Authorization: 'fixture' }),
    nativeURL: async url => {
      if (url === first) { oldRequested.resolve(); return oldAuthorization.promise; }
      return url;
    } });
  const plan = { sessionId: 'session', sourceGeneration: 1, seekGeneration: 1, revision: 1, selectedPathId: 'remux',
    paths: [{ id: 'remux', transport: 'hls', kind: 'remux', readiness: 'ready', url: first }] } as PlaybackPlan;
  const host = createWindowsPlayerHost(node, { plan });
  try {
    await oldRequested.promise;
    const replacement: PlaybackPlan = { ...plan, sourceGeneration: 2, revision: 2,
      paths: [{ ...plan.paths[0]!, readiness: 'ready', url: latest }] };
    host.update({ plan: replacement });
    await new Promise(resolve => setTimeout(resolve, 0));
    oldAuthorization.resolve(first);
    await new Promise(resolve => setTimeout(resolve, 0));
    const transactions = sent.filter(message => message.props);
    expect(transactions.map(message => [message.kind, message.props?.nativeMedia?.authorized])).toEqual([['mount', latest]]);
  } finally {
    oldAuthorization.resolve(first);
    host.dispose();
    setWindowsMediaAccess(null);
  }
});

test('a native seek names the replacement HLS attachment and the title EOF boundary', () => {
  const { node, sent } = page('windows');
  const path = { id: 'remux', url: 'https://media.example/old.m3u8', timelineOriginSeconds: 0 };
  const plan = { sessionId: 'one', sourceGeneration: 1, seekGeneration: 1, durationSeconds: 9300,
    selectedPathId: path.id, paths: [path] } as PlaybackPlan;
  const host = createWindowsPlayerHost(node, { plan });
  try {
    const first = sent.find(message => message.kind === 'mount')?.props;
    expect(first?.attachmentKey).toBeDefined();
    expect(first?.earliestEnd).toBe(9298);
    host.update({ plan: { ...plan, seekGeneration: 2 } });
    expect(sent.filter(message => message.kind === 'update').at(-1)?.props?.attachmentKey).toBe(first?.attachmentKey);
    const restarted = { ...path, url: 'https://media.example/new.m3u8', timelineOriginSeconds: 28.11 };
    host.update({ plan: { ...plan, seekGeneration: 3, paths: [restarted] as PlaybackPlan['paths'] } });
    const replaced = sent.filter(message => message.kind === 'update').at(-1)?.props;
    expect(replaced?.attachmentKey).toBeDefined();
    expect(replaced?.attachmentKey).not.toBe(first?.attachmentKey);
    expect(replaced?.earliestEnd).toBe(first?.earliestEnd);
  } finally {
    host.dispose();
  }
});

for (const shell of ['electron', 'windows'] as const) {
  test(`the ${shell} bridge receives the picture's bounds at mount, through the inset animation and back, and none after dispose`, async () => {
    const { node, sent, move, latest } = page(shell);
    const host = createWindowsPlayerHost(node, {});
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent.some(message => message.kind === 'mount')).toBe(true);
    expect(latest()).toEqual({ x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1.5 });
    move({ x: 400, y: 100, width: 800, height: 450 });
    expect(latest()).toEqual({ x: 400, y: 100, width: 800, height: 450, scaleFactor: 1.5 });
    move({ x: 860, y: 80, width: 360, height: 202.5 });
    expect(latest()).toEqual({ x: 860, y: 80, width: 360, height: 202.5, scaleFactor: 1.5 });
    move({ x: 0, y: 0, width: 1280, height: 720 });
    expect(latest()).toEqual({ x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1.5 });
    host.dispose();
    const after = sent.length;
    move({ x: 10, y: 10, width: 100, height: 100 });
    expect(sent.slice(after).some(message => message.kind === 'bounds')).toBe(false);
    expect(sent.at(-1)?.kind).toBe('dispose');
  });
}

test('full screen outlives the player, so the next episode stays in it until the viewer leaves', () => {
  const { node } = page('windows');
  let left = 0;
  Object.assign(document, { fullscreenElement: {}, exitFullscreen: async () => { left += 1; } });
  createWindowsPlayerHost(node, {}).dispose();
  createWindowsPlayerHost(node, {}).dispose();
  expect(left).toBe(0);
});
