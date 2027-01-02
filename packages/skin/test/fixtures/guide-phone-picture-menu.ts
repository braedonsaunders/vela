// The layer over the pages on a host that sends Menu to the page focus is in: what its native frame is told.
import { mock } from 'bun:test';
import { act, createContext, createElement, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PlaybackPlan } from '@vela/player-api';

mock.module('react-native', () => ({
  AccessibilityInfo: {},
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', isTV: true },
  StyleSheet: { absoluteFill: {}, create: (styles: object) => styles, flatten: (styles: object[]) => Object.assign({}, ...styles) },
  useWindowDimensions: () => ({ width: 1920, height: 1080 }),
  View: ({ children }: { children?: ReactNode }) => children,
}));
mock.module('react-native-safe-area-context', () => ({ SafeAreaInsetsContext: createContext(null) }));

// React DOM only needs a container for this tree because the probes render no host elements.
const document = { addEventListener() {}, documentElement: { namespaceURI: 'http://www.w3.org/1999/xhtml' } };
const window = { document, HTMLIFrameElement: class {} };
const container = { nodeType: 1, tagName: 'DIV', namespaceURI: document.documentElement.namespaceURI,
  ownerDocument: { ...document, defaultView: window }, addEventListener() {} };
Object.assign(globalThis, { window, IS_REACT_ACT_ENVIRONMENT: true });

type MenuProps = { takesMenu?: boolean; onMenu?(): void; children?: ReactNode };
let layer: MenuProps | undefined;
function MenuFrame(props: MenuProps) {
  layer = props;
  useEffect(() => () => { layer = undefined; }, []);
  return props.children;
}

const { setPlayerFocusHost } = await import('../../src/tv-focus');
setPlayerFocusHost({ MenuFrame, requestFocus: () => 'granted' });
const { PhoneGuidePictureProvider, PhoneGuideWatchSlot } = await import('../../src/widgets/guide/phone-picture');

const plan = { sessionId: 'one', channelId: 'news' } as PlaybackPlan;
const frame = { top: 0, right: 0, bottom: 0, left: 0 };
const pressed: string[] = [];
const root = createRoot(container as unknown as Element);
const show = (page?: string) => act(() => {
  root.render(createElement(PhoneGuidePictureProvider, {
    children: page && createElement(PhoneGuideWatchSlot, { view: { plan }, chrome: null, frame, onMenu: () => pressed.push(page) }),
  }));
});
const report: unknown[] = [];
await show();
report.push(!!layer);
await show('first');
report.push(layer!.takesMenu);
layer!.onMenu!();
await show('second');
layer!.onMenu!();
await show();
report.push(!!layer, pressed);
console.log(JSON.stringify(report));
process.exit(0);
