import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { findNodeHandle, UIManager, type NativeSyntheticEvent, type View } from 'react-native';
import { maxArtworkBytes, readSurfaceArtwork } from './artwork-download';

export interface ArtworkRequest {
  key: string;
  uri: string;
  headers?: Record<string, string>;
}

export function sendSurfaceCommand(ref: RefObject<View | null>, command: string, args: string[] = []) {
  const view = findNodeHandle(ref.current);
  if (view == null) return false;
  UIManager.dispatchViewManagerCommand(view, command, args);
  return true;
}

/** Native owns request priority and decoded textures. JS supplies the same authenticated
 * network requests used by the skin and only sends back the bounded encoded response. */
export function useSurfaceArtwork(ref: RefObject<View | null>, enabled = true) {
  const active = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = active.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, [enabled]);
  return useCallback(({ nativeEvent: { key, uri, headers } }: NativeSyntheticEvent<ArtworkRequest>) => {
    if (!enabled) return;
    const requests = active.current;
    if (requests.has(key)) return;
    const controller = new AbortController();
    requests.set(key, controller);
    const timeout = setTimeout(() => controller.abort(), 8000);
    void (async () => {
      let encoded = '';
      try {
        if (uri.startsWith('data:')) {
          const data = /^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(uri)?.[1];
          if (data) {
            const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
            if (data.length % 4 === 0 && data.length / 4 * 3 - padding <= maxArtworkBytes) encoded = data;
          }
        } else if (/^https?:\/\//i.test(uri)) {
          encoded = await readSurfaceArtwork(uri, headers, controller.signal);
        }
      } catch {
        // An unavailable poster keeps its prepared artwork placeholder.
      } finally {
        clearTimeout(timeout);
        if (requests.get(key) !== controller) return;
        requests.delete(key);
        sendSurfaceCommand(ref, 'artwork', [key, encoded]);
      }
    })();
  }, [ref, enabled]);
}
