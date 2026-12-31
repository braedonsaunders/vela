import { findNodeHandle, Platform, type HostInstance } from 'react-native';

/** The tag by which native focus props name another view. Browsers have none, and asking there throws. */
export function viewTag(view: unknown): number | undefined {
  return view && Platform.OS !== 'web' ? findNodeHandle(view as HostInstance) ?? undefined : undefined;
}
