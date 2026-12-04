import { DeviceEventEmitter, Keyboard, Platform, type KeyboardMetrics } from 'react-native';
import type { KeyboardRect } from './keyboard-inset';

/** React Native reports the IME in screen points. TVs keep their own focus surfaces. */
export function subscribeKeyboardFrame(publish: (frame: KeyboardRect | undefined) => void) {
  if (Platform.isTV) return () => {};
  if (Platform.OS === 'android') {
    const listener = DeviceEventEmitter.addListener('velaKeyboardFrame', (frame: KeyboardRect | null) => publish(frame ?? undefined));
    return () => listener.remove();
  }
  const show = ({ screenX: x, screenY: y, width, height }: KeyboardMetrics) => {
    publish(height > 0 ? { x, y, width, height } : undefined);
  };
  const current = Keyboard.metrics();
  if (current) show(current);
  const listeners = [
    Keyboard.addListener('keyboardWillChangeFrame', event => show(event.endCoordinates)),
    Keyboard.addListener('keyboardDidShow', event => show(event.endCoordinates)),
    Keyboard.addListener('keyboardDidHide', () => publish(undefined)),
  ];
  return () => listeners.forEach(listener => listener.remove());
}
