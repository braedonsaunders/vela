import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { preferences } from './data/preferences';

import { viewerPromptDue, viewerPromptSettings, type ViewerPromptSettings } from './viewer-prompt-settings';

const SETTINGS = 'viewer-prompt';
const AWAY = 'viewer-away-since';

export function useViewerPrompt(onPrompt: () => void) {
  const [settings, setSettings] = useState(() => {
    try { return viewerPromptSettings(preferences.get(SETTINGS)); }
    catch { return viewerPromptSettings(null); }
  });
  const current = useRef(settings);
  current.current = settings;

  useEffect(() => {
    let away = 0;
    try { away = Number(preferences.get(AWAY)); } catch { /* This run can still measure time away. */ }
    if (viewerPromptDue(current.current, true, away, Date.now())) onPrompt();
    function transition(hidden: boolean) {
      if (hidden) {
        if (!away) away = Date.now();
      } else {
        if (viewerPromptDue(current.current, false, away, Date.now())) onPrompt();
        away = 0;
      }
      try { preferences.set(AWAY, String(away)); } catch { /* The elapsed time stays available in memory. */ }
    }
    if (typeof document !== 'undefined') {
      const visibility = () => transition(document.hidden);
      const pagehide = () => transition(true);
      visibility();
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', pagehide);
      return () => {
        document.removeEventListener('visibilitychange', visibility);
        window.removeEventListener('pagehide', pagehide);
      };
    }
    transition(AppState.currentState !== 'active');
    const sub = AppState.addEventListener('change', state => transition(state !== 'active'));
    return () => sub.remove();
    // Opening is evaluated once per app mount. Changes also apply to the next foreground event.
  }, [onPrompt]);

  return [settings, (next: ViewerPromptSettings) => {
    preferences.set(SETTINGS, JSON.stringify(next));
    setSettings(next);
  }] as const;
}
