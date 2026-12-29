import { mock } from 'bun:test';
import { createElement, type ReactNode } from 'react';

mock.module('react-native', () => ({
  AccessibilityInfo: {},
  AppState: { currentState: 'active' },
  Platform: { OS: 'web', isTV: false },
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ width: 360, height: 800 }),
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}));

const { renderToString } = require('react-dom/server');
const { PhoneGuidePictureProvider } = await import('../../src/widgets/guide/phone-picture');

console.log(renderToString(
  createElement(PhoneGuidePictureProvider, { children: createElement('main', null, 'Vela app shell') }),
));
