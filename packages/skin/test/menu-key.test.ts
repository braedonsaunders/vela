import { expect, test } from 'bun:test';
import { backHolds, backSwitch, SAME_PRESS_MS } from '../src/back-holds';

/** tvOS: a Menu press reaches the Back listeners newest first until one takes it. */
function tvOS() {
  const listeners = new Set<() => boolean>();
  const menuKey: boolean[] = [];
  let clock = 0;
  const holds = backHolds({
    listen: handler => { listeners.add(handler); return () => listeners.delete(handler); },
    menuKey: enabled => menuKey.push(enabled),
    now: () => clock,
    later: () => 0,
    cancel: () => {},
  });
  const press = () => { for (const handler of [...listeners].reverse()) if (handler()) return true; return false; };
  return { holds, press, menuKey, wait: (ms: number) => { clock += ms; } };
}

test('a fallback hold takes Menu only when nothing else open holds it, whatever order they were made in', () => {
  const { holds, press, menuKey, wait } = tvOS();
  const taken: string[] = [];
  const nowPlaying = holds.hold(() => { taken.push('now playing'); return true; });
  // Made after Now Playing's (a section's effect running again), it still yields to it.
  const section = holds.hold(() => { taken.push('section'); return true; }, { fallback: true });
  expect(menuKey).toEqual([true]);
  expect(press()).toBe(true);
  expect(taken).toEqual(['now playing']);
  nowPlaying();
  wait(SAME_PRESS_MS + 1);
  expect(press()).toBe(true);
  expect(taken).toEqual(['now playing', 'section']);
  section();
  expect(menuKey).toEqual([true, false]);
  // Nothing held (Vela's Home): Menu goes to the system.
  expect(press()).toBe(false);
});

test("a section's fallback is not held for the screens pushed above it", () => {
  const { holds, wait } = tvOS();
  const taken: string[] = [];
  holds.hold(() => { taken.push('section'); return true; }, { fallback: true });
  wait(SAME_PRESS_MS + 1);
  expect(holds.held()).toBe(false);
  holds.fromNavigation();
  expect(taken).toEqual([]);
  // A real hold (an open menu) is, and the pushed screen's removal is handed to it.
  holds.hold(() => { taken.push('menu'); return true; });
  expect(holds.held()).toBe(true);
  holds.fromNavigation();
  expect(taken).toEqual(['menu']);
  // The same press reaching the native stack right after is not handled twice.
  holds.fromNavigation();
  expect(taken).toEqual(['menu']);
});

test('a hold that declines Back lets the section fallback handle it', () => {
  const { holds, press } = tvOS();
  const taken: string[] = [];
  holds.hold(() => { taken.push('closing menu'); return false; });
  holds.hold(() => { taken.push('section'); return true; }, { fallback: true });
  expect(press()).toBe(true);
  expect(taken).toEqual(['closing menu', 'section']);
});

test('a section route pops after overlays decline and before root fallbacks', () => {
  const { holds, press } = tvOS();
  const taken: string[] = [];
  const pop = holds.hold(() => { taken.push('album pop'); return true; }, { route: true });
  holds.hold(() => { taken.push('root'); return true; }, { fallback: true });
  expect(holds.held()).toBe(false);
  holds.fromNavigation();
  expect(taken).toEqual([]);

  const closeMenu = holds.hold(() => { taken.push('menu'); return true; });
  expect(press()).toBe(true);
  closeMenu();
  const decline = holds.hold(() => { taken.push('decline'); return false; });
  expect(press()).toBe(true);
  expect(taken).toEqual(['menu', 'decline', 'album pop']);

  pop();
  decline();
  holds.hold(() => false, { route: true });
  expect(press()).toBe(true);
  expect(taken.at(-1)).toBe('root');
});

test('the host default runs only after section navigation and exit confirmation decline', () => {
  const { holds, press, wait } = tvOS();
  const taken: string[] = [];
  const home = holds.hold(() => { taken.push('Home'); return true; }, { fallback: true });
  const confirm = holds.hold(() => { taken.push('confirm'); return true; }, { fallback: true });
  // Even when installed last, the host default comes after app handlers.
  const guard = holds.hold(() => { taken.push('host'); return true; }, { unhandled: true });

  expect(press()).toBe(true);
  confirm();
  expect(press()).toBe(true);
  home();
  wait(SAME_PRESS_MS + 1);
  expect(press()).toBe(true);
  expect(holds.held()).toBe(false);
  expect(taken).toEqual(['confirm', 'Home', 'host']);
  guard();
  expect(press()).toBe(false);
});

for (const stepFirst of [true, false]) {
  test(`a page step runs after menus and before routes (step registered ${stepFirst ? 'first' : 'last'})`, () => {
    const { holds, press } = tvOS();
    const taken: string[] = [];
    const step = () => holds.hold(() => { taken.push('step'); return true; }, { step: true });
    const early = stepFirst ? step() : undefined;
    holds.hold(() => { taken.push('route'); return true; }, { route: true });
    const closeMenu = holds.hold(() => { taken.push('menu'); return true; });
    const releaseStep = early ?? step();

    expect(press()).toBe(true);
    closeMenu();
    expect(press()).toBe(true);
    releaseStep();
    expect(press()).toBe(true);
    expect(taken).toEqual(['menu', 'step', 'route']);
  });
}

test('a page step enables Menu without holding Back for native navigation', () => {
  const { holds, menuKey } = tvOS();
  const release = holds.hold(() => { throw new Error('native navigation ran a step'); }, { step: true });
  expect(holds.held()).toBe(false);
  holds.fromNavigation();
  release();
  expect(menuKey).toEqual([true, false]);
});

test('a Back switch disarms before moving focus and gives the next press to the route', () => {
  const { holds, press, menuKey } = tvOS();
  const taken: string[] = [];
  const pop = () => { taken.push('route'); return true; };
  const arm = backSwitch(holds.hold, () => {
    expect(menuKey).toEqual([true, false]);
    taken.push('focus attempt');
    holds.hold(pop, { route: true });
    return true;
  }, { step: true });

  arm(true);
  arm(true);
  expect(press()).toBe(true);
  expect(press()).toBe(true);
  expect(taken).toEqual(['focus attempt', 'route']);
});
