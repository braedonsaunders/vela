import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { watchViewerVisibility } from './data/viewer-visibility';
import { notePreviewNavigation, watchPreviewActivity } from './preview-activity';

export function usePreviewActivity(path: string): { foreground: boolean; focused: boolean } {
  const [recent, setRecent] = useState(false);
  const [away, setAway] = useState(true);
  const [blurred, setBlurred] = useState(false);
  const previousPath = useRef(path);
  useLayoutEffect(() => {
    notePreviewNavigation(previousPath.current, path);
    previousPath.current = path;
  }, [path]);
  useEffect(() => watchPreviewActivity(setRecent), []);
  useEffect(() => watchViewerVisibility(setAway), []);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const blur = AppState.addEventListener('blur', () => setBlurred(true));
    const focus = AppState.addEventListener('focus', () => setBlurred(false));
    return () => { blur.remove(); focus.remove(); };
  }, []);
  const foreground = recent && !away;
  return { foreground, focused: foreground && !blurred };
}
