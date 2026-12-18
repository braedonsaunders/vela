import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';

const preload = await Bun.file(new URL('../preload.js', import.meta.url)).text();

function navigation(top: number, bottom: number, width = 400) {
  const attributes = new Set<string>();
  return {
    getBoundingClientRect: () => ({ top, bottom, width }),
    toggleAttribute(name: string, present: boolean) {
      if (present) attributes.add(name);
      else attributes.delete(name);
    },
    isTopBar: () => attributes.has('data-vela-mac-topbar'),
  };
}

function fixture(pathname: string) {
  const window = new EventTarget();
  const style = { textContent: '' };
  let header: 'visible' | 'hidden' | undefined;
  const document = Object.assign(new EventTarget(), {
    createElement: () => style,
    head: { appendChild() {} },
    fullscreenElement: null as object | null,
    querySelector: (selector: string) => selector === '[data-vela-player-header="visible"]' && header === 'visible' ? {} : null,
    querySelectorAll: () => bars,
    body: {
      classList: {
        contains: (name: string) => classes.has(name),
        toggle(name: string, present: boolean) {
          if (present) classes.add(name);
          else classes.delete(name);
        },
      },
    },
  });
  const classes = new Set<string>();
  const bars: ReturnType<typeof navigation>[] = [];
  const location = { pathname };
  const frames: (() => void)[] = [];
  let mutate = () => {};
  let observerOptions: MutationObserverInit;
  const ipc = new Map<string, (event: object, full: boolean) => void>();
  runInNewContext(preload, {
    require: () => ({
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: { on: (name: string, listener: (event: object, full: boolean) => void) => ipc.set(name, listener), sendSync: () => ({}) },
    }),
    process: { platform: 'darwin' },
    window, document, location, Event,
    MutationObserver: class {
      constructor(callback: () => void) { mutate = callback; }
      observe(_target: object, options: MutationObserverInit) { observerOptions = options; }
    },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
  });
  window.dispatchEvent(new Event('DOMContentLoaded'));
  return {
    classes, bars, document, location, window, mutate, style,
    setHeader(visible: boolean) {
      const mounted = header !== undefined;
      header = visible ? 'visible' : 'hidden';
      if (observerOptions.subtree && (mounted
        ? observerOptions.attributes && observerOptions.attributeFilter?.includes('data-vela-player-header')
        : observerOptions.childList)) mutate();
    },
    setWindowFullscreen: (full: boolean) => ipc.get('vela:fullscreen')!({}, full),
    flush: () => frames.splice(0).forEach(callback => callback()),
    hasStrip: () => classes.has('vela-drag-strip'),
    hasHeaderDrag: () => classes.has('vela-drag-player-header'),
  };
}

test('the fallback strip follows the visible top navigation as it mounts and unmounts', () => {
  const f = fixture('/vela/connect');
  const hidden = navigation(0, 0, 0);
  const dock = navigation(700, 750);
  f.bars.push(hidden, dock);
  f.flush();
  expect(f.hasStrip()).toBe(true);
  expect(hidden.isTopBar()).toBe(false);
  expect(dock.isTopBar()).toBe(false);

  const bar = navigation(0, 60);
  f.bars.push(bar);
  f.mutate();
  f.flush();
  expect(f.hasStrip()).toBe(false);
  expect(bar.isTopBar()).toBe(true);

  f.bars.pop();
  f.mutate();
  f.flush();
  expect(f.hasStrip()).toBe(true);
});

test('windowed playback enables drag on the visible header leaf and marks controls no-drag', () => {
  const f = fixture('/vela/watch/123');
  f.setHeader(true);
  f.flush();
  expect(f.hasHeaderDrag()).toBe(true);
  expect(f.classes.has('vela-nodrag')).toBe(true);
  expect(f.hasStrip()).toBe(false);
  const selector = 'body.vela-drag-player-header:not(.vela-fullscreen) [data-vela-player-header="visible"]';
  const rules = f.style.textContent.split('}').map(rule => rule.trim());
  const drag = rules.filter(rule => rule.includes(selector) && rule.includes('-webkit-app-region: drag;'));
  expect(drag).toHaveLength(1);
  expect(drag[0]).toContain(`${selector}::before`);
  expect(rules.some(rule => rule.includes(`${selector}) :is(button, input, select, a, [role], [tabindex])`)
    && rule.includes('-webkit-app-region: no-drag;'))).toBe(true);

  f.setHeader(false);
  f.flush();
  expect(f.hasHeaderDrag()).toBe(false);
  expect(f.classes.has('vela-nodrag')).toBe(true);

  f.setHeader(true);
  f.flush();
  expect(f.hasHeaderDrag()).toBe(true);
});

test('both kinds of fullscreen disable player header drag until the windowed player returns', () => {
  const f = fixture('/vela/watch/123');
  f.setHeader(true);
  f.flush();
  f.setWindowFullscreen(true);
  f.flush();
  expect(f.hasHeaderDrag()).toBe(false);

  f.document.fullscreenElement = {};
  f.document.dispatchEvent(new Event('fullscreenchange'));
  f.setWindowFullscreen(false);
  f.flush();
  expect(f.hasHeaderDrag()).toBe(false);

  f.document.fullscreenElement = null;
  f.document.dispatchEvent(new Event('fullscreenchange'));
  f.flush();
  expect(f.hasHeaderDrag()).toBe(true);
});

test('browse navigation and fallback strip retain their existing fullscreen behavior', () => {
  const f = fixture('/vela/watch/123');
  const bar = navigation(0, 60);
  f.bars.push(bar);
  f.setHeader(true);
  f.flush();
  expect(f.hasStrip()).toBe(false);
  expect(bar.isTopBar()).toBe(false);
  expect(f.classes.has('vela-nodrag')).toBe(true);

  f.location.pathname = '/vela/sign-in';
  f.window.dispatchEvent(new Event('popstate'));
  f.flush();
  expect(bar.isTopBar()).toBe(true);
  expect(f.hasHeaderDrag()).toBe(false);
  expect(f.classes.has('vela-nodrag')).toBe(false);

  f.setWindowFullscreen(true);
  f.flush();
  expect(f.hasStrip()).toBe(false);
  expect(bar.isTopBar()).toBe(false);

  f.setWindowFullscreen(false);
  f.bars.pop();
  f.document.fullscreenElement = {};
  f.document.dispatchEvent(new Event('fullscreenchange'));
  f.flush();
  expect(f.hasStrip()).toBe(false);
  expect(f.classes.has('vela-nodrag')).toBe(true);

  f.document.fullscreenElement = null;
  f.document.dispatchEvent(new Event('fullscreenchange'));
  f.flush();
  expect(f.hasStrip()).toBe(true);
  expect(f.classes.has('vela-nodrag')).toBe(false);
});
