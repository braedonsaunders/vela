import type { NativeGuideProps } from '@vela/skin/src/widgets/guide/native-grid';

type GuideWindow = Parameters<NativeGuideProps['onWindow']>[0]['nativeEvent'];

export function vegaGuideReadWindow(window: GuideWindow, channels: number, minutes: number): GuideWindow {
  // The shared loader prefetches extra time for this direction on a narrow channel band.
  if (window.drive === 'left' || window.drive === 'right') return window;
  // The Fabric surface can glide through forty channels or six hours before a held key is released.
  // Send lookahead to the existing listings loader while the engine draws only the visible area.
  return {
    ...window,
    first: Math.max(0, window.first - 16),
    last: Math.min(channels, window.last + 40),
    from: Math.max(0, window.from - 90),
    to: Math.min(minutes, window.to + 90),
  };
}
