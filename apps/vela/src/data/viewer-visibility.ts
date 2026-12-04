import { AppState } from 'react-native';

export function watchViewerVisibility(away: (value: boolean) => void): () => void {
  away(AppState.currentState !== 'active');
  const sub = AppState.addEventListener('change', state => away(state !== 'active'));
  return () => sub.remove();
}
