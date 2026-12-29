import { useWindowDimensions } from 'react-native';
import { WebGuideSurface } from '@vela/skin/src/widgets/guide/web/surface';
import { isLandscapePhone } from '@vela/skin/src/widgets/guide/geometry';
import { webAppHost } from './web-app-host';

export function useGuideSurface() {
  const { width, height } = useWindowDimensions();
  if (process.env.EXPO_PUBLIC_VELA_CANVAS_GUIDE === '0' || webAppHost()?.guideCanvas === false
    || width < 640 || isLandscapePhone(width, height) || typeof ResizeObserver === 'undefined'
    || typeof HTMLCanvasElement === 'undefined') return undefined;
  return WebGuideSurface;
}
