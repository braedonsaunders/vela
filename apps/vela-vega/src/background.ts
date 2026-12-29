import { AppState } from '@amazon-devices/react-native-kepler';

// The player and both TV input paths share one Kepler subscription.
const listeners = new Set<() => void>();
let subscription: { remove(): void } | undefined;

export function onBackground(listener: () => void) {
  listeners.add(listener);
  subscription ??= AppState.addEventListener('change', state => {
    if (state === 'active') return;
    for (const notify of [...listeners]) notify();
  });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      subscription?.remove();
      subscription = undefined;
    }
  };
}
